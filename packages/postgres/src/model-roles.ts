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
    }
  | {
      providerKind: "OPENAI_COMPATIBLE";
      model: string;
      baseUrl: string;
      credentialEnv: string;
      timeoutMs?: number | undefined;
    }
  | { providerKind: "ASSISTANT"; model: string };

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
  const options =
    setting.providerKind === "ANTHROPIC"
      ? setting.effort
        ? { effort: setting.effort }
        : {}
      : setting.providerKind !== "ASSISTANT" && setting.timeoutMs
        ? { timeoutMs: setting.timeoutMs }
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
      setting.providerKind === "OLLAMA_LOCAL" ? setting.modelDigest : null,
      "baseUrl" in setting ? setting.baseUrl : null,
      "credentialEnv" in setting ? setting.credentialEnv : null,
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

/** The model-processing boundary of a document's source evidence. */
export interface DocumentModelBoundary {
  modelResidency: "LOCAL_ONLY" | "ORG_APPROVED" | "EXTERNAL_ALLOWED";
  modelCostPolicy: "NO_PAID" | "PAID_ALLOWED";
}

/**
 * The strictest residency and cost policy of the sources each document's
 * evidence comes from, as source screening computes them; a document with
 * no source evidence has no boundary of its own. Unknown ids are absent.
 */
export async function documentModelBoundaries(
  db: Postgres,
  documentIds: readonly string[],
): Promise<Map<string, DocumentModelBoundary>> {
  if (documentIds.length === 0) return new Map();
  const result = await db.pool.query<{
    id: string;
    model_residency: DocumentModelBoundary["modelResidency"];
    model_cost_policy: DocumentModelBoundary["modelCostPolicy"];
  }>(
    `select d.id,
            case when bool_or(src.model_residency='LOCAL_ONLY') then 'LOCAL_ONLY'
                 when bool_or(src.model_residency='ORG_APPROVED') then 'ORG_APPROVED'
                 else 'EXTERNAL_ALLOWED' end model_residency,
            case when bool_or(src.model_cost_policy='NO_PAID') then 'NO_PAID'
                 else 'PAID_ALLOWED' end model_cost_policy
       from knowledge_documents d
       left join document_evidence de on de.document_id=d.id
       left join evidence e on e.id=de.evidence_id
       left join sources src on src.id=e.source_id
      where d.id = any($1::uuid[])
      group by d.id`,
    [[...new Set(documentIds)]],
  );
  return new Map(
    result.rows.map((row) => [
      row.id,
      {
        modelResidency: row.model_residency,
        modelCostPolicy: row.model_cost_policy,
      },
    ]),
  );
}
