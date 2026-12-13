import type { Postgres } from "./index.js";
import type { ActiveEmbeddingGenerationRow } from "./knowledge-retrieval-vector.js";

/** An active community index revision and the graph revision it was built on. */
export interface ActiveCommunityGraphRevisionRow {
  vault_id: string;
  graph_revision: string;
}

/**
 * One active embedding generation per distinct model configuration across
 * every space, so each query embedding model can be loaded once.
 */
export async function readDistinctActiveEmbeddingConfigurations(
  db: Postgres,
): Promise<ActiveEmbeddingGenerationRow[]> {
  const result = await db.pool.query<ActiveEmbeddingGenerationRow>(
    `select distinct on (provider,model,model_revision,dimensions,normalization,
                           input_strategy,configuration_version,configuration_hash)
              id,space_id,vault_id,corpus_revision,provider,model,model_revision,
              dimensions,normalization,input_strategy,configuration_version,
              runtime,configuration_hash
         from embedding_generations
        where status='ACTIVE'`,
  );
  return result.rows;
}

/** The graph revision of each vault's active, non-stale community index. */
export async function readActiveCommunityGraphRevisions(
  db: Postgres,
  input: { spaceId: string; vaultIds: readonly string[] },
): Promise<ActiveCommunityGraphRevisionRow[]> {
  const result = await db.pool.query<ActiveCommunityGraphRevisionRow>(
    `
      select vault_id,graph_revision
        from community_index_revisions
       where space_id=$1 and vault_id=any($2::uuid[])
         and status='ACTIVE' and stale=false
      `,
    [input.spaceId, input.vaultIds],
  );
  return result.rows;
}

/** True when any of the vaults has an active embedding generation. */
export async function hasActiveEmbeddingGeneration(
  db: Postgres,
  input: { spaceId: string; vaultIds: readonly string[] },
): Promise<boolean> {
  const result = await db.pool.query(
    `select 1 from embedding_generations
      where space_id=$1 and vault_id=any($2::uuid[]) and status='ACTIVE'
      limit 1`,
    [input.spaceId, input.vaultIds],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Per vault, the newest active embedding generation that matches the vault's
 * current vector revision.
 */
export async function readCurrentActiveEmbeddingGenerations(
  db: Postgres,
  input: { spaceId: string; vaultIds: readonly string[] },
): Promise<ActiveEmbeddingGenerationRow[]> {
  const result = await db.pool.query<ActiveEmbeddingGenerationRow>(
    `
      select distinct on (g.vault_id)
             g.id,g.space_id,g.vault_id,g.corpus_revision,g.provider,g.model,
             g.model_revision,g.dimensions,g.normalization,g.input_strategy,
             g.configuration_version,g.runtime,g.configuration_hash
        from embedding_generations g
        join vault_index_revisions i
          on i.space_id=g.space_id and i.vault_id=g.vault_id
         and i.vector_revision=g.corpus_revision
       where g.space_id=$1 and g.vault_id=any($2::uuid[])
         and g.status='ACTIVE'
       order by g.vault_id,g.activated_at desc nulls last,g.created_at desc
      `,
    [input.spaceId, input.vaultIds],
  );
  return result.rows;
}
