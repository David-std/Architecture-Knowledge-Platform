import type { Postgres } from "./index.js";

/** The registered evaluation pack of an enabled vault; one row or none. */
export async function readVaultEvalPackRows(
  db: Postgres,
  input: { vaultId: string; spaceId: string },
): Promise<Array<{ eval_pack: unknown }>> {
  const result = await db.pool.query<{ eval_pack: unknown }>(
    `select eval_pack from vaults
      where id=$1 and space_id=$2 and enabled=true`,
    [input.vaultId, input.spaceId],
  );
  return result.rows;
}

/** A persisted evaluation case. */
export interface EvalCaseRow {
  id: string;
  category: string;
  query: string;
  expected: unknown;
  critical: boolean;
}

/** The active persisted evaluation cases that apply to a space and vault. */
export async function listActiveEvalCases(
  db: Postgres,
  input: { spaceId: string; vaultId: string | null },
): Promise<EvalCaseRow[]> {
  const persisted = await db.pool.query<EvalCaseRow>(
    `select id,category,query,expected,critical from eval_cases
      where active=true and (space_id is null or space_id=$1)
        and ($2::uuid is null or vault_id is null or vault_id=$2)
      order by id`,
    [input.spaceId, input.vaultId],
  );
  return persisted.rows;
}

/** The external id and path of the vault's documents among `documentIds`. */
export async function readEvalDocumentIdentities(
  db: Postgres,
  input: {
    documentIds: readonly string[];
    spaceId: string;
    vaultId: string | null;
  },
): Promise<Array<{ id: string; external_id: string | null; path: string }>> {
  const result = await db.pool.query<{
    id: string;
    external_id: string | null;
    path: string;
  }>(
    "select id,external_id,path from knowledge_documents where id=any($1::uuid[]) and space_id=$2 and vault_id=$3",
    [input.documentIds, input.spaceId, input.vaultId],
  );
  return result.rows;
}

/** The current revision of the most recently imported matching vault. */
export async function readLatestImportedVaultRevision(
  db: Postgres,
  input: { spaceId: string; vaultId: string | null },
): Promise<string | null | undefined> {
  const revision = await db.pool.query<{ current_revision: string | null }>(
    `select current_revision from vaults where space_id=$1
      and ($2::uuid is null or id=$2)
      order by last_imported_at desc nulls last limit 1`,
    [input.spaceId, input.vaultId],
  );
  return revision.rows[0]?.current_revision;
}

/** Records a finished evaluation run. */
export async function insertEvalRun(
  db: Postgres,
  input: {
    runId: string;
    spaceId: string;
    vaultId: string | null;
    evalPack: string;
    corpusRevision: string;
    retrievalConfigJson: string;
    metricsJson: string;
    status: string;
  },
): Promise<void> {
  await db.pool.query(
    `
    insert into eval_runs(id,space_id,vault_id,eval_pack,corpus_revision,retrieval_config,metrics,status)
    values($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)
    `,
    [
      input.runId,
      input.spaceId,
      input.vaultId,
      input.evalPack,
      input.corpusRevision,
      input.retrievalConfigJson,
      input.metricsJson,
      input.status,
    ],
  );
}

/** The latest 50 evaluation runs of the given spaces and vaults. */
export async function listEvalRuns(
  db: Postgres,
  input: { spaceIds: readonly string[]; vaultIds: readonly string[] },
): Promise<Record<string, unknown>[]> {
  const result = await db.pool.query<Record<string, unknown>>(
    `select id,space_id,vault_id,eval_pack,corpus_revision,metrics,status,created_at
           from eval_runs
          where space_id=any($1::uuid[])
            and vault_id=any($2::uuid[])
          order by created_at desc limit 50`,
    [input.spaceIds, input.vaultIds],
  );
  return result.rows;
}
