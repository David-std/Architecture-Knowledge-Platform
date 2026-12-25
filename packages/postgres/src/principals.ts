import type { Postgres, PostgresPoolClient } from "./index.js";
import { appendOutboxEvent } from "./outbox.js";
import {
  canAccessVault,
  withImpliedPermissions,
  type VaultVisibility,
} from "./vault-registry.js";

export type PrincipalKind =
  | "HUMAN"
  | "AGENT_PROCESS"
  | "SERVICE_ACCOUNT"
  | "CONNECTOR"
  | "MAINTENANCE_JOB";

export type PrincipalAction =
  | "workspace:read"
  | "workspace:create"
  | "workspace:manage-participants"
  | "workspace:manage-agents"
  | "workspace:claim"
  | "workspace:handoff"
  | "workspace:event:append"
  | "knowledge:read"
  | "knowledge:propose"
  | "knowledge:review"
  | "tickets:write"
  | "source:add"
  | "model:serve";

/**
 * Actions an agent principal may be issued. `knowledge:review` (read and
 * decide reviews in the agent's vault) and `tickets:write` (request governed
 * ticket actions) are never issued by default; even when issued, the team
 * governance policy decides whether the agent may use them. `source:add`
 * uploads a file that is processed like a person's and ends as a proposal; a
 * base may switch it off (AGENT_SOURCE_SUBMISSION). `model:serve` does the
 * model work a space gave to assistants, which includes reading sources that
 * nobody reviewed yet.
 */
export const AGENT_PROCESS_ALLOWED_ACTIONS: readonly PrincipalAction[] = [
  "workspace:read",
  "workspace:claim",
  "workspace:handoff",
  "workspace:event:append",
  "knowledge:read",
  "knowledge:propose",
  "knowledge:review",
  "tickets:write",
  "source:add",
  "model:serve",
] as const;

export const DEFAULT_AGENT_PROCESS_ACTIONS: readonly PrincipalAction[] = [
  "workspace:read",
  "workspace:claim",
  "workspace:handoff",
  "workspace:event:append",
  "knowledge:read",
] as const;

/**
 * The vault permission an agent's owner must hold for the agent to be issued
 * an action. An agent never receives an action its owner could not perform:
 * every workspace action needs the owner to read the whole vault, proposing
 * and requesting ticket actions need the owner to propose, and deciding
 * reviews needs the owner to review.
 */
export const AGENT_ACTION_OWNER_PERMISSION: Readonly<
  Record<PrincipalAction, string>
> = Object.freeze({
  "workspace:read": "knowledge:read",
  "workspace:create": "knowledge:read",
  "workspace:manage-participants": "knowledge:read",
  "workspace:manage-agents": "knowledge:read",
  "workspace:claim": "knowledge:read",
  "workspace:handoff": "knowledge:read",
  "workspace:event:append": "knowledge:read",
  "knowledge:read": "knowledge:read",
  "knowledge:propose": "knowledge:propose",
  "knowledge:review": "knowledge:review",
  "tickets:write": "knowledge:propose",
  "source:add": "source:write",
  "model:serve": "source:read",
});

/** The requested agent actions the owner's permissions do not cover. */
export function agentActionsBeyondOwner(
  actions: readonly PrincipalAction[],
  ownerPermissions: readonly string[],
): PrincipalAction[] {
  return actions.filter(
    (action) =>
      !ownerPermissions.includes(AGENT_ACTION_OWNER_PERMISSION[action]),
  );
}

export interface PrincipalRecord {
  id: string;
  kind: PrincipalKind;
  userId: string | null;
  parentPrincipalId: string | null;
  sessionId: string | null;
  vaultId: string | null;
  displayName: string;
  allowedActions: string[];
  policyRevision: number;
  state: "ACTIVE" | "REVOKED";
  createdAt: Date;
  revokedAt: Date | null;
}

function principalError(
  code: string,
  statusCode: number,
  details: Record<string, unknown> = {},
): Error {
  const error = new Error(code) as Error & {
    code?: string;
    statusCode?: number;
    details?: Record<string, unknown>;
  };
  error.code = code;
  error.statusCode = statusCode;
  error.details = details;
  return error;
}

/**
 * The permissions a person holds on the whole of a vault now: the union of
 * every space and vault membership pair that grants unrestricted access.
 * A path-limited grant does not count, because an agent is bound to a
 * session over the whole vault.
 */
export async function ownerVaultPermissions(
  client: Pick<PostgresPoolClient, "query">,
  input: { userId: string; vaultId: string },
): Promise<string[]> {
  const rows = await client.query<{
    visibility: VaultVisibility;
    space_role: string | null;
    space_path_prefix: string | null;
    vault_role: string | null;
    vault_path_prefix: string | null;
    vault_permissions: unknown;
    vault_enabled: boolean | null;
  }>(
    `select v.visibility,
            sm.role space_role,sm.path_prefix space_path_prefix,
            vm.role vault_role,vm.path_prefix vault_path_prefix,
            vm.permissions vault_permissions,vm.enabled vault_enabled
       from vaults v
       join memberships sm on sm.space_id=v.space_id and sm.user_id=$1
       left join vault_memberships vm on vm.vault_id=v.id and vm.user_id=$1
      where v.id=$2 and v.enabled`,
    [input.userId, input.vaultId],
  );
  const permissions = new Set<string>();
  for (const row of rows.rows) {
    const access = canAccessVault(
      row.visibility,
      row.space_role
        ? { role: row.space_role, pathPrefix: row.space_path_prefix }
        : null,
      row.vault_role
        ? {
            role: row.vault_role,
            pathPrefix: row.vault_path_prefix,
            permissions: Array.isArray(row.vault_permissions)
              ? withImpliedPermissions(row.vault_permissions.map(String))
              : [],
            enabled: row.vault_enabled !== false,
          }
        : null,
    );
    if (!access.allowed || access.pathPrefix !== null) continue;
    for (const permission of access.permissions) permissions.add(permission);
  }
  return [...permissions].sort();
}

function normalizePrincipal(row: Record<string, unknown>): PrincipalRecord {
  return {
    id: String(row.id),
    kind: String(row.kind) as PrincipalKind,
    userId: row.user_id ? String(row.user_id) : null,
    parentPrincipalId: row.parent_principal_id
      ? String(row.parent_principal_id)
      : null,
    sessionId: row.session_id ? String(row.session_id) : null,
    vaultId: row.vault_id ? String(row.vault_id) : null,
    displayName: String(row.display_name),
    allowedActions: Array.isArray(row.allowed_actions)
      ? row.allowed_actions.map(String)
      : [],
    policyRevision: Number(row.policy_revision),
    state: String(row.state) as PrincipalRecord["state"],
    createdAt: new Date(String(row.created_at)),
    revokedAt: row.revoked_at ? new Date(String(row.revoked_at)) : null,
  };
}

export function isAgentProcessAction(value: string): value is PrincipalAction {
  return (AGENT_PROCESS_ALLOWED_ACTIONS as readonly string[]).includes(value);
}

export async function createAgentProcessPrincipalCredential(
  db: Postgres,
  input: {
    parentPrincipalId: string;
    userId: string;
    sessionId: string;
    displayName: string;
    allowedActions: PrincipalAction[];
    /**
     * Permissions the issuing credential carries in the session's space. A
     * narrowed person token cannot issue an agent wider than itself.
     */
    issuerPermissions: readonly string[];
    tokenHash: string;
    scopes: Record<string, unknown>;
    expiresAt: Date;
  },
): Promise<PrincipalRecord> {
  if (
    !input.allowedActions.length ||
    input.allowedActions.some((action) => !isAgentProcessAction(action))
  ) {
    throw principalError("INVALID_AGENT_ALLOWED_ACTIONS", 400);
  }
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const parent = await client.query<Record<string, unknown>>(
      `select p.*,session.vault_id
         from principals p
         join agent_sessions session
           on session.id=$3
          and session.vault_id is not null
         join vaults vault
           on vault.id=session.vault_id
          and vault.space_id=session.space_id
          and vault.enabled
         join workspace_session_participants participant
           on participant.session_id=session.id
          and participant.user_id=$2
          and participant.left_at is null
        where p.id=$1
          and p.user_id=$2
          and p.kind='HUMAN'
          and p.state='ACTIVE'
        for update of p`,
      [input.parentPrincipalId, input.userId, input.sessionId],
    );
    if (!parent.rowCount)
      throw principalError("PRINCIPAL_PARENT_NOT_AUTHORIZED", 403);
    const vaultId = parent.rows[0]?.vault_id
      ? String(parent.rows[0].vault_id)
      : "";
    if (!vaultId)
      throw principalError("AGENT_PROCESS_VAULT_SCOPE_REQUIRED", 409);
    // An agent's actions are a subset of what its owner may do on the vault
    // now, through the credential that issues it.
    const ownerPermissions = (
      await ownerVaultPermissions(client, {
        userId: input.userId,
        vaultId,
      })
    ).filter((permission) => input.issuerPermissions.includes(permission));
    const exceeding = agentActionsBeyondOwner(
      input.allowedActions,
      ownerPermissions,
    );
    if (exceeding.length) {
      throw principalError("AGENT_ACTION_EXCEEDS_OWNER", 403, {
        actions: exceeding,
      });
    }
    const created = await client.query<Record<string, unknown>>(
      `insert into principals(
         kind,user_id,parent_principal_id,session_id,vault_id,display_name,allowed_actions
       ) values('AGENT_PROCESS',$1,$2,$3,$4,$5,$6::text[])
       returning *`,
      [
        input.userId,
        input.parentPrincipalId,
        input.sessionId,
        vaultId,
        input.displayName,
        input.allowedActions,
      ],
    );
    const row = created.rows[0];
    if (!row) throw principalError("AGENT_PROCESS_CREATE_FAILED", 500);
    await client.query(
      `insert into principal_credentials(
         principal_id,user_id,token_hash,label,scopes,allowed_actions,
         policy_revision,expires_at
       ) values($1,$2,$3,$4,$5::jsonb,$6::text[],$7,$8)`,
      [
        row.id,
        input.userId,
        input.tokenHash,
        input.displayName,
        JSON.stringify(input.scopes),
        input.allowedActions,
        row.policy_revision,
        input.expiresAt,
      ],
    );
    await client.query("commit");
    return normalizePrincipal(row);
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** Who revoked an agent principal, recorded on its PrincipalRevoked event. */
export type AgentRevocationAuthority =
  "OWNER" | "ADMIN_VAULT_SCOPE" | "OWNER_ACCESS_REMOVED";

/**
 * Revokes one locked agent principal row: the principal, every credential and
 * a PrincipalRevoked event in the same transaction. Already revoked
 * principals are returned unchanged.
 */
export async function revokeLockedAgentPrincipal(
  client: PostgresPoolClient,
  current: Record<string, unknown>,
  authority: AgentRevocationAuthority,
): Promise<PrincipalRecord> {
  if (String(current.state) === "REVOKED") return normalizePrincipal(current);
  const revoked = await client.query<Record<string, unknown>>(
    `update principals
        set state='REVOKED',revoked_at=now(),policy_revision=policy_revision+1
      where id=$1
      returning *`,
    [current.id],
  );
  const row = revoked.rows[0];
  if (!row) throw principalError("AGENT_PROCESS_NOT_FOUND", 404);
  await client.query(
    `update principal_credentials
        set revoked_at=coalesce(revoked_at,now())
      where principal_id=$1`,
    [row.id],
  );
  const scope = await client.query<{ space_id: string; vault_id: string }>(
    `select space_id,vault_id
       from agent_sessions
      where id=$1 and vault_id=$2`,
    [row.session_id, row.vault_id],
  );
  const sessionScope = scope.rows[0];
  if (!sessionScope) {
    throw principalError("AGENT_PROCESS_SESSION_SCOPE_MISSING", 409);
  }
  await appendOutboxEvent(client, {
    eventType: "PrincipalRevoked",
    resourceId: String(row.id),
    spaceId: sessionScope.space_id,
    vaultId: sessionScope.vault_id,
    correlationId: row.session_id ? String(row.session_id) : null,
    payload: {
      principalId: String(row.id),
      parentPrincipalId: String(row.parent_principal_id),
      ownerUserId: String(row.user_id),
      sessionId: String(row.session_id),
      kind: "AGENT_PROCESS",
      policyRevision: Number(row.policy_revision),
      revokedAt: row.revoked_at
        ? new Date(String(row.revoked_at)).toISOString()
        : new Date().toISOString(),
      authority,
    },
  });
  return normalizePrincipal(row);
}

async function inTransaction<T>(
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
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** An administrator revokes any agent principal bound to a vault they administer. */
export async function revokeAgentProcessPrincipalInVaultScope(
  db: Postgres,
  input: { principalId: string; vaultIds: string[] },
): Promise<PrincipalRecord> {
  if (!input.vaultIds.length) {
    throw principalError("AGENT_PROCESS_NOT_FOUND", 404);
  }
  return inTransaction(db, async (client) => {
    const existing = await client.query<Record<string, unknown>>(
      `select *
         from principals
        where id=$1
          and kind='AGENT_PROCESS'
          and vault_id=any($2::uuid[])
        for update`,
      [input.principalId, input.vaultIds],
    );
    const current = existing.rows[0];
    if (!current) throw principalError("AGENT_PROCESS_NOT_FOUND", 404);
    return revokeLockedAgentPrincipal(client, current, "ADMIN_VAULT_SCOPE");
  });
}

/**
 * A member revokes one of their own active agent principals. Another
 * member's agent is indistinguishable from an absent one.
 */
export async function revokeAgentProcessPrincipal(
  db: Postgres,
  input: { principalId: string; parentPrincipalId: string },
): Promise<PrincipalRecord> {
  return inTransaction(db, async (client) => {
    const existing = await client.query<Record<string, unknown>>(
      `select *
         from principals
        where id=$1
          and parent_principal_id=$2
          and kind='AGENT_PROCESS'
          and state='ACTIVE'
        for update`,
      [input.principalId, input.parentPrincipalId],
    );
    const current = existing.rows[0];
    if (!current) throw principalError("AGENT_PROCESS_NOT_FOUND", 404);
    return revokeLockedAgentPrincipal(client, current, "OWNER");
  });
}

/**
 * An agent cannot outlive its owner's access: revokes every active agent
 * principal the person owns on the vault when the person no longer reads the
 * whole vault. Narrower changes (such as losing the right to propose) need no
 * revocation, because every request re-checks the owner's current
 * permissions. Runs in the caller's transaction.
 */
export async function revokeAgentProcessesBeyondOwnerAccess(
  client: PostgresPoolClient,
  input: { userId: string; vaultId: string },
): Promise<PrincipalRecord[]> {
  const ownerPermissions = await ownerVaultPermissions(client, input);
  if (ownerPermissions.includes("knowledge:read")) return [];
  const active = await client.query<Record<string, unknown>>(
    `select *
       from principals
      where kind='AGENT_PROCESS'
        and user_id=$1
        and vault_id=$2
        and state='ACTIVE'
      order by created_at,id
      for update`,
    [input.userId, input.vaultId],
  );
  const revoked: PrincipalRecord[] = [];
  for (const row of active.rows) {
    revoked.push(
      await revokeLockedAgentPrincipal(client, row, "OWNER_ACCESS_REMOVED"),
    );
  }
  return revoked;
}

/** An agent principal as its owner sees it. */
export interface OwnedAgentProcess {
  id: string;
  displayName: string;
  state: PrincipalRecord["state"];
  allowedActions: string[];
  sessionId: string;
  sessionPurpose: string | null;
  spaceId: string;
  vaultId: string;
  vaultName: string;
  createdAt: Date;
  revokedAt: Date | null;
  expiresAt: Date | null;
}

/** A session in which a person may issue an agent principal. */
export interface AgentIssuableSession {
  id: string;
  purpose: string | null;
  spaceId: string;
  vaultId: string;
  vaultName: string;
  updatedAt: Date;
}

/**
 * The agent principals a person owns, newest first, and the sessions they
 * take part in, from which they may issue more.
 */
export async function listOwnedAgentProcesses(
  db: Postgres,
  input: { userId: string; limit?: number },
): Promise<{
  agents: OwnedAgentProcess[];
  sessions: AgentIssuableSession[];
}> {
  const limit = Math.max(1, Math.min(input.limit ?? 100, 200));
  const [agents, sessions] = await Promise.all([
    db.pool.query<Record<string, unknown>>(
      `select p.id,p.display_name,p.state,p.allowed_actions,p.session_id,
              p.vault_id,p.created_at,p.revoked_at,
              s.purpose session_purpose,s.space_id,v.name vault_name,
              (select max(c.expires_at) from principal_credentials c
                where c.principal_id=p.id) expires_at
         from principals p
         join agent_sessions s on s.id=p.session_id
         join vaults v on v.id=p.vault_id
        where p.kind='AGENT_PROCESS' and p.user_id=$1
          -- What a connection works with is shown as the connection.
          and p.connection_id is null
        order by p.created_at desc,p.id
        limit $2`,
      [input.userId, limit],
    ),
    db.pool.query<Record<string, unknown>>(
      `select s.id,s.purpose,s.space_id,s.vault_id,v.name vault_name,
              s.updated_at
         from agent_sessions s
         join workspace_session_participants participant
           on participant.session_id=s.id
          and participant.user_id=$1
          and participant.left_at is null
         join vaults v on v.id=s.vault_id and v.enabled
        where coalesce(s.state->>'createdBy','')<>'connection'
        order by s.updated_at desc,s.id
        limit $2`,
      [input.userId, limit],
    ),
  ]);
  return {
    agents: agents.rows.map((row) => ({
      id: String(row.id),
      displayName: String(row.display_name),
      state: String(row.state) as PrincipalRecord["state"],
      allowedActions: Array.isArray(row.allowed_actions)
        ? row.allowed_actions.map(String)
        : [],
      sessionId: String(row.session_id),
      sessionPurpose: row.session_purpose ? String(row.session_purpose) : null,
      spaceId: String(row.space_id),
      vaultId: String(row.vault_id),
      vaultName: String(row.vault_name),
      createdAt: new Date(String(row.created_at)),
      revokedAt: row.revoked_at ? new Date(String(row.revoked_at)) : null,
      expiresAt: row.expires_at ? new Date(String(row.expires_at)) : null,
    })),
    sessions: sessions.rows.map((row) => ({
      id: String(row.id),
      purpose: row.purpose ? String(row.purpose) : null,
      spaceId: String(row.space_id),
      vaultId: String(row.vault_id),
      vaultName: String(row.vault_name),
      updatedAt: new Date(String(row.updated_at)),
    })),
  };
}
