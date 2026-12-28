import type { Postgres } from "./index.js";
import {
  knowledgeRetrievalScopeSql,
  type KnowledgeRetrievalScope,
} from "./knowledge-retrieval-scope.js";

/** A document returned by a document-level channel. */
export interface DocumentChannelRow {
  id: string;
  document_revision: string;
  vault_id?: string;
}

/** Context-pack documents matching every query word; best rank first. */
export async function searchContextPackDocuments(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  input: { query: string; limit: number },
): Promise<DocumentChannelRow[]> {
  const { vaultFilter, lifecycleClause, trustClause, documentScopeClause } =
    knowledgeRetrievalScopeSql(scope);
  const result = await db.pool.query<DocumentChannelRow>(
    `
          with query as (select plainto_tsquery('simple',akp_search_text($2)) terms)
          select d.id,d.vault_id,d.current_revision document_revision
            from knowledge_documents d
            cross join query
           where d.space_id=$1
             ${vaultFilter("d.")}
             and d.lifecycle ${lifecycleClause}
             and ${trustClause("d.")}
             and d.refresh_status not in ('STALE_BLOCKED','INVALID')
             ${documentScopeClause("d.", 4)}
             and (d.layer='context-pack' or d.type='context-pack')
             and d.lexical_search_vector @@ query.terms
           order by ts_rank_cd(d.lexical_search_vector,query.terms) desc,
                    d.path,d.id
           limit $3
          `,
    [scope.spaceId, input.query, input.limit, scope.documentScopeJson],
  );
  return result.rows;
}

/**
 * Source and resource documents inside the raw-source grants that match
 * every query word; most trusted, then best rank first.
 */
export async function searchRawSourceDocuments(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  input: {
    query: string;
    limit: number;
    /** jsonb `[{vault_id,path_prefix}]` of the raw-source grants. */
    rawScopesJson: string;
  },
): Promise<DocumentChannelRow[]> {
  const {
    vaultFilter,
    lifecycleClause,
    trustClause,
    documentScopeClause,
    modeClause,
  } = knowledgeRetrievalScopeSql(scope);
  const result = await db.pool.query<DocumentChannelRow>(
    `
          with query as (select plainto_tsquery('simple',akp_search_text($2)) terms),
          raw_scopes as (
            select scope.vault_id,scope.path_prefix
              from jsonb_to_recordset($4::jsonb)
                as scope(vault_id uuid,path_prefix text)
          )
          select d.id,d.current_revision document_revision
            from knowledge_documents d
            cross join query
           where d.space_id=$1
             ${vaultFilter("d.")}
             and d.lifecycle ${lifecycleClause}
             and ${trustClause("d.")}
             and d.refresh_status not in ('STALE_BLOCKED','INVALID')
             ${documentScopeClause("d.", 5)}
             and (d.layer in ('source','resource') or d.type='raw-resource')
             ${modeClause("d.")}
             and exists(
               select 1
                 from raw_scopes scope
                where scope.vault_id=d.vault_id
                  and (
                    scope.path_prefix is null
                    or d.path=scope.path_prefix
                    or starts_with(d.path,scope.path_prefix || '/')
                  )
             )
             and d.lexical_search_vector @@ query.terms
           order by d.trust_tier desc,
                    ts_rank_cd(d.lexical_search_vector,query.terms) desc,
                    d.path,d.id
           limit $3
          `,
    [
      scope.spaceId,
      input.query,
      input.limit,
      input.rawScopesJson,
      scope.documentScopeJson,
    ],
  );
  return result.rows;
}

/** Project-layer documents matching every query word; newest first. */
export async function searchProjectCodeDocuments(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  input: { query: string; limit: number },
): Promise<DocumentChannelRow[]> {
  const { vaultFilter, lifecycleClause, trustClause, documentScopeClause } =
    knowledgeRetrievalScopeSql(scope);
  const result = await db.pool.query<DocumentChannelRow>(
    `
          with query as (select plainto_tsquery('simple',akp_search_text($2)) terms)
          select d.id,d.current_revision document_revision
            from knowledge_documents d
            cross join query
           where d.space_id=$1
             ${vaultFilter("d.")}
             and d.lifecycle ${lifecycleClause}
             and ${trustClause("d.")}
             and d.refresh_status not in ('STALE_BLOCKED','INVALID')
             ${documentScopeClause("d.", 4)}
             and d.layer='project'
             and d.lexical_search_vector @@ query.terms
           order by d.updated_at desc,
                    ts_rank_cd(d.lexical_search_vector,query.terms) desc,
                    d.id
           limit $3
          `,
    [scope.spaceId, input.query, input.limit, scope.documentScopeJson],
  );
  return result.rows;
}
