import type { Postgres } from "@akp/postgres";
import { buildEmbeddingIndex } from "./embedding-index.js";
import { vaultEmbeddingProvider } from "./vault-embedding-provider.js";

interface VaultScope {
  spaceId: string;
  vaultId: string;
}

/**
 * Every publication projects the vault again under its new revision, and the
 * vectors in use keep the previous copy alive until theirs are ready. Once the
 * current revision answers on its own, older copies have no reader (a query
 * about a past date reads Git), so they go. Units that a reviewed proposition
 * cites stay.
 */
export async function removeSupersededUnits(
  db: Postgres,
  { spaceId, vaultId }: VaultScope,
): Promise<number> {
  const removed = await db.pool.query(
    `delete from knowledge_units u
      using vault_index_revisions i
      where i.space_id=$1 and i.vault_id=$2
        and u.space_id=i.space_id and u.vault_id=i.vault_id
        and i.lexical_revision=i.corpus_revision
        and u.corpus_revision<>i.corpus_revision
        and not exists (
          select 1 from embedding_generations g
           where g.vault_id=u.vault_id and g.status='ACTIVE'
             and g.corpus_revision=u.corpus_revision)
        and not exists (
          select 1 from reviewed_source_propositions p where p.unit_id=u.id)`,
    [spaceId, vaultId],
  );
  return removed.rowCount ?? 0;
}

/**
 * Runs `work` unless the index of the vault is already being made somewhere,
 * by a person who asked for it or by the worker. Null when it is.
 */
export async function withVaultIndexTurn<Result>(
  db: Postgres,
  vaultId: string,
  work: () => Promise<Result>,
): Promise<{ done: Result } | null> {
  const client = await db.pool.connect();
  const key = `akp-vault-index:${vaultId}`;
  try {
    const { rows } = await client.query<{ mine: boolean }>(
      "select pg_try_advisory_lock(hashtextextended($1,0)) mine",
      [key],
    );
    if (!rows[0]?.mine) return null;
    try {
      return { done: await work() };
    } finally {
      await client.query("select pg_advisory_unlock(hashtextextended($1,0))", [
        key,
      ]);
    }
  } finally {
    client.release();
  }
}

export interface VectorBuildStep extends VaultScope {
  corpusRevision: string;
  finished: boolean;
}

/**
 * Leaves waiting for vectors the vaults published before this server made
 * them, so that nobody has to rebuild each one by hand. Returns how many.
 */
export async function requestMissingVectors(db: Postgres): Promise<number> {
  const asked = await db.pool.query(
    `update vault_index_revisions i
        set warnings=(select coalesce(jsonb_agg(value),'[]'::jsonb)
                        from jsonb_array_elements_text(i.warnings) value
                       where value<>all($1::text[]))
                     || '["VECTOR_BUILD_PENDING"]'::jsonb,
            updated_at=now()
      where i.vector_revision is null
        and i.lexical_revision=i.corpus_revision
        and i.warnings ?| $1::text[]
        and exists(select 1 from knowledge_units u
                    where u.vault_id=i.vault_id
                      and u.corpus_revision=i.corpus_revision)`,
    [
      [
        "VECTOR_PROVIDER_NOT_CONFIGURED",
        "VECTOR_DISABLED",
        "VECTOR_DISABLED_PENDING_BENCHMARK",
      ],
    ],
  );
  return asked.rowCount ?? 0;
}

/**
 * Continue the vectors of one vault for at most `sliceMs`. What is published
 * is found by its words at once; its vectors follow here, a slice at a time,
 * so that a large vault never holds back ingestion or other publications.
 * Returns null when no vault waits for vectors.
 */
export async function resumeVectorBuild(
  db: Postgres,
  options: { sliceMs: number; provider?: typeof vaultEmbeddingProvider },
): Promise<VectorBuildStep | null> {
  const waiting = await db.pool.query<{
    space_id: string;
    vault_id: string;
    corpus_revision: string;
  }>(
    `select space_id,vault_id,corpus_revision from vault_index_revisions
      where warnings ? 'VECTOR_BUILD_PENDING'
      order by updated_at limit 1`,
  );
  const row = waiting.rows[0];
  if (!row) return null;
  const step = {
    spaceId: row.space_id,
    vaultId: row.vault_id,
    corpusRevision: row.corpus_revision,
  };
  const mark = (warning: string) =>
    db.pool.query(
      // The next vault waiting takes the next turn.
      `update vault_index_revisions
          set warnings=(select coalesce(jsonb_agg(value),'[]'::jsonb)
                          from jsonb_array_elements_text(warnings) value
                         where value<>'VECTOR_BUILD_PENDING') || to_jsonb($4::text),
              updated_at=now()
        where space_id=$1 and vault_id=$2 and corpus_revision=$3`,
      [step.spaceId, step.vaultId, step.corpusRevision, warning],
    );
  let warning = "VECTOR_PROVIDER_CONFIGURATION_INVALID";
  try {
    const provider = await (options.provider ?? vaultEmbeddingProvider)(
      db,
      step.vaultId,
    );
    if (!provider) {
      await mark("VECTOR_PROVIDER_NOT_CONFIGURED");
      return { ...step, finished: true };
    }
    warning = "VECTOR_BUILD_FAILED";
    const turn = await withVaultIndexTurn(db, step.vaultId, () =>
      buildEmbeddingIndex(db, {
        ...step,
        provider,
        activate: true,
        sliceMs: options.sliceMs,
      }),
    );
    // Someone is rebuilding it: it stays waiting, behind the others.
    if (!turn) {
      await mark("VECTOR_BUILD_PENDING");
      return null;
    }
    const built = turn.done;
    // The vectors are in use by now: copies left behind go with the next build.
    if (built.activated)
      await removeSupersededUnits(db, step).catch((error: unknown) =>
        report("SUPERSEDED_UNITS_KEPT", step, error),
      );
    else await mark("VECTOR_BUILD_PENDING");
    return { ...step, finished: built.activated };
  } catch (error) {
    // As for a build that follows a publication: the vectors in use stay, and
    // the marker says that the new ones failed.
    report(warning, step, error);
    await mark(warning);
    return { ...step, finished: true };
  }
}

/** Where it failed, without the message: it may quote a document. */
function report(event: string, { vaultId }: VaultScope, error: unknown): void {
  const { name, code, stack } = Object(error) as {
    name?: unknown;
    code?: unknown;
    stack?: unknown;
  };
  process.stderr.write(
    `${JSON.stringify({
      level: "warn",
      event,
      vaultId,
      kind: name,
      code,
      at: String(stack ?? "")
        .split("\n")
        .filter((line) => /^\s+at /u.test(line))
        .slice(0, 6)
        .map((line) => line.trim()),
    })}\n`,
  );
}
