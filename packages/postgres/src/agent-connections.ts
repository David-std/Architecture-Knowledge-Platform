import type { Postgres, PostgresPoolClient } from "./index.js";
import { workspaceContextRevisionState } from "./context-revision-set.js";
import {
  AGENT_ACTION_OWNER_PERMISSION,
  ownerVaultPermissions,
  revokeLockedAgentPrincipal,
  type PrincipalAction,
} from "./principals.js";
import { createWorkspaceSession } from "./workspace-coordination.js";

export type ConnectionKind = "AGENT" | "PERSON";

/** A connection ends a year after it was made, however much it is used. */
export const CONNECTION_MAX_AGE_DAYS = 365;
export const CONNECTION_DEFAULT_DAYS = 30;
/** How long the credential for one base lasts before it is exchanged again. */
export const CONNECTION_CREDENTIAL_MINUTES = 60;
export const DEVICE_SIGN_IN_MINUTES = 10;

/** What a connected agent may do unless the person says otherwise. */
export const DEFAULT_CONNECTION_ACTIONS: readonly PrincipalAction[] = [
  "workspace:read",
  "workspace:claim",
  "workspace:handoff",
  "workspace:event:append",
  "knowledge:read",
  "knowledge:propose",
  "source:add",
  "model:serve",
];

export class ConnectionError extends Error {
  constructor(
    readonly code: string,
    readonly statusCode: number,
  ) {
    super(code);
    this.name = "ConnectionError";
  }
}

export interface ConnectionRecord {
  id: string;
  userId: string;
  kind: ConnectionKind;
  clientName: string;
  allowedActions: string[];
  vaultIds: string[] | null;
  lifetimeDays: number;
  createdAt: Date;
  lastUsedAt: Date;
  /** When it stops working if it is not used again. */
  expiresAt: Date;
  revokedAt: Date | null;
}

const EXPIRES_AT = `least(
  c.last_used_at + make_interval(days => c.lifetime_days),
  c.created_at + make_interval(days => ${CONNECTION_MAX_AGE_DAYS})
)`;

const COLUMNS = `c.id,c.user_id,c.kind,c.client_name,c.allowed_actions,
  c.vault_ids,c.lifetime_days,c.created_at,c.last_used_at,c.revoked_at,
  ${EXPIRES_AT} expires_at`;

interface ConnectionRow {
  id: string;
  user_id: string;
  kind: ConnectionKind;
  client_name: string;
  allowed_actions: string[];
  vault_ids: string[] | null;
  lifetime_days: number;
  created_at: Date;
  last_used_at: Date;
  revoked_at: Date | null;
  expires_at: Date;
}

const normalize = (row: ConnectionRow): ConnectionRecord => ({
  id: row.id,
  userId: row.user_id,
  kind: row.kind,
  clientName: row.client_name,
  allowedActions: row.allowed_actions,
  vaultIds: row.vault_ids,
  lifetimeDays: row.lifetime_days,
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
  expiresAt: row.expires_at,
  revokedAt: row.revoked_at,
});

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

export interface DeviceSignIn {
  userCode: string;
  kind: ConnectionKind;
  clientName: string;
  remoteAddress: string | null;
  createdAt: Date;
  expiresAt: Date;
  /** Where an application that signs in through the browser gets its answer. */
  redirectUri: string | null;
}

export interface OAuthRequest {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
}

/** Clients that nobody used for this long are forgotten. */
const OAUTH_CLIENT_DAYS = 400;

export async function registerOAuthClient(
  db: Postgres,
  input: { clientName: string; redirectUris: readonly string[] },
): Promise<string> {
  await db.pool.query(
    `delete from oauth_clients
      where last_used_at < now()-make_interval(days => $1)`,
    [OAUTH_CLIENT_DAYS],
  );
  const created = await db.pool.query<{ id: string }>(
    `insert into oauth_clients(client_name,redirect_uris)
     values($1,$2::text[]) returning id`,
    [input.clientName, input.redirectUris],
  );
  return created.rows[0]!.id;
}

export async function readOAuthClient(
  db: Postgres,
  clientId: string,
): Promise<{ clientName: string; redirectUris: string[] } | null> {
  const found = await db.pool.query<{
    client_name: string;
    redirect_uris: string[];
  }>(
    `update oauth_clients set last_used_at=now() where id=$1
     returning client_name,redirect_uris`,
    [clientId],
  );
  const row = found.rows[0];
  return row
    ? { clientName: row.client_name, redirectUris: row.redirect_uris }
    : null;
}

export async function startDeviceSignIn(
  db: Postgres,
  input: {
    deviceCodeHash: string;
    userCode: string;
    kind: ConnectionKind;
    clientName: string;
    remoteAddress: string | null;
    oauth?: OAuthRequest;
  },
): Promise<Date> {
  await db.pool.query(
    "delete from device_sign_ins where expires_at < now() - interval '1 day'",
  );
  const created = await db.pool.query<{ expires_at: Date }>(
    `insert into device_sign_ins(
       device_code_hash,user_code,kind,client_name,remote_address,expires_at,
       oauth_client_id,redirect_uri,code_challenge,oauth_state
     ) values($1,$2,$3,$4,$5,now()+make_interval(mins => $6),$7,$8,$9,$10)
     returning expires_at`,
    [
      input.deviceCodeHash,
      input.userCode,
      input.kind,
      input.clientName,
      input.remoteAddress,
      DEVICE_SIGN_IN_MINUTES,
      input.oauth?.clientId ?? null,
      input.oauth?.redirectUri ?? null,
      input.oauth?.codeChallenge ?? null,
      input.oauth?.state ?? null,
    ],
  );
  return created.rows[0]!.expires_at;
}

/** A sign-in that still waits for its person; anything else is absent. */
export async function readDeviceSignIn(
  db: Postgres,
  userCode: string,
): Promise<DeviceSignIn | null> {
  const result = await db.pool.query<{
    user_code: string;
    kind: ConnectionKind;
    client_name: string;
    remote_address: string | null;
    created_at: Date;
    expires_at: Date;
    redirect_uri: string | null;
  }>(
    `select user_code,kind,client_name,remote_address,created_at,expires_at,
            redirect_uri
       from device_sign_ins
      where user_code=$1 and decided_at is null and expires_at>now()`,
    [userCode],
  );
  const row = result.rows[0];
  return row
    ? {
        userCode: row.user_code,
        kind: row.kind,
        clientName: row.client_name,
        remoteAddress: row.remote_address,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        redirectUri: row.redirect_uri,
      }
    : null;
}

export async function decideDeviceSignIn(
  db: Postgres,
  input: {
    userCode: string;
    userId: string;
    approved: boolean;
    allowedActions: readonly string[];
    vaultIds: readonly string[] | null;
    lifetimeDays: number;
    /** Kept only when an application waits for a code of its own. */
    authorizationCodeHash: string;
  },
): Promise<{ redirectUri: string; state: string | null } | null> {
  const decided = await db.pool.query<{
    redirect_uri: string | null;
    oauth_state: string | null;
  }>(
    `update device_sign_ins
        set decided_at=now(),user_id=$2,approved=$3,allowed_actions=$4::text[],
            vault_ids=$5::uuid[],lifetime_days=$6,
            authorization_code_hash=case
              when $3 and oauth_client_id is not null then $7 end
      where user_code=$1 and decided_at is null and expires_at>now()
      returning redirect_uri,oauth_state`,
    [
      input.userCode,
      input.userId,
      input.approved,
      input.allowedActions,
      input.vaultIds,
      input.lifetimeDays,
      input.authorizationCodeHash,
    ],
  );
  const row = decided.rows[0];
  if (!row) throw new ConnectionError("DEVICE_SIGN_IN_NOT_FOUND", 404);
  return row.redirect_uri
    ? { redirectUri: row.redirect_uri, state: row.oauth_state }
    : null;
}

/** What proves that an authorization code is used by who asked for it. */
export interface AuthorizationCodeProof {
  codeHash: string;
  clientId: string;
  redirectUri: string;
  /** SHA-256 of the verifier, as the application sent it at the start. */
  codeChallenge: string;
}

/**
 * The program asks whether its person decided. An approval is handed over
 * once: the connection is created here, so its token never waits in storage.
 */
export async function completeDeviceSignIn(
  db: Postgres,
  input: {
    /** The code of the program, or the proof of an application. */
    from: { deviceCodeHash: string } | AuthorizationCodeProof;
    tokenHash: string;
    /** For a PERSON connection, the scopes its API token gets. */
    personScopes: (userId: string) => Promise<Record<string, unknown>>;
  },
): Promise<ConnectionRecord> {
  return transaction(db, async (client) => {
    const found = await client.query<{
      id: string;
      kind: ConnectionKind;
      client_name: string;
      user_id: string | null;
      approved: boolean | null;
      allowed_actions: string[];
      vault_ids: string[] | null;
      lifetime_days: number | null;
      expired: boolean;
      consumed_at: Date | null;
      oauth_client_id: string | null;
      redirect_uri: string | null;
      code_challenge: string | null;
    }>(
      `select id,kind,client_name,user_id,approved,allowed_actions,vault_ids,
              lifetime_days,consumed_at,
              case when approved then decided_at+interval '10 minutes'
                   else expires_at end <= now() expired,
              oauth_client_id,redirect_uri,code_challenge
         from device_sign_ins
        where ${"codeHash" in input.from ? "authorization_code_hash" : "oauth_client_id is null and device_code_hash"}=$1
          for update`,
      [
        "codeHash" in input.from
          ? input.from.codeHash
          : input.from.deviceCodeHash,
      ],
    );
    const row = found.rows[0];
    if (!row || row.consumed_at || row.expired)
      throw new ConnectionError("DEVICE_SIGN_IN_EXPIRED", 410);
    if (
      "codeHash" in input.from &&
      (row.oauth_client_id !== input.from.clientId ||
        row.redirect_uri !== input.from.redirectUri ||
        row.code_challenge !== input.from.codeChallenge)
    )
      throw new ConnectionError("DEVICE_SIGN_IN_EXPIRED", 410);
    if (row.approved === null)
      throw new ConnectionError("DEVICE_SIGN_IN_PENDING", 428);
    if (!row.approved || !row.user_id)
      throw new ConnectionError("DEVICE_SIGN_IN_DENIED", 403);
    const lifetimeDays = row.lifetime_days ?? CONNECTION_DEFAULT_DAYS;
    let apiTokenId: string | null = null;
    if (row.kind === "PERSON") {
      const token = await client.query<{ id: string }>(
        `insert into api_tokens(user_id,token_hash,label,scopes,expires_at)
         values($1,$2,$3,$4::jsonb,now()+make_interval(days => $5))
         returning id`,
        [
          row.user_id,
          input.tokenHash,
          row.client_name,
          JSON.stringify(await input.personScopes(row.user_id)),
          lifetimeDays,
        ],
      );
      apiTokenId = token.rows[0]!.id;
    }
    const created = await client.query<ConnectionRow>(
      `with c as (
         insert into agent_connections(
           user_id,kind,client_name,token_hash,allowed_actions,vault_ids,
           api_token_id,lifetime_days
         ) values($1,$2,$3,$4,$5::text[],$6::uuid[],$7,$8) returning *
       ) select ${COLUMNS} from c`,
      [
        row.user_id,
        row.kind,
        row.client_name,
        input.tokenHash,
        row.allowed_actions,
        row.vault_ids,
        apiTokenId,
        lifetimeDays,
      ],
    );
    await client.query(
      "update device_sign_ins set consumed_at=now() where id=$1",
      [row.id],
    );
    return normalize(created.rows[0]!);
  });
}

/** The connection of a token while it works and its person's account does. */
export async function findActiveConnection(
  db: Postgres,
  tokenHash: string,
): Promise<ConnectionRecord | null> {
  const result = await db.pool.query<ConnectionRow>(
    `select ${COLUMNS} from agent_connections c
       join principals person on person.user_id=c.user_id
        and person.kind='HUMAN' and person.state='ACTIVE'
      where c.token_hash=$1 and c.revoked_at is null and ${EXPIRES_AT}>now()`,
    [tokenHash],
  );
  return result.rows[0] ? normalize(result.rows[0]) : null;
}

export async function listConnections(
  db: Postgres,
  userId: string,
): Promise<ConnectionRecord[]> {
  const result = await db.pool.query<ConnectionRow>(
    `select ${COLUMNS} from agent_connections c
      where c.user_id=$1 order by c.last_used_at desc limit 100`,
    [userId],
  );
  return result.rows.map(normalize);
}

export async function revokeConnection(
  db: Postgres,
  input: { connectionId: string; userId: string },
): Promise<ConnectionRecord | null> {
  return transaction(db, async (client) => {
    const revoked = await client.query<
      ConnectionRow & { api_token_id: string | null }
    >(
      `with c as (
         update agent_connections set revoked_at=now()
          where id=$1 and user_id=$2 and revoked_at is null returning *
       ) select ${COLUMNS},c.api_token_id from c`,
      [input.connectionId, input.userId],
    );
    const row = revoked.rows[0];
    if (!row) return null;
    // Whatever it was exchanged for stops with it, in the same step.
    const agents = await client.query<Record<string, unknown>>(
      `select * from principals
        where connection_id=$1 and state='ACTIVE' order by id for update`,
      [input.connectionId],
    );
    for (const agent of agents.rows)
      await revokeLockedAgentPrincipal(client, agent, "OWNER");
    if (row.api_token_id)
      await client.query(
        "update api_tokens set revoked_at=coalesce(revoked_at,now()) where id=$1",
        [row.api_token_id],
      );
    return normalize(row);
  });
}

/**
 * Changes what a connected agent may do. What it was exchanged for before
 * stops at once, so that nothing goes on with what was taken away; it asks for
 * another by itself.
 */
export async function changeConnectionActions(
  db: Postgres,
  input: {
    connectionId: string;
    userId: string;
    allowedActions: readonly string[];
  },
): Promise<ConnectionRecord | null> {
  return transaction(db, async (client) => {
    const changed = await client.query<ConnectionRow>(
      `with c as (
         update agent_connections set allowed_actions=$3::text[]
          where id=$1 and user_id=$2 and kind='AGENT' and revoked_at is null
          returning *
       ) select ${COLUMNS} from c`,
      [input.connectionId, input.userId, [...input.allowedActions]],
    );
    const row = changed.rows[0];
    if (!row) return null;
    // Not revoked in its bases, which would keep it out of them: only the
    // credentials end, and the next one is made with what it may do now.
    await client.query(
      `update principal_credentials c set revoked_at=now()
         from principals p
        where p.id=c.principal_id and p.connection_id=$1
          and c.revoked_at is null`,
      [input.connectionId],
    );
    return normalize(row);
  });
}

/** The agent actions of a connection that its person can do in a base now. */
function actionsWithin(
  allowed: readonly string[],
  ownerPermissions: readonly string[],
): PrincipalAction[] {
  return allowed.filter((action): action is PrincipalAction => {
    const needed =
      AGENT_ACTION_OWNER_PERMISSION[action as PrincipalAction] ?? null;
    return needed !== null && ownerPermissions.includes(needed);
  });
}

export interface ConnectionBase {
  id: string;
  key: string;
  name: string;
  spaceId: string;
  space: string;
  organization: string;
  /** What the connection can do there. */
  actions: string[];
}

/** The bases a connection reaches, each with what it can do in it. */
export async function listConnectionBases(
  db: Postgres,
  connection: ConnectionRecord,
): Promise<ConnectionBase[]> {
  const bases = await db.pool.query<{
    id: string;
    vault_key: string;
    name: string;
    space_id: string;
    space_name: string;
    organization_name: string;
  }>(
    `select distinct v.id,v.vault_key,v.name,v.space_id,s.name space_name,
            o.name organization_name
       from vaults v
       join spaces s on s.id=v.space_id
       join organizations o on o.id=s.organization_id
       join memberships m on m.space_id=v.space_id and m.user_id=$1
      where v.enabled and ($2::uuid[] is null or v.id=any($2::uuid[]))
      order by v.name,v.id limit 500`,
    [connection.userId, connection.vaultIds],
  );
  const reached: ConnectionBase[] = [];
  for (const base of bases.rows) {
    const permissions = await ownerVaultPermissions(db.pool, {
      userId: connection.userId,
      vaultId: base.id,
    });
    if (!permissions.includes("knowledge:read")) continue;
    reached.push({
      id: base.id,
      key: base.vault_key,
      name: base.name,
      spaceId: base.space_id,
      space: base.space_name,
      organization: base.organization_name,
      actions:
        connection.kind === "PERSON"
          ? permissions
          : actionsWithin(connection.allowedActions, permissions),
    });
  }
  return reached;
}

export interface ConnectionCredential {
  principalId: string;
  sessionId: string;
  spaceId: string;
  vaultId: string;
  allowedActions: PrincipalAction[];
  expiresAt: Date;
}

/**
 * Exchanges a connection for a credential of one base: an agent principal of
 * the person, bound to that base and to a work session, for an hour. The
 * person's access is read now, so what they lost their agent has lost too.
 */
export async function exchangeConnection(
  db: Postgres,
  input: {
    connection: ConnectionRecord;
    vaultId: string;
    /** A session the person takes part in; its own otherwise. */
    sessionId?: string | undefined;
    tokenHash: string;
    scopesFor: (
      spaceId: string,
      permissions: readonly string[],
    ) => Record<string, unknown>;
  },
): Promise<ConnectionCredential> {
  const { connection, vaultId } = input;
  if (connection.kind !== "AGENT")
    throw new ConnectionError("CONNECTION_IS_PERSONAL", 409);
  const denied = () => new ConnectionError("BASE_NOT_AVAILABLE", 404);
  if (connection.vaultIds && !connection.vaultIds.includes(vaultId))
    throw denied();
  const base = await db.pool.query<{
    space_id: string;
    agent_lifetime_days: number;
    /** Not used for longer than who runs the space allows. */
    dormant: boolean;
  }>(
    `select v.space_id,s.agent_lifetime_days,
            now() > $2::timestamptz + make_interval(days => s.agent_lifetime_days) dormant
       from vaults v join spaces s on s.id=v.space_id
      where v.id=$1 and v.enabled`,
    [vaultId, connection.lastUsedAt],
  );
  const target = base.rows[0];
  const permissions = await ownerVaultPermissions(db.pool, {
    userId: connection.userId,
    vaultId,
  });
  if (!target || !permissions.includes("knowledge:read")) throw denied();
  if (target.dormant) throw new ConnectionError("CONNECTION_DORMANT", 401);
  const allowedActions = actionsWithin(connection.allowedActions, permissions);
  if (!allowedActions.length) throw denied();

  // An administrator who revoked this agent in a base revoked it for good:
  // exchanging again must not bring it back.
  const stopped = await db.pool.query(
    `select 1 from principals
      where connection_id=$1 and vault_id=$2 and state='REVOKED' limit 1`,
    [connection.id, vaultId],
  );
  if (stopped.rowCount)
    throw new ConnectionError("CONNECTION_REVOKED_IN_BASE", 403);

  const sessionId = input.sessionId
    ? await participatedSession(db, connection.userId, vaultId, input.sessionId)
    : await ownSession(db, connection, target.space_id, vaultId);

  return transaction(db, async (client) => {
    // One principal per session and set of actions, whatever runs at once.
    await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
      `connection:${connection.id}:${sessionId}`,
    ]);
    const live = await client.query(
      `update agent_connections set last_used_at=now()
        where id=$1 and revoked_at is null returning 1`,
      [connection.id],
    );
    if (!live.rowCount) throw new ConnectionError("CONNECTION_NOT_VALID", 401);
    const existing = await client.query<{
      id: string;
      policy_revision: string;
    }>(
      `select id,policy_revision from principals
        where connection_id=$1 and session_id=$2 and state='ACTIVE'
          and allowed_actions=$3::text[]
        order by created_at desc limit 1`,
      [connection.id, sessionId, allowedActions],
    );
    const principal =
      existing.rows[0] ??
      (
        await client.query<{ id: string; policy_revision: string }>(
          `insert into principals(
             kind,user_id,parent_principal_id,session_id,vault_id,display_name,
             allowed_actions,connection_id
           ) select 'AGENT_PROCESS',$1,person.id,$2,$3,$4,$5::text[],$6
               from principals person
              where person.user_id=$1 and person.kind='HUMAN' and person.state='ACTIVE'
           returning id,policy_revision`,
          [
            connection.userId,
            sessionId,
            vaultId,
            connection.clientName,
            allowedActions,
            connection.id,
          ],
        )
      ).rows[0];
    if (!principal) throw new ConnectionError("CONNECTION_NOT_VALID", 401);
    const credential = await client.query<{ expires_at: Date }>(
      `insert into principal_credentials(
         principal_id,user_id,token_hash,label,scopes,allowed_actions,
         policy_revision,expires_at
       ) values($1,$2,$3,$4,$5::jsonb,$6::text[],$7,now()+make_interval(mins => $8))
       returning expires_at`,
      [
        principal.id,
        connection.userId,
        input.tokenHash,
        connection.clientName,
        JSON.stringify(input.scopesFor(target.space_id, permissions)),
        allowedActions,
        principal.policy_revision,
        CONNECTION_CREDENTIAL_MINUTES,
      ],
    );
    // Hourly credentials leave nothing behind once they have ended.
    await client.query(
      `delete from principal_credentials
        where principal_id=$1 and expires_at < now() - interval '7 days'`,
      [principal.id],
    );
    return {
      principalId: principal.id,
      sessionId,
      spaceId: target.space_id,
      vaultId,
      allowedActions,
      expiresAt: credential.rows[0]!.expires_at,
    };
  });
}

async function participatedSession(
  db: Postgres,
  userId: string,
  vaultId: string,
  sessionId: string,
): Promise<string> {
  const found = await db.pool.query(
    `select 1 from agent_sessions s
       join workspace_session_participants p
         on p.session_id=s.id and p.user_id=$1 and p.left_at is null
      where s.id=$2 and s.vault_id=$3`,
    [userId, sessionId, vaultId],
  );
  if (!found.rowCount) throw new ConnectionError("SESSION_NOT_FOUND", 404);
  return sessionId;
}

/**
 * The session a connection works in by itself. A session is tied to the
 * knowledge it began with, so when that changed a new one is opened.
 */
async function ownSession(
  db: Postgres,
  connection: ConnectionRecord,
  spaceId: string,
  vaultId: string,
): Promise<string> {
  const latest = await db.pool.query<{ id: string }>(
    `select id from agent_sessions
      where vault_id=$1 and state->>'connectionId'=$2
        and coalesce(state->>'workStatus','OPEN') not in ('COMPLETED','ABANDONED')
      order by created_at desc limit 1`,
    [vaultId, connection.id],
  );
  const id = latest.rows[0]?.id;
  if (id) {
    const state = await workspaceContextRevisionState(
      db.pool,
      id,
      spaceId,
      vaultId,
    );
    if (state.status !== "CHANGED") return id;
  }
  const session = await createWorkspaceSession(db, {
    spaceId,
    vaultId,
    actorId: connection.userId,
    purpose: connection.clientName,
    contextBudget: 8192,
    connectionId: connection.id,
  });
  return session.id;
}

export async function setSpaceAgentLifetime(
  db: Postgres,
  input: { spaceId: string; days: number },
): Promise<void> {
  await db.pool.query("update spaces set agent_lifetime_days=$2 where id=$1", [
    input.spaceId,
    input.days,
  ]);
}

export async function readSpaceAgentLifetime(
  db: Postgres,
  spaceId: string,
): Promise<number | null> {
  const result = await db.pool.query<{ agent_lifetime_days: number }>(
    "select agent_lifetime_days from spaces where id=$1",
    [spaceId],
  );
  return result.rows[0]?.agent_lifetime_days ?? null;
}
