import type { Postgres, PostgresPoolClient } from "./index.js";
import {
  SPACE_MEMBER_ROLES,
  normalizeAccountEmail,
  type SpaceMemberRole,
} from "./password-credentials.js";
import { revokeAgentProcessesBeyondOwnerAccess } from "./principals.js";
import { permissionsForVaultRole } from "./vault-registry.js";

export const ORGANIZATION_ROLES = ["OWNER", "ADMIN", "MEMBER"] as const;
export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number];

/** A refusal with the code and HTTP status the API answers with. */
export class OrganizationError extends Error {
  constructor(
    readonly code: string,
    readonly statusCode: number,
  ) {
    super(code);
    this.name = "OrganizationError";
  }
}

type Queryable = Pick<PostgresPoolClient, "query">;

async function transaction<T>(
  db: Postgres,
  operation: (client: PostgresPoolClient) => Promise<T>,
): Promise<T> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const result = await operation(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** "Equipo de Pagos" → "equipo-de-pagos"; never empty. */
export function slugFromName(name: string): string {
  const slug = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48)
    .replace(/-+$/u, "");
  return slug.length > 1 ? slug : `item-${slug || "1"}`;
}

/** The first free name of `slug`, `slug-2`, `slug-3`… */
async function freeSlug(
  slug: string,
  taken: (candidate: string) => Promise<boolean>,
): Promise<string> {
  for (let index = 1; index <= 200; index += 1) {
    const candidate = index === 1 ? slug : `${slug}-${index}`;
    if (!(await taken(candidate))) return candidate;
  }
  throw new OrganizationError("NAME_NOT_AVAILABLE", 409);
}

export async function organizationRole(
  db: Queryable,
  input: { organizationId: string; userId: string },
): Promise<OrganizationRole | null> {
  const result = await db.query<{ role: OrganizationRole }>(
    `select role from organization_memberships
      where organization_id=$1 and user_id=$2`,
    [input.organizationId, input.userId],
  );
  return result.rows[0]?.role ?? null;
}

export interface OrganizationSummary {
  id: string;
  slug: string;
  name: string;
  role: OrganizationRole;
  createdAt: Date;
  members: number;
  /** The spaces the person belongs to, and for who runs it all of them. */
  spaces: Array<{
    id: string;
    slug: string;
    name: string;
    visibility: string;
    roles: string[];
    bases: number;
    /** The bases that were put away, for who may bring them back. */
    archived: Array<{ id: string; name: string }>;
  }>;
}

export async function listOrganizations(
  db: Postgres,
  userId: string,
): Promise<OrganizationSummary[]> {
  const result = await db.pool.query<{
    id: string;
    slug: string;
    name: string;
    role: OrganizationRole;
    created_at: Date;
    members: number;
    spaces: OrganizationSummary["spaces"];
  }>(
    `select o.id,o.slug,o.name,own.role,o.created_at,
            (select count(*)::int from organization_memberships every
              where every.organization_id=o.id) members,
            coalesce((
              select jsonb_agg(jsonb_build_object(
                       'id',s.id,'slug',s.slug,'name',s.name,
                       'visibility',s.visibility,
                       'roles',coalesce(mine.roles,'[]'::jsonb),
                       'bases',case when mine.roles is null then 0 else
                         (select count(*)::int from vaults v
                           where v.space_id=s.id and v.enabled) end,
                       'archived',case when mine.roles @> '["ADMIN"]' then
                         (select coalesce(jsonb_agg(
                                   jsonb_build_object('id',v.id,'name',v.name)
                                   order by v.name,v.id),'[]'::jsonb)
                            from vaults v
                           where v.space_id=s.id and not v.enabled)
                         else '[]'::jsonb end
                     ) order by s.name,s.id)
                from spaces s
                left join lateral (
                  select jsonb_agg(distinct m.role) roles from memberships m
                   where m.space_id=s.id and m.user_id=$1
                ) mine on true
               where s.organization_id=o.id
                 and (mine.roles is not null or own.role in ('OWNER','ADMIN'))
            ),'[]'::jsonb) spaces
       from organization_memberships own
       join organizations o on o.id=own.organization_id
      where own.user_id=$1
      order by o.name,o.id`,
    [userId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    role: row.role,
    createdAt: row.created_at,
    members: row.members,
    spaces: row.spaces,
  }));
}

export async function createOrganization(
  db: Postgres,
  input: { name: string; slug?: string | undefined; ownerUserId: string },
): Promise<{ id: string; slug: string; name: string }> {
  return transaction(db, async (client) => {
    const slug = await freeSlug(
      input.slug ?? slugFromName(input.name),
      async (candidate) =>
        Boolean(
          (
            await client.query("select 1 from organizations where slug=$1", [
              candidate,
            ])
          ).rowCount,
        ),
    );
    const created = await client.query<{
      id: string;
      slug: string;
      name: string;
    }>(
      "insert into organizations(slug,name) values($1,$2) returning id,slug,name",
      [slug, input.name],
    );
    const organization = created.rows[0]!;
    await client.query(
      `insert into organization_memberships(organization_id,user_id,role)
       values($1,$2,'OWNER')`,
      [organization.id, input.ownerUserId],
    );
    return organization;
  });
}

export async function renameOrganization(
  db: Postgres,
  input: { organizationId: string; name: string },
): Promise<void> {
  await db.pool.query("update organizations set name=$2 where id=$1", [
    input.organizationId,
    input.name,
  ]);
}

/** Changes the name of a space; false when it is not there. */
export async function renameSpace(
  db: Postgres,
  input: { spaceId: string; name: string },
): Promise<boolean> {
  const changed = await db.pool.query("update spaces set name=$2 where id=$1", [
    input.spaceId,
    input.name,
  ]);
  return Boolean(changed.rowCount);
}

/** The space of a base, to know who administers it; null when missing. */
export async function readBaseSpace(
  db: Postgres,
  vaultId: string,
): Promise<string | null> {
  const found = await db.pool.query<{ space_id: string }>(
    "select space_id from vaults where id=$1",
    [vaultId],
  );
  return found.rows[0]?.space_id ?? null;
}

/**
 * Changes the name of a base and who sees it. Closed to the people added one
 * by one, whoever closes it keeps their access, and the agents of those who
 * lose theirs stop.
 */
export async function changeBase(
  db: Postgres,
  input: {
    vaultId: string;
    name?: string | undefined;
    visibility?: "PRIVATE" | "TEAM" | "CENTRAL" | undefined;
    /** Put away, nobody finds it nor reads it until it is brought back. */
    archived?: boolean | undefined;
    changedBy: string;
  },
): Promise<{
  id: string;
  name: string;
  visibility: string;
  archived: boolean;
  revokedAgents: number;
}> {
  return transaction(db, async (client) => {
    const changed = await client.query<{
      id: string;
      space_id: string;
      name: string;
      visibility: string;
      archived: boolean;
    }>(
      `update vaults set name=coalesce($2,name),visibility=coalesce($3,visibility),
              enabled=coalesce(not $4::boolean,enabled)
        where id=$1 returning id,space_id,name,visibility,not enabled archived`,
      [
        input.vaultId,
        input.name ?? null,
        input.visibility ?? null,
        input.archived ?? null,
      ],
    );
    const base = changed.rows[0];
    if (!base) throw new OrganizationError("VAULT_NOT_FOUND", 404);
    let revokedAgents = 0;
    if (input.visibility === "PRIVATE") {
      await client.query(
        `insert into vault_memberships(user_id,vault_id,role,path_prefix,permissions,enabled)
         select $1,$2,'ADMIN',null,$3::jsonb,true
          where not exists(select 1 from vault_memberships
                            where user_id=$1 and vault_id=$2)`,
        [
          input.changedBy,
          input.vaultId,
          JSON.stringify(permissionsForVaultRole("ADMIN")),
        ],
      );
      const members = await client.query<{ user_id: string }>(
        "select distinct user_id from memberships where space_id=$1",
        [base.space_id],
      );
      for (const { user_id: userId } of members.rows)
        revokedAgents += (
          await revokeAgentProcessesBeyondOwnerAccess(client, {
            userId,
            vaultId: input.vaultId,
          })
        ).length;
    }
    return {
      id: base.id,
      name: base.name,
      visibility: base.visibility,
      archived: base.archived,
      revokedAgents,
    };
  });
}

/** Creates a space whose creator administers it. */
export async function createSpace(
  db: Postgres,
  input: {
    organizationId: string;
    name: string;
    slug?: string | undefined;
    visibility: "PRIVATE" | "TEAM" | "CENTRAL";
    ownerUserId: string;
  },
): Promise<{ id: string; slug: string; name: string; visibility: string }> {
  return transaction(db, async (client) => {
    const slug = await freeSlug(
      input.slug ?? slugFromName(input.name),
      async (candidate) =>
        Boolean(
          (
            await client.query(
              "select 1 from spaces where organization_id=$1 and slug=$2",
              [input.organizationId, candidate],
            )
          ).rowCount,
        ),
    );
    const created = await client.query<{
      id: string;
      slug: string;
      name: string;
      visibility: string;
    }>(
      `insert into spaces(organization_id,slug,name,visibility,knowledge_repo_path)
       values($1,$2,$3,$4,'') returning id,slug,name,visibility`,
      [input.organizationId, slug, input.name, input.visibility],
    );
    const space = created.rows[0]!;
    await client.query(
      `insert into memberships(user_id,space_id,role,path_prefix)
       values($1,$2,'ADMIN',null)`,
      [input.ownerUserId, space.id],
    );
    return space;
  });
}

export async function readSpaceOrganization(
  db: Postgres,
  spaceId: string,
): Promise<{ id: string; name: string } | null> {
  const result = await db.pool.query<{ id: string; name: string }>(
    `select o.id,o.name from spaces s join organizations o on o.id=s.organization_id
      where s.id=$1`,
    [spaceId],
  );
  return result.rows[0] ?? null;
}

/** A key for a new base that no other base of this node uses. */
export async function freeVaultKey(
  db: Postgres,
  name: string,
): Promise<string> {
  return freeSlug(slugFromName(name), async (candidate) =>
    Boolean(
      (
        await db.pool.query("select 1 from vaults where vault_key=$1", [
          candidate,
        ])
      ).rowCount,
    ),
  );
}

/** Whether a space has a base in use with that name, however it is written. */
export async function baseNameTaken(
  db: Postgres,
  spaceId: string,
  name: string,
): Promise<boolean> {
  const found = await db.pool.query(
    `select 1 from vaults
      where space_id=$1 and enabled and lower(btrim(name))=lower(btrim($2))`,
    [spaceId, name],
  );
  return Boolean(found.rowCount);
}

export interface OrganizationMember {
  userId: string;
  email: string;
  displayName: string;
  role: OrganizationRole;
  since: Date;
  spaces: Array<{ id: string; name: string; roles: string[] }>;
}

export async function listOrganizationMembers(
  db: Postgres,
  organizationId: string,
): Promise<OrganizationMember[]> {
  const result = await db.pool.query<{
    user_id: string;
    email: string;
    display_name: string;
    role: OrganizationRole;
    created_at: Date;
    spaces: OrganizationMember["spaces"];
  }>(
    `select own.user_id,u.email,u.display_name,own.role,own.created_at,
            coalesce((
              select jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'roles',held.roles)
                       order by s.name,s.id)
                from spaces s
                join lateral (
                  select jsonb_agg(distinct m.role) roles from memberships m
                   where m.space_id=s.id and m.user_id=own.user_id
                ) held on held.roles is not null
               where s.organization_id=own.organization_id
            ),'[]'::jsonb) spaces
       from organization_memberships own
       join users u on u.id=own.user_id
      where own.organization_id=$1
      order by u.display_name,u.email`,
    [organizationId],
  );
  return result.rows.map((row) => ({
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    since: row.created_at,
    spaces: row.spaces,
  }));
}

/** Locks the organization's owners so that two changes cannot leave none. */
async function assertAnotherOwner(
  client: PostgresPoolClient,
  input: { organizationId: string; userId: string },
): Promise<OrganizationRole> {
  const owners = await client.query<{ user_id: string }>(
    `select user_id from organization_memberships
      where organization_id=$1 and role='OWNER' for update`,
    [input.organizationId],
  );
  const role = await organizationRole(client, input);
  if (!role) throw new OrganizationError("ORGANIZATION_MEMBER_NOT_FOUND", 404);
  if (role === "OWNER" && owners.rows.length === 1)
    throw new OrganizationError("ORGANIZATION_LAST_OWNER", 409);
  return role;
}

export async function setOrganizationRole(
  db: Postgres,
  input: { organizationId: string; userId: string; role: OrganizationRole },
): Promise<void> {
  await transaction(db, async (client) => {
    if (input.role !== "OWNER") await assertAnotherOwner(client, input);
    const changed = await client.query(
      `update organization_memberships set role=$3
        where organization_id=$1 and user_id=$2`,
      [input.organizationId, input.userId, input.role],
    );
    if (!changed.rowCount)
      throw new OrganizationError("ORGANIZATION_MEMBER_NOT_FOUND", 404);
  });
}

/** Takes a person out of a space, with their base grants and their agents. */
async function leaveSpace(
  client: PostgresPoolClient,
  input: { spaceId: string; userId: string },
): Promise<string[]> {
  const removed = await client.query(
    "delete from memberships where space_id=$1 and user_id=$2",
    [input.spaceId, input.userId],
  );
  const bases = await client.query<{ id: string }>(
    "select id from vaults where space_id=$1",
    [input.spaceId],
  );
  await client.query(
    `delete from vault_memberships
      where user_id=$2 and vault_id in (select id from vaults where space_id=$1)`,
    [input.spaceId, input.userId],
  );
  const revoked: string[] = [];
  if (removed.rowCount)
    for (const base of bases.rows)
      for (const agent of await revokeAgentProcessesBeyondOwnerAccess(client, {
        userId: input.userId,
        vaultId: base.id,
      }))
        revoked.push(agent.id);
  return revoked;
}

export async function removeOrganizationMember(
  db: Postgres,
  input: { organizationId: string; userId: string },
): Promise<{ revokedAgentIds: string[] }> {
  return transaction(db, async (client) => {
    await assertAnotherOwner(client, input);
    const spaces = await client.query<{ id: string }>(
      "select id from spaces where organization_id=$1",
      [input.organizationId],
    );
    const revokedAgentIds: string[] = [];
    for (const space of spaces.rows)
      revokedAgentIds.push(
        ...(await leaveSpace(client, {
          spaceId: space.id,
          userId: input.userId,
        })),
      );
    await client.query(
      "delete from organization_memberships where organization_id=$1 and user_id=$2",
      [input.organizationId, input.userId],
    );
    return { revokedAgentIds };
  });
}

/** Sets a person's role in a space to exactly one, over the whole space. */
export async function setSpaceMemberRole(
  db: Postgres,
  input: { spaceId: string; userId: string; role: SpaceMemberRole },
): Promise<{ revokedAgentIds: string[] }> {
  if (!SPACE_MEMBER_ROLES.includes(input.role))
    throw new OrganizationError("SPACE_ROLE_INVALID", 400);
  return transaction(db, async (client) => {
    const removed = await client.query(
      `delete from memberships
        where space_id=$1 and user_id=$2 and role<>'SERVICE_ACCOUNT'`,
      [input.spaceId, input.userId],
    );
    if (!removed.rowCount)
      throw new OrganizationError("SPACE_MEMBER_NOT_FOUND", 404);
    await client.query(
      `insert into memberships(user_id,space_id,role,path_prefix)
       values($1,$2,$3,null)`,
      [input.userId, input.spaceId, input.role],
    );
    const bases = await client.query<{ id: string }>(
      "select id from vaults where space_id=$1",
      [input.spaceId],
    );
    const revokedAgentIds: string[] = [];
    for (const base of bases.rows)
      for (const agent of await revokeAgentProcessesBeyondOwnerAccess(client, {
        userId: input.userId,
        vaultId: base.id,
      }))
        revokedAgentIds.push(agent.id);
    return { revokedAgentIds };
  });
}

export async function removeSpaceMember(
  db: Postgres,
  input: { spaceId: string; userId: string },
): Promise<{ revokedAgentIds: string[] }> {
  return transaction(db, async (client) => {
    const member = await client.query(
      "select 1 from memberships where space_id=$1 and user_id=$2 limit 1",
      [input.spaceId, input.userId],
    );
    if (!member.rowCount)
      throw new OrganizationError("SPACE_MEMBER_NOT_FOUND", 404);
    return { revokedAgentIds: await leaveSpace(client, input) };
  });
}

export interface InvitationGrant {
  vaultId: string;
  role: SpaceMemberRole;
}

export interface InvitationRecord {
  id: string;
  organizationId: string;
  spaceId: string;
  spaceName: string;
  email: string;
  role: SpaceMemberRole;
  bases: Array<{ vaultId: string; name: string; role: string }>;
  invitedBy: string | null;
  createdAt: Date;
  expiresAt: Date;
  state: "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";
}

export async function createInvitation(
  db: Postgres,
  input: {
    spaceId: string;
    email: string;
    role: SpaceMemberRole;
    grants: readonly InvitationGrant[];
    tokenHash: string;
    createdByUserId: string;
    expiresAt: Date;
  },
): Promise<{ id: string; organizationId: string }> {
  const email = normalizeAccountEmail(input.email);
  if (!/^[^\s@]+@[^\s@]+$/u.test(email) || email.length > 320)
    throw new OrganizationError("INVITATION_EMAIL_INVALID", 400);
  if (!SPACE_MEMBER_ROLES.includes(input.role))
    throw new OrganizationError("SPACE_ROLE_INVALID", 400);
  return transaction(db, async (client) => {
    const space = await client.query<{ organization_id: string }>(
      "select organization_id from spaces where id=$1",
      [input.spaceId],
    );
    const organizationId = space.rows[0]?.organization_id;
    if (!organizationId) throw new OrganizationError("SPACE_NOT_FOUND", 404);
    const member = await client.query(
      `select 1 from memberships m join users u on u.id=m.user_id
        where m.space_id=$1 and lower(u.email)=$2 limit 1`,
      [input.spaceId, email],
    );
    if (member.rowCount)
      throw new OrganizationError("ALREADY_SPACE_MEMBER", 409);
    if (input.grants.length) {
      const bases = await client.query(
        `select id from vaults where space_id=$1 and enabled and id=any($2::uuid[])`,
        [input.spaceId, input.grants.map((grant) => grant.vaultId)],
      );
      if (
        bases.rowCount !==
        new Set(input.grants.map((grant) => grant.vaultId)).size
      )
        throw new OrganizationError("INVITATION_BASE_NOT_FOUND", 400);
    }
    await client.query(
      `update invitations set revoked_at=now()
        where space_id=$1 and email=$2 and accepted_at is null and revoked_at is null`,
      [input.spaceId, email],
    );
    const created = await client.query<{ id: string }>(
      `insert into invitations(
         organization_id,space_id,email,space_role,vault_grants,token_hash,
         created_by_user_id,expires_at
       ) values($1,$2,$3,$4,$5::jsonb,$6,$7,$8) returning id`,
      [
        organizationId,
        input.spaceId,
        email,
        input.role,
        JSON.stringify(input.grants),
        input.tokenHash,
        input.createdByUserId,
        input.expiresAt,
      ],
    );
    return { id: created.rows[0]!.id, organizationId };
  });
}

export async function listInvitations(
  db: Postgres,
  spaceIds: readonly string[],
): Promise<InvitationRecord[]> {
  const result = await db.pool.query<{
    id: string;
    organization_id: string;
    space_id: string;
    space_name: string;
    email: string;
    space_role: SpaceMemberRole;
    bases: InvitationRecord["bases"];
    invited_by: string | null;
    created_at: Date;
    expires_at: Date;
    state: InvitationRecord["state"];
  }>(
    `select i.id,i.organization_id,i.space_id,s.name space_name,i.email,i.space_role,
            coalesce((
              select jsonb_agg(jsonb_build_object('vaultId',v.id,'name',v.name,'role',given->>'role')
                       order by v.name)
                from jsonb_array_elements(i.vault_grants) given
                join vaults v on v.id=(given->>'vaultId')::uuid
            ),'[]'::jsonb) bases,
            u.display_name invited_by,i.created_at,i.expires_at,
            case when i.accepted_at is not null then 'ACCEPTED'
                 when i.revoked_at is not null then 'REVOKED'
                 when i.expires_at<=now() then 'EXPIRED'
                 else 'PENDING' end state
       from invitations i
       join spaces s on s.id=i.space_id
       left join users u on u.id=i.created_by_user_id
      where i.space_id=any($1::uuid[])
      order by i.created_at desc limit 200`,
    [spaceIds],
  );
  return result.rows.map((row) => ({
    id: row.id,
    organizationId: row.organization_id,
    spaceId: row.space_id,
    spaceName: row.space_name,
    email: row.email,
    role: row.space_role,
    bases: row.bases,
    invitedBy: row.invited_by,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    state: row.state,
  }));
}

export async function readInvitationSpace(
  db: Postgres,
  invitationId: string,
): Promise<string | null> {
  const result = await db.pool.query<{ space_id: string }>(
    "select space_id from invitations where id=$1",
    [invitationId],
  );
  return result.rows[0]?.space_id ?? null;
}

export async function revokeInvitation(
  db: Postgres,
  invitationId: string,
): Promise<boolean> {
  const result = await db.pool.query(
    `update invitations set revoked_at=now()
      where id=$1 and accepted_at is null and revoked_at is null`,
    [invitationId],
  );
  return Boolean(result.rowCount);
}

interface OpenInvitation {
  id: string;
  organization_id: string;
  organization_name: string;
  space_id: string;
  space_name: string;
  email: string;
  space_role: SpaceMemberRole;
  vault_grants: InvitationGrant[];
  invited_by: string | null;
  expires_at: Date;
}

async function openInvitation(
  client: Queryable,
  tokenHash: string,
  lock: boolean,
): Promise<OpenInvitation> {
  const result = await client.query<OpenInvitation>(
    `select i.id,i.organization_id,o.name organization_name,i.space_id,
            s.name space_name,i.email,i.space_role,i.vault_grants,
            u.display_name invited_by,i.expires_at
       from invitations i
       join organizations o on o.id=i.organization_id
       join spaces s on s.id=i.space_id
       left join users u on u.id=i.created_by_user_id
      where i.token_hash=$1 and i.accepted_at is null and i.revoked_at is null
        and i.expires_at>now()${lock ? " for update of i" : ""}`,
    [tokenHash],
  );
  const invitation = result.rows[0];
  // Used, withdrawn, out of date and never issued look the same.
  if (!invitation) throw new OrganizationError("INVITATION_NOT_VALID", 404);
  return invitation;
}

interface InvitedAccount {
  id: string;
  /** The account already proves who it is: a password or an identity. */
  established: boolean;
}

/**
 * The account of an e-mail. One that has a way to sign in, or that belongs
 * to another organization, is never taken over through a link: its owner has
 * to sign in to accept.
 */
async function invitedAccount(
  client: Queryable,
  invitation: Pick<OpenInvitation, "email" | "organization_id">,
): Promise<InvitedAccount | null> {
  const result = await client.query<InvitedAccount>(
    `select u.id,
            u.password_hash is not null
              or exists(select 1 from user_identity_links l where l.user_id=u.id)
              or exists(
                select 1 from organization_memberships other
                 where other.user_id=u.id and other.organization_id<>$2
              )
              or exists(
                select 1 from memberships m join spaces s on s.id=m.space_id
                 where m.user_id=u.id and s.organization_id<>$2
              ) established
       from users u where lower(u.email)=$1 order by u.created_at limit 1`,
    [invitation.email, invitation.organization_id],
  );
  return result.rows[0] ?? null;
}

export interface InvitationPreview {
  organization: string;
  space: string;
  email: string;
  role: SpaceMemberRole;
  invitedBy: string | null;
  expiresAt: Date;
  /** The person has an account and accepts after signing in with it. */
  accountExists: boolean;
}

export async function previewInvitation(
  db: Postgres,
  tokenHash: string,
): Promise<InvitationPreview> {
  const invitation = await openInvitation(db.pool, tokenHash, false);
  const account = await invitedAccount(db.pool, invitation);
  return {
    organization: invitation.organization_name,
    space: invitation.space_name,
    email: invitation.email,
    role: invitation.space_role,
    invitedBy: invitation.invited_by,
    expiresAt: invitation.expires_at,
    accountExists: account?.established ?? false,
  };
}

export interface AcceptedInvitation {
  userId: string;
  email: string;
  organizationId: string;
  spaceId: string;
  invitationId: string;
}

async function join(
  client: PostgresPoolClient,
  invitation: OpenInvitation,
  userId: string,
): Promise<AcceptedInvitation> {
  await client.query(
    `insert into organization_memberships(organization_id,user_id,role)
     values($1,$2,'MEMBER') on conflict do nothing`,
    [invitation.organization_id, userId],
  );
  await client.query(
    `insert into memberships(user_id,space_id,role,path_prefix)
     values($1,$2,$3,null)
     on conflict(user_id,space_id,role,path_prefix) do nothing`,
    [userId, invitation.space_id, invitation.space_role],
  );
  for (const grant of invitation.vault_grants)
    await client.query(
      `insert into vault_memberships(user_id,vault_id,role,path_prefix,permissions,enabled)
       select $1,v.id,$3,null,$4::jsonb,true from vaults v
        where v.id=$2 and v.space_id=$5 and v.enabled
       on conflict(user_id,vault_id,role,path_prefix) do update set
         permissions=excluded.permissions,enabled=true`,
      [
        userId,
        grant.vaultId,
        grant.role,
        JSON.stringify(permissionsForVaultRole(grant.role)),
        invitation.space_id,
      ],
    );
  await client.query(
    "update invitations set accepted_at=now(),accepted_by_user_id=$2 where id=$1",
    [invitation.id, userId],
  );
  return {
    userId,
    email: invitation.email,
    organizationId: invitation.organization_id,
    spaceId: invitation.space_id,
    invitationId: invitation.id,
  };
}

/**
 * Creates the account of someone who comes on their own. An e-mail that is
 * already known here is never touched, not even one that has no password yet:
 * that person comes in by their invitation.
 */
export async function createOwnAccount(
  db: Postgres,
  input: { email: string; displayName: string; passwordHash: string },
): Promise<{ id: string; email: string }> {
  const email = normalizeAccountEmail(input.email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email))
    throw new OrganizationError("INVITATION_EMAIL_INVALID", 422);
  return transaction(db, async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
      `account:${email}`,
    ]);
    const known = await client.query(
      "select 1 from users where lower(email)=$1",
      [email],
    );
    if (known.rowCount) throw new OrganizationError("ACCOUNT_EXISTS", 409);
    const created = await client.query<{ id: string }>(
      `insert into users(email,display_name,password_hash,password_updated_at)
       values($1,$2,$3,now()) returning id`,
      [email, input.displayName, input.passwordHash],
    );
    return { id: created.rows[0]!.id, email };
  });
}

/** Accepts an invitation by creating the account it is for. */
export async function acceptInvitationWithNewAccount(
  db: Postgres,
  input: { tokenHash: string; displayName: string; passwordHash: string },
): Promise<AcceptedInvitation> {
  return transaction(db, async (client) => {
    const invitation = await openInvitation(client, input.tokenHash, true);
    // Two invitations to one e-mail accepted at once create one account.
    await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
      `account:${invitation.email}`,
    ]);
    const account = await invitedAccount(client, invitation);
    if (account?.established)
      throw new OrganizationError("INVITATION_SIGN_IN_REQUIRED", 409);
    const user = account
      ? await client.query<{ id: string }>(
          `update users set password_hash=$2,password_updated_at=now(),display_name=$3
            where id=$1 returning id`,
          [account.id, input.passwordHash, input.displayName],
        )
      : await client.query<{ id: string }>(
          `insert into users(email,display_name,password_hash,password_updated_at)
           values($1,$2,$3,now()) returning id`,
          [invitation.email, input.displayName, input.passwordHash],
        );
    return join(client, invitation, user.rows[0]!.id);
  });
}

/** Accepts an invitation as the account that is signed in. */
export async function acceptInvitationSignedIn(
  db: Postgres,
  input: { tokenHash: string; userId: string; email: string },
): Promise<AcceptedInvitation> {
  return transaction(db, async (client) => {
    const invitation = await openInvitation(client, input.tokenHash, true);
    if (invitation.email !== normalizeAccountEmail(input.email))
      throw new OrganizationError("INVITATION_FOR_ANOTHER_ACCOUNT", 403);
    return join(client, invitation, input.userId);
  });
}

/** A signed-in person's session gains the spaces they have just joined. */
export async function refreshWebSessionScopes(
  db: Postgres,
  input: { sessionId: string; scopesJson: string },
): Promise<void> {
  await db.pool.query(
    "update web_sessions set scopes=$2::jsonb where id=$1 and revoked_at is null",
    [input.sessionId, input.scopesJson],
  );
}
