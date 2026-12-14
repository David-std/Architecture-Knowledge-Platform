import type { Postgres } from "./index.js";
import {
  knowledgeRetrievalScopeSql,
  type KnowledgeRetrievalScope,
} from "./knowledge-retrieval-scope.js";

/** A member document of a routed community, with its orientation score. */
export interface CommunityCandidateRow {
  id: string;
  vault_id: string;
  document_revision: string;
  community_key: string;
  community_revision: string;
  orientation_score: number;
  /** Retrieved seed documents in the same community (DRIFT); null for GLOBAL. */
  seed_document_ids: string[] | null;
}

/** One bounded typed path from a seed document to a candidate. */
export interface GraphTraversalRow {
  seed_document_id: string;
  seed_vault_id: string;
  target_document_id: string;
  hops: number;
  graph_score: number;
  path_document_ids: string[];
  path_relation_types: string[];
  path_directions: string[];
}

/** A document on a graph path, read to re-check its scope and state. */
export interface GraphDocumentRow {
  id: string;
  space_id: string;
  vault_id: string;
  external_id: string | null;
  path: string;
  current_revision: string;
  lifecycle: string;
  refresh_status: string;
  trust_tier: string;
}

/**
 * Members of the active community index routed by the query: in GLOBAL mode
 * every community ranked by its summary text, in DRIFT mode the communities
 * of the seed documents, excluding the seeds themselves.
 */
export async function searchCommunityCandidates(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  input: {
    query: string;
    seedDocumentIds: readonly string[];
    graphMode: "GLOBAL" | "DRIFT";
    limit: number;
    /** jsonb `[{vault_id,path_prefix}]` the graph may reach. */
    graphScopesJson: string;
  },
): Promise<CommunityCandidateRow[]> {
  const {
    vaultFilter,
    lifecycleClause,
    trustClause,
    modeClause,
    rawAuthorizationClause,
  } = knowledgeRetrievalScopeSql(scope);
  const result = await db.pool.query<CommunityCandidateRow>(
    `
          with graph_scopes as (
            select scope.vault_id,scope.path_prefix
              from jsonb_to_recordset($8::jsonb)
                as scope(vault_id uuid,path_prefix text)
          ), scoped_seeds as (
            select d.id
              from knowledge_documents d
              join graph_scopes scope on scope.vault_id=d.vault_id
             where d.id=any($4::uuid[])
               and d.space_id=$1
               and (
                 scope.path_prefix is null
                 or d.path=scope.path_prefix
                 or starts_with(d.path,scope.path_prefix || '/')
               )
          ), query as (
            select plainto_tsquery('simple',$2) terms
          ),
          active_community as (
            select r.id revision_id,r.vault_id,r.community_revision,
                   c.community_key,c.member_count,c.summary
              from community_index_revisions r
              join vault_index_revisions vi
                on vi.space_id=r.space_id and vi.vault_id=r.vault_id
               and vi.graph_revision=vi.corpus_revision
               and r.graph_revision=vi.graph_revision
              join community_index_communities c on c.revision_id=r.id
             where r.space_id=$1
               and r.vault_id=any($3::uuid[])
               and r.status='ACTIVE' and r.stale=false
               and c.summary_lifecycle='DERIVED_INDEX'
               and c.citable=false
          ),
          drift_community as (
            select m.revision_id,m.community_key,
                   array_agg(distinct m.document_id) seed_document_ids
              from community_index_memberships m
             where m.document_id in (select id from scoped_seeds)
             group by m.revision_id,m.community_key
          ),
          oriented as (
            select ac.*,
                   ts_rank_cd(
                     to_tsvector('simple',coalesce(ac.summary,'')),
                     query.terms
                   ) text_score,
                   case when dc.community_key is not null then 1 else 0 end
                     seed_match,
                   dc.seed_document_ids
              from active_community ac
              cross join query
              left join drift_community dc
                on dc.revision_id=ac.revision_id
               and dc.community_key=ac.community_key
             where $5::text='GLOBAL'
                or dc.community_key is not null
          )
          select d.id,d.vault_id,d.current_revision document_revision,
                 o.community_key,o.community_revision,o.seed_document_ids,
                 (
                   100 * o.seed_match +
                   10 * o.text_score +
                   ln(greatest(o.member_count,1) + 1)
                 )::double precision orientation_score
            from oriented o
            join community_index_memberships m
              on m.revision_id=o.revision_id
             and m.community_key=o.community_key
            join knowledge_documents d on d.id=m.document_id
            join graph_scopes scope on scope.vault_id=d.vault_id
           where d.space_id=$1
             and (
               scope.path_prefix is null
               or d.path=scope.path_prefix
               or starts_with(d.path,scope.path_prefix || '/')
             )
             ${vaultFilter("d.")}
             and d.lifecycle ${lifecycleClause}
             and ${trustClause("d.")}
             and d.refresh_status not in ('STALE_BLOCKED','INVALID')
             ${modeClause("d.")}
             ${rawAuthorizationClause("d.", 7)}
             and not (
               $5::text='DRIFT'
               and exists(select 1 from scoped_seeds)
               and d.id in (select id from scoped_seeds)
             )
           order by orientation_score desc,o.community_key,d.id
           limit $6
          `,
    [
      scope.spaceId,
      input.query,
      scope.vaultIds,
      input.seedDocumentIds,
      input.graphMode,
      input.limit,
      scope.rawAuthorizationJson,
      input.graphScopesJson,
    ],
  );
  return result.rows;
}

/**
 * Bounded typed traversal from the seed documents over in-scope relations of
 * the seed's own vault. Each candidate keeps its best `maxPathsPerCandidate`
 * paths; candidates are ranked by their summed path score.
 */
export async function traverseKnowledgeGraph(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  input: {
    seedDocumentIds: readonly string[];
    maxHops: number;
    relationTypes: readonly string[];
    /** jsonb object of relation type to weight. */
    relationWeightsJson: string;
    decay: number;
    direction: string;
    /** jsonb `[{vault_id,path_prefix}]` the graph may reach. */
    graphScopesJson: string;
    maxPathsPerCandidate: number;
    maxCandidates: number;
    maxFanout: number;
  },
): Promise<GraphTraversalRow[]> {
  const { lifecycleClause, trustClause, modeClause, rawAuthorizationClause } =
    knowledgeRetrievalScopeSql(scope);
  const result = await db.pool.query<GraphTraversalRow>(
    `
            with recursive
            graph_scopes as (
              select scope.vault_id,scope.path_prefix
                from jsonb_to_recordset($8::jsonb)
                  as scope(vault_id uuid,path_prefix text)
            ),
            scoped_documents as (
              select d.id,d.space_id,d.vault_id,d.external_id,d.path,
                     d.lifecycle,d.refresh_status
                from knowledge_documents d
                join graph_scopes scope on scope.vault_id=d.vault_id
               where d.id=any($2::uuid[])
                 and d.space_id=$1
                 and d.lifecycle ${lifecycleClause}
                 and ${trustClause("d.")}
                 and d.refresh_status not in ('STALE_BLOCKED','INVALID')
                 ${modeClause("d.")}
                 ${rawAuthorizationClause("d.", 12)}
                 and (
                   scope.path_prefix is null
                   or d.path=scope.path_prefix
                   or starts_with(d.path,scope.path_prefix || '/')
                 )
               order by array_position($2::uuid[],d.id)
               limit $10::integer
            ),
            oriented_edges as (
              select distinct r.id,r.relation_type,
                     r.from_document_id current_document_id,
                     r.to_document_id next_document_id,
                     'outgoing' direction,
                     r.weight::double precision weight,
                     edge_from.vault_id
                from knowledge_relations r
                join knowledge_documents edge_from
                  on edge_from.id=r.from_document_id
                 and edge_from.space_id=$1
                join knowledge_documents edge_to
                  on edge_to.id=r.to_document_id
                 and edge_to.space_id=$1
                 and edge_to.vault_id=edge_from.vault_id
                join graph_scopes scope on scope.vault_id=edge_from.vault_id
               where r.space_id=$1
                 and r.relation_type=any($4::text[])
                 and r.weight is not null
                 and r.weight >= 0
                 and r.weight <= 1000000
                 and edge_from.lifecycle ${lifecycleClause}
                 and edge_to.lifecycle ${lifecycleClause}
                 and ${trustClause("edge_from.")}
                 and ${trustClause("edge_to.")}
                 and edge_from.refresh_status not in ('STALE_BLOCKED','INVALID')
                 and edge_to.refresh_status not in ('STALE_BLOCKED','INVALID')
                 ${modeClause("edge_from.")}
                 ${modeClause("edge_to.")}
                 ${rawAuthorizationClause("edge_from.", 12)}
                 ${rawAuthorizationClause("edge_to.", 12)}
                 and $7::text in ('outgoing','both')
                 and (
                   scope.path_prefix is null
                   or (
                     (
                       edge_from.path=scope.path_prefix
                       or starts_with(edge_from.path,scope.path_prefix || '/')
                     )
                     and (
                       edge_to.path=scope.path_prefix
                       or starts_with(edge_to.path,scope.path_prefix || '/')
                     )
                   )
                 )
              union all
              select distinct r.id,r.relation_type,
                     r.to_document_id current_document_id,
                     r.from_document_id next_document_id,
                     'incoming' direction,
                     r.weight::double precision weight,
                     edge_to.vault_id
                from knowledge_relations r
                join knowledge_documents edge_from
                  on edge_from.id=r.from_document_id
                 and edge_from.space_id=$1
                join knowledge_documents edge_to
                  on edge_to.id=r.to_document_id
                 and edge_to.space_id=$1
                 and edge_to.vault_id=edge_from.vault_id
                join graph_scopes scope on scope.vault_id=edge_to.vault_id
               where r.space_id=$1
                 and r.relation_type=any($4::text[])
                 and r.weight is not null
                 and r.weight >= 0
                 and r.weight <= 1000000
                 and edge_from.lifecycle ${lifecycleClause}
                 and edge_to.lifecycle ${lifecycleClause}
                 and ${trustClause("edge_from.")}
                 and ${trustClause("edge_to.")}
                 and edge_from.refresh_status not in ('STALE_BLOCKED','INVALID')
                 and edge_to.refresh_status not in ('STALE_BLOCKED','INVALID')
                 ${modeClause("edge_from.")}
                 ${modeClause("edge_to.")}
                 ${rawAuthorizationClause("edge_from.", 12)}
                 ${rawAuthorizationClause("edge_to.", 12)}
                 and $7::text in ('incoming','both')
                 and (
                   scope.path_prefix is null
                   or (
                     (
                       edge_from.path=scope.path_prefix
                       or starts_with(edge_from.path,scope.path_prefix || '/')
                     )
                     and (
                       edge_to.path=scope.path_prefix
                       or starts_with(edge_to.path,scope.path_prefix || '/')
                     )
                   )
                 )
            ),
            graph_paths(
              seed_document_id,seed_vault_id,current_document_id,hops,
              graph_score,visited_document_ids,path_document_ids,
              path_relation_types,path_directions
            ) as (
              select d.id,d.vault_id,d.id,0,1::double precision,
                     array[d.id]::uuid[],array[d.id]::uuid[],
                     array[]::text[],array[]::text[]
                from scoped_documents d
              union all
              select gp.seed_document_id,gp.seed_vault_id,next_doc.id,
                     gp.hops+1,
                     gp.graph_score
                       * coalesce(
                           ($5::jsonb ->> edge.relation_type)::double precision,
                           1::double precision
                         )
                       * edge.weight
                        * $6::double precision,
                     array_append(gp.visited_document_ids,next_doc.id),
                     array_append(gp.path_document_ids,next_doc.id),
                     array_append(gp.path_relation_types,edge.relation_type),
                     array_append(gp.path_directions,edge.direction)
                from graph_paths gp
                join lateral (
                  select candidate_edge.*
                   from oriented_edges candidate_edge
                   where candidate_edge.current_document_id=gp.current_document_id
                     and candidate_edge.vault_id=gp.seed_vault_id
                   order by candidate_edge.weight
                              * coalesce(
                                  ($5::jsonb ->> candidate_edge.relation_type)::double precision,
                                  1::double precision
                                ) desc,
                            candidate_edge.relation_type,candidate_edge.id
                   limit $11::integer
                ) edge on true
                join knowledge_documents next_doc
                  on next_doc.id=edge.next_document_id
                 and next_doc.space_id=$1
                 and next_doc.vault_id=gp.seed_vault_id
                 and next_doc.lifecycle ${lifecycleClause}
                 and ${trustClause("next_doc.")}
                 and next_doc.refresh_status not in ('STALE_BLOCKED','INVALID')
                 ${modeClause("next_doc.")}
                 ${rawAuthorizationClause("next_doc.", 12)}
               where gp.hops < $3::integer
                 and not (next_doc.id=any(gp.visited_document_ids))
            ),
            unique_paths as (
              select distinct on (
                       gp.seed_document_id,gp.current_document_id,
                       gp.path_document_ids,gp.path_relation_types,
                       gp.path_directions
                     ) gp.*
                from graph_paths gp
               where gp.hops>0
               order by gp.seed_document_id,gp.current_document_id,
                        gp.path_document_ids,gp.path_relation_types,
                        gp.path_directions,gp.graph_score desc
            ),
            ranked_paths as (
              select path.*,
                     row_number() over (
                       partition by path.current_document_id
                       order by path.graph_score desc,path.hops,
                                path.seed_document_id,path.path_document_ids,
                                path.path_relation_types,path.path_directions
                     ) as path_rank
                from unique_paths path
            ),
            candidate_scores as (
              select current_document_id target_document_id,
                     sum(graph_score) graph_score
                from ranked_paths
               where path_rank <= $9::integer
               group by current_document_id
            ),
            ranked_candidates as (
              select target_document_id,
                     row_number() over (
                       order by graph_score desc,target_document_id
                     ) as candidate_rank
                from candidate_scores
            )
            select rp.seed_document_id,rp.seed_vault_id,
                   rp.current_document_id target_document_id,
                   rp.hops,rp.graph_score,rp.path_document_ids,
                   rp.path_relation_types,rp.path_directions
              from ranked_paths rp
              join ranked_candidates rc
                on rc.target_document_id=rp.current_document_id
             where rp.path_rank <= $9::integer
               and rc.candidate_rank <= $10::integer
             order by rc.candidate_rank,rp.path_rank
            `,
    [
      scope.spaceId,
      input.seedDocumentIds,
      input.maxHops,
      input.relationTypes,
      input.relationWeightsJson,
      input.decay,
      input.direction,
      input.graphScopesJson,
      input.maxPathsPerCandidate,
      input.maxCandidates,
      input.maxFanout,
      scope.rawAuthorizationJson,
    ],
  );
  return result.rows;
}

/** The documents on graph paths, limited to the scope's space and vaults. */
export async function readGraphPathDocuments(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  documentIds: readonly string[],
): Promise<GraphDocumentRow[]> {
  const result = await db.pool.query<GraphDocumentRow>(
    `
          select id,space_id,vault_id,external_id,path,current_revision,
                 lifecycle,refresh_status,trust_tier
            from knowledge_documents
           where id=any($1::uuid[])
             and space_id=$2
             and vault_id=any($3::uuid[])
          `,
    [documentIds, scope.spaceId, scope.vaultIds],
  );
  return result.rows;
}

/**
 * Retrievable leaf units per document, for the document length prior. Units
 * that only contain others are not retrievable on their own and do not count.
 */
export async function readDocumentUnitCounts(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  documentIds: readonly string[],
): Promise<Map<string, number>> {
  if (documentIds.length === 0) return new Map();
  const result = await db.pool.query<{ document_id: string; units: number }>(
    `
          select u.document_id,count(*)::int units
            from knowledge_units u
           where u.document_id=any($1::uuid[])
             and u.space_id=$2
             and u.vault_id=any($3::uuid[])
             and u.lifecycle in ('ACTIVE','DISPUTED','SUPERSEDED')
             and not coalesce(u.container_only,false)
           group by u.document_id
          `,
    [documentIds, scope.spaceId, scope.vaultIds],
  );
  return new Map(
    result.rows.map((row) => [String(row.document_id), Number(row.units)]),
  );
}
