import type { Postgres } from "./index.js";
import type { ActiveEmbeddingGenerationRow } from "./knowledge-retrieval-vector.js";

/** The lexical projection revision of one vault. */
export interface VaultLexicalRevisionRow {
  vault_id: string;
  lexical_revision: string | null;
}

/** A knowledge document row, tombstoned or not, located by its path. */
export interface KnowledgeDocumentPathRow {
  id: string;
  vault_id: string;
  path: string;
  external_id: string | null;
  trust_tier: string;
}

/** The lexical revision each vault's index was projected from. */
export async function readVaultLexicalRevisions(
  db: Postgres,
  input: { spaceId: string; vaultIds: readonly string[] },
): Promise<VaultLexicalRevisionRow[]> {
  const result = await db.pool.query<VaultLexicalRevisionRow>(
    `select vault_id,lexical_revision from vault_index_revisions
      where space_id=$1 and vault_id=any($2::uuid[])`,
    [input.spaceId, input.vaultIds],
  );
  return result.rows;
}

/**
 * The document rows of the vaults at the given paths, tombstoned rows
 * included, so a path deleted since a revision still resolves to its vault.
 */
export async function readKnowledgeDocumentsByPath(
  db: Postgres,
  input: {
    spaceId: string;
    vaultIds: readonly string[];
    paths: readonly string[];
  },
): Promise<KnowledgeDocumentPathRow[]> {
  const result = await db.pool.query<KnowledgeDocumentPathRow>(
    `select id,vault_id,path,external_id,trust_tier from knowledge_documents
      where space_id=$1 and vault_id=any($2::uuid[]) and path=any($3::text[])`,
    [input.spaceId, input.vaultIds, input.paths],
  );
  return result.rows;
}

/**
 * The active embedding generations of the vaults, ordered by vault and
 * newest activation first.
 */
export async function readActiveEmbeddingGenerationsByActivation(
  db: Postgres,
  vaultIds: readonly string[],
): Promise<ActiveEmbeddingGenerationRow[]> {
  const result = await db.pool.query<ActiveEmbeddingGenerationRow>(
    `select id,space_id,vault_id,corpus_revision,provider,model,model_revision,
            dimensions,normalization,input_strategy,configuration_version,
            runtime,configuration_hash
       from embedding_generations
      where vault_id=any($1::uuid[]) and status='ACTIVE'
      order by vault_id,activated_at desc nulls last`,
    [vaultIds],
  );
  return result.rows;
}
