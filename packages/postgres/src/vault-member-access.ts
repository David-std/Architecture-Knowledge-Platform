import type { Postgres, PostgresPoolClient } from "./index.js";
import {
  ownerVaultPermissions,
  revokeAgentProcessesBeyondOwnerAccess,
  type PrincipalRecord,
} from "./principals.js";
import { permissionsForVaultRole } from "./vault-registry.js";

/** A member's access to one vault after an administrator changed it. */
export interface VaultMemberAccessChange {
  userId: string;
  vaultId: string;
  role: string | null;
  enabled: boolean;
  /** What the member may do on the whole vault now. */
  permissions: string[];
  /** The member's agent principals revoked because the member lost access. */
  revokedAgents: PrincipalRecord[];
}

function memberAccessError(code: string, statusCode: number): Error {
  const error = new Error(code) as Error & {
    code?: string;
    statusCode?: number;
  };
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

async function withMemberLock<T>(
  db: Postgres,
  input: { userId: string; vaultId: string },
  operation: (client: PostgresPoolClient) => Promise<T>,
): Promise<T> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const member = await client.query(
      `select 1
         from vaults v
         join memberships m on m.space_id=v.space_id and m.user_id=$1
        where v.id=$2
        limit 1`,
      [input.userId, input.vaultId],
    );
    if (!member.rowCount) {
      throw memberAccessError("VAULT_MEMBER_NOT_FOUND", 404);
    }
    // One change per member and vault at a time, so the agent reconciliation
    // below always sees the access it just wrote.
    await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
      `vault-member:${input.vaultId}:${input.userId}`,
    ]);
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

/**
 * Sets a member's access to a whole vault to exactly one role, replacing
 * every earlier grant on that vault. Reducing the role narrows the member's
 * agents at once (each request re-checks the owner's permissions); a role
 * without read access revokes them.
 */
export async function setVaultMemberAccess(
  db: Postgres,
  input: { userId: string; vaultId: string; role: string },
): Promise<VaultMemberAccessChange> {
  const permissions = permissionsForVaultRole(input.role);
  if (!permissions.length) {
    throw memberAccessError("INVALID_VAULT_ROLE", 400);
  }
  return withMemberLock(db, input, async (client) => {
    await client.query(
      "delete from vault_memberships where user_id=$1 and vault_id=$2",
      [input.userId, input.vaultId],
    );
    await client.query(
      `insert into vault_memberships(
         user_id,vault_id,role,path_prefix,permissions,enabled
       ) values($1,$2,$3,null,$4::jsonb,true)`,
      [input.userId, input.vaultId, input.role, JSON.stringify(permissions)],
    );
    const revokedAgents = await revokeAgentProcessesBeyondOwnerAccess(
      client,
      input,
    );
    return {
      userId: input.userId,
      vaultId: input.vaultId,
      role: input.role,
      enabled: true,
      permissions: await ownerVaultPermissions(client, input),
      revokedAgents,
    };
  });
}

/**
 * Removes a member from a vault: every grant is replaced by one disabled
 * grant, so a TEAM or CENTRAL vault does not fall back to the member's space
 * role, and every agent principal the member owns on the vault is revoked.
 */
export async function removeVaultMember(
  db: Postgres,
  input: { userId: string; vaultId: string },
): Promise<VaultMemberAccessChange> {
  return withMemberLock(db, input, async (client) => {
    await client.query(
      "delete from vault_memberships where user_id=$1 and vault_id=$2",
      [input.userId, input.vaultId],
    );
    await client.query(
      `insert into vault_memberships(
         user_id,vault_id,role,path_prefix,permissions,enabled
       ) values($1,$2,'VIEWER',null,'[]'::jsonb,false)`,
      [input.userId, input.vaultId],
    );
    const revokedAgents = await revokeAgentProcessesBeyondOwnerAccess(
      client,
      input,
    );
    return {
      userId: input.userId,
      vaultId: input.vaultId,
      role: null,
      enabled: false,
      permissions: await ownerVaultPermissions(client, input),
      revokedAgents,
    };
  });
}
