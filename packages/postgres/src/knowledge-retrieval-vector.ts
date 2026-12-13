import type { Postgres } from "./index.js";
import {
  knowledgeRetrievalScopeSql,
  type KnowledgeRetrievalScope,
} from "./knowledge-retrieval-scope.js";

/** A unit ranked by cosine similarity within one embedding generation. */
export interface VectorCandidateRow {
  generation_id: string;
  vault_id: string;
  id: string;
  unit_id: string;
  unit_type: string;
  document_revision: string;
  score: number;
}

/** The newest usable embedding generation of a vault. */
export interface ActiveEmbeddingGenerationRow {
  id: string;
  space_id: string;
  vault_id: string;
  corpus_revision: string;
  provider: string;
  model: string;
  model_revision: string;
  dimensions: number;
  normalization: string;
  input_strategy: string;
  configuration_version: string;
  runtime: string;
  configuration_hash: string;
}

/**
 * Per vault, the generation that matches the vault's vector revision: the
 * ACTIVE one, or with `includeReady` also a READY one being built.
 */
export async function readActiveEmbeddingGenerations(
  db: Postgres,
  input: {
    spaceId: string;
    vaultIds: readonly string[];
    includeReady: boolean;
  },
): Promise<ActiveEmbeddingGenerationRow[]> {
  const generationStatus = input.includeReady
    ? "in ('ACTIVE','READY')"
    : "='ACTIVE'";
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
         and g.status ${generationStatus}
       order by g.vault_id,(g.status='ACTIVE') desc,
                g.activated_at desc nulls last,g.created_at desc
      `,
    [input.spaceId, input.vaultIds],
  );
  return result.rows;
}

/**
 * Current, embedding-eligible units of one vault nearest to the query
 * vector in one generation; nearest first.
 */
export async function searchVectorKnowledgeUnits(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  input: {
    generationId: string;
    vaultId: string;
    dimensions: number;
    /** The query embedding as a pgvector literal. */
    queryVector: string;
    limit: number;
  },
): Promise<VectorCandidateRow[]> {
  const {
    lifecycleClause,
    trustClause,
    documentScopeClause,
    modeClause,
    rawAuthorizationClause,
  } = knowledgeRetrievalScopeSql(scope);
  const dimensions = input.dimensions;
  if (!Number.isSafeInteger(dimensions) || dimensions < 1) {
    throw new Error("EMBEDDING_GENERATION_DIMENSIONS_INVALID");
  }
  const result = await db.pool.query<VectorCandidateRow>(
    `
              select $1::uuid generation_id,u.vault_id,
                     u.document_id id,u.id unit_id,u.unit_type,
                     u.document_revision,
                     1 - (e.embedding::vector(${dimensions}) <=> $3::vector(${dimensions})) score
                from unit_embeddings e
                join embedding_generations g on g.id=e.generation_id
                join knowledge_units u on u.id=e.unit_id
                join knowledge_documents d on d.id=u.document_id
               where e.generation_id=$1 and u.space_id=$2 and u.vault_id=$4
                 and e.embedding_dimensions=${dimensions}
                 and e.content_hash=u.content_hash
                 and u.corpus_revision=g.corpus_revision
                 and (not akp_embedding_strategy_is_contextual(g.input_strategy)
                   or e.input_hash=akp_embedding_unit_input_hash(g.input_strategy,u.id,d.title,u.heading_path,u.body,u.locator))
                 and u.embedding_eligible
                 and u.lifecycle ${lifecycleClause}
                 and ${trustClause("u.")}
                 and d.lifecycle ${lifecycleClause}
                 and ${trustClause("d.")}
                 and d.refresh_status not in ('STALE_BLOCKED','INVALID')
                 ${documentScopeClause("d.", 7)}
                 ${modeClause("d.")}
                 ${rawAuthorizationClause("d.", 6)}
               order by e.embedding::vector(${dimensions}) <=> $3::vector(${dimensions}),
                        u.document_id,u.id
               limit $5
              `,
    [
      input.generationId,
      scope.spaceId,
      input.queryVector,
      input.vaultId,
      input.limit,
      scope.rawAuthorizationJson,
      scope.documentScopeJson,
    ],
  );
  return result.rows;
}
