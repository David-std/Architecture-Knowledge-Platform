/**
 * Per-space model roles: which provider and model a team space uses for each
 * model-backed job. Credentials are never stored, only the name of the server
 * variable that holds a hosted provider's key. Rows are returned as stored;
 * callers validate them with the ModelRoleSetting contract.
 */
import type { Postgres } from "./index.js";

/** A stored choice, structurally compatible with @akp/contracts. */
export interface StoredModelRole {
  role: string;
  providerKind: string;
  model: string;
  modelDigest: string | null;
  baseUrl: string | null;
  credentialEnv: string | null;
  options: Record<string, unknown>;
  updatedAt: string;
}

/** What a validated choice writes, structurally compatible with the contract. */
export type ModelRoleRecord =
  | {
      providerKind: "OLLAMA_LOCAL";
      model: string;
      modelDigest: string;
      baseUrl: string;
      timeoutMs?: number | undefined;
    }
  | {
      providerKind: "ANTHROPIC";
      model: string;
      credentialEnv: string;
      effort?: string | undefined;
    };

interface RoleRow {
  space_id: string;
  role: string;
  provider_kind: string;
  model: string;
  model_digest: string | null;
  base_url: string | null;
  credential_env: string | null;
  options: Record<string, unknown> | null;
  updated_at: Date | string;
}

const COLUMNS = `space_id,role,provider_kind,model,model_digest,base_url,
                 credential_env,options,updated_at`;

function stored(row: RoleRow): StoredModelRole {
  return {
    role: row.role,
    providerKind: row.provider_kind,
    model: row.model,
    modelDigest: row.model_digest,
    baseUrl: row.base_url,
    credentialEnv: row.credential_env,
    options: row.options ?? {},
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function loadModelRoleRows(
  db: Postgres,
  spaceId: string,
): Promise<StoredModelRole[]> {
  const result = await db.pool.query<RoleRow>(
    `select ${COLUMNS} from space_model_roles where space_id=$1 order by role`,
    [spaceId],
  );
  return result.rows.map(stored);
}

/** Spaces that assigned a provider to the role, with the stored choice. */
export async function listModelRoleAssignments(
  db: Postgres,
  role: string,
): Promise<Array<{ spaceId: string; row: StoredModelRole }>> {
  const result = await db.pool.query<RoleRow>(
    `select ${COLUMNS} from space_model_roles where role=$1 order by space_id`,
    [role],
  );
  return result.rows.map((row) => ({
    spaceId: row.space_id,
    row: stored(row),
  }));
}

/** Saves a validated choice, or removes it when `setting` is null. */
export async function saveModelRole(
  db: Postgres,
  spaceId: string,
  role: string,
  setting: ModelRoleRecord | null,
  actorId: string,
): Promise<void> {
  if (!setting) {
    await db.pool.query(
      "delete from space_model_roles where space_id=$1 and role=$2",
      [spaceId, role],
    );
    return;
  }
  const local = setting.providerKind === "OLLAMA_LOCAL";
  const options = local
    ? setting.timeoutMs
      ? { timeoutMs: setting.timeoutMs }
      : {}
    : setting.effort
      ? { effort: setting.effort }
      : {};
  await db.pool.query(
    `insert into space_model_roles(space_id,role,provider_kind,model,model_digest,
                                   base_url,credential_env,options,updated_at,updated_by)
     values($1,$2,$3,$4,$5,$6,$7,$8::jsonb,now(),$9)
     on conflict (space_id,role) do update
       set provider_kind=excluded.provider_kind, model=excluded.model,
           model_digest=excluded.model_digest, base_url=excluded.base_url,
           credential_env=excluded.credential_env, options=excluded.options,
           updated_at=now(), updated_by=excluded.updated_by`,
    [
      spaceId,
      role,
      setting.providerKind,
      setting.model,
      local ? setting.modelDigest : null,
      local ? setting.baseUrl : null,
      local ? null : setting.credentialEnv,
      JSON.stringify(options),
      actorId,
    ],
  );
}

/** The space's maximum model-processing residency, or null if unknown. */
export async function spaceModelResidency(
  db: Postgres,
  spaceId: string,
): Promise<"LOCAL_ONLY" | "ORG_APPROVED" | "EXTERNAL_ALLOWED" | null> {
  const result = await db.pool.query<{
    model_residency: "LOCAL_ONLY" | "ORG_APPROVED" | "EXTERNAL_ALLOWED";
  }>("select model_residency from spaces where id=$1", [spaceId]);
  return result.rows[0]?.model_residency ?? null;
}
