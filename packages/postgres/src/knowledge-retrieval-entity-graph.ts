import type { Postgres } from "./index.js";
import {
  knowledgeRetrievalScopeSql,
  type KnowledgeRetrievalScope,
} from "./knowledge-retrieval-scope.js";

/**
 * Entity graph channel reads. Every hop enforces the retrieval scope: an
 * entity is a candidate only through a fact whose provenance document, or a
 * mention whose unit and document, the caller may read; traversal follows
 * only such facts; and only such units are returned. Rows belong to the
 * vault's current graph revision, and units to its current lexical revision.
 */

/** A vault's entity graph build next to its current graph revision. */
export interface EntityGraphBuildRow {
  vault_id: string;
  built_revision: string | null;
  graph_revision: string | null;
}

export async function readEntityGraphBuilds(
  db: Postgres,
  input: { spaceId: string; vaultIds: readonly string[] },
): Promise<EntityGraphBuildRow[]> {
  const result = await db.pool.query<EntityGraphBuildRow>(
    `
      select i.vault_id,b.graph_revision built_revision,i.graph_revision
        from vault_index_revisions i
        left join knowledge_entity_graph_builds b
          on b.vault_id=i.vault_id and b.space_id=i.space_id
       where i.space_id=$1 and i.vault_id=any($2::uuid[])
       order by i.vault_id
    `,
    [input.spaceId, [...input.vaultIds]],
  );
  return result.rows;
}

/** The entity graph one vault has built, for its settings page. */
export interface EntityGraphState {
  entities: number;
  facts: number;
  mentions: number;
  builtAt: string;
  /** Built at the vault's current graph revision; only then it is used. */
  current: boolean;
}

/** Null when the vault has no entity graph, or an empty one. */
export async function readEntityGraphState(
  db: Postgres,
  input: { spaceId: string; vaultId: string },
): Promise<EntityGraphState | null> {
  const result = await db.pool.query<{
    entity_count: number;
    fact_count: number;
    mention_count: number;
    built_at: Date;
    current: boolean;
  }>(
    `select b.entity_count,b.fact_count,b.mention_count,b.built_at,
            coalesce(i.graph_revision=b.graph_revision,false) "current"
       from knowledge_entity_graph_builds b
       left join vault_index_revisions i
         on i.vault_id=b.vault_id and i.space_id=b.space_id
      where b.space_id=$1 and b.vault_id=$2 and b.entity_count>0`,
    [input.spaceId, input.vaultId],
  );
  const row = result.rows[0];
  return row
    ? {
        entities: row.entity_count,
        facts: row.fact_count,
        mentions: row.mention_count,
        builtAt: row.built_at.toISOString(),
        current: row.current,
      }
    : null;
}

/** An entity whose name keys overlap the query's, readable by the caller. */
export interface EntityCandidateRow {
  entity_id: string;
  vault_id: string;
  display_name: string;
  aliases: string[];
  node_kind: "ENTITY" | "CONCEPT";
  mention_count: number;
}

export function entityDocumentPredicates(
  scope: KnowledgeRetrievalScope,
  alias: string,
  rawParameter: number,
  documentScopeParameter: number,
): string {
  const {
    lifecycleClause,
    trustClause,
    documentScopeClause,
    modeClause,
    rawAuthorizationClause,
  } = knowledgeRetrievalScopeSql(scope);
  return `
    ${alias}.space_id=$1
    and ${alias}.lifecycle ${lifecycleClause}
    and ${trustClause(`${alias}.`)}
    and ${alias}.refresh_status not in ('STALE_BLOCKED','INVALID')
    ${documentScopeClause(`${alias}.`, documentScopeParameter)}
    ${modeClause(`${alias}.`)}
    ${rawAuthorizationClause(`${alias}.`, rawParameter)}`;
}

export function entityUnitPredicates(
  scope: KnowledgeRetrievalScope,
  alias: string,
): string {
  const { lifecycleClause, trustClause } = knowledgeRetrievalScopeSql(scope);
  return `${alias}.lifecycle ${lifecycleClause} and ${trustClause(`${alias}.`)}`;
}

/**
 * Entities sharing a name token or stem with the query, most shared keys
 * first. Linking itself (coverage, specificity) is scored by the caller.
 */
export async function searchKnowledgeEntityCandidates(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  input: { matchKeys: readonly string[]; limit: number },
): Promise<EntityCandidateRow[]> {
  if (input.matchKeys.length === 0) return [];
  const { vaultFilter } = knowledgeRetrievalScopeSql(scope);
  const result = await db.pool.query<EntityCandidateRow>(
    `
      select e.id entity_id,e.vault_id,e.display_name,e.aliases,
             e.node_kind,e.mention_count
        from knowledge_entities e
        join vault_index_revisions i
          on i.space_id=e.space_id and i.vault_id=e.vault_id
         and i.graph_revision=e.graph_revision
       where e.space_id=$1
         ${vaultFilter("e.")}
         and e.match_keys && $2::text[]
         and (
           exists (
             select 1
               from knowledge_entity_facts f
               join knowledge_documents d on d.id=f.document_id
              where (f.subject_entity_id=e.id or f.object_entity_id=e.id)
                and d.vault_id=e.vault_id
                and ${entityDocumentPredicates(scope, "d", 4, 5)}
           )
           or exists (
             select 1
               from knowledge_entity_mentions m
               join knowledge_units u
                 on u.id=m.unit_id and u.corpus_revision=i.lexical_revision
               join knowledge_documents d on d.id=m.document_id
              where m.entity_id=e.id and d.vault_id=e.vault_id
                and u.document_id=d.id
                and ${entityUnitPredicates(scope, "u")}
                and ${entityDocumentPredicates(scope, "d", 4, 5)}
           )
         )
       order by cardinality(array(
                  select unnest(e.match_keys)
                  intersect select unnest($2::text[])
                )) desc,
                e.mention_count,e.id
       limit $3
    `,
    [
      scope.spaceId,
      [...input.matchKeys],
      input.limit,
      scope.rawAuthorizationJson,
      scope.documentScopeJson,
    ],
  );
  return result.rows;
}

/** A fact edge whose provenance document the caller may read. */
export interface EntityFactRow {
  subject_entity_id: string;
  object_entity_id: string;
  vault_id: string;
  relation: string;
}

/** A mention whose unit and document the caller may read. */
export interface EntityMentionRow {
  entity_id: string;
  unit_id: string;
  document_id: string;
  vault_id: string;
}

export interface EntityNeighborhood {
  facts: EntityFactRow[];
  mentions: EntityMentionRow[];
  entityIds: string[];
}

export interface UnitEntityRow {
  entity_id: string;
  unit_id: string;
  vault_id: string;
  mention_count: number;
}

/** Entities the given passages mention, within the scope of the request. */
export async function readEntitiesOfUnits(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  unitIds: readonly string[],
): Promise<UnitEntityRow[]> {
  if (unitIds.length === 0) return [];
  const { vaultFilter } = knowledgeRetrievalScopeSql(scope);
  const result = await db.pool.query<UnitEntityRow>(
    `
      select m.entity_id,m.unit_id,m.vault_id,e.mention_count
        from knowledge_entity_mentions m
        join knowledge_entities e
          on e.id=m.entity_id and e.graph_revision=m.graph_revision
        join vault_index_revisions i
          on i.space_id=m.space_id and i.vault_id=m.vault_id
         and i.graph_revision=m.graph_revision
        join knowledge_units u
          on u.id=m.unit_id and u.corpus_revision=i.lexical_revision
         and u.vault_id=m.vault_id
        join knowledge_documents d
          on d.id=m.document_id and d.id=u.document_id
         and d.vault_id=m.vault_id
       where m.space_id=$1
         ${vaultFilter("m.")}
         and m.unit_id=any($2::uuid[])
         and ${entityUnitPredicates(scope, "u")}
         and ${entityDocumentPredicates(scope, "d", 3, 4)}
       order by m.unit_id,m.entity_id
    `,
    [
      scope.spaceId,
      unitIds,
      scope.rawAuthorizationJson,
      scope.documentScopeJson,
    ],
  );
  return result.rows;
}

/**
 * The authorized neighborhood of seed entities: facts within `maxHops`
 * (at most `maxEntities` entities), and for each entity up to
 * `mentionsPerEntity` mentions, those in documents that state a fact about
 * it first.
 */
export async function loadKnowledgeEntityNeighborhood(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  input: {
    seedEntityIds: readonly string[];
    maxHops: number;
    maxEntities: number;
    maxFacts: number;
    mentionsPerEntity: number;
  },
): Promise<EntityNeighborhood> {
  const { vaultFilter } = knowledgeRetrievalScopeSql(scope);
  const entities = new Set(input.seedEntityIds);
  const facts = new Map<string, EntityFactRow>();
  let frontier = [...entities];
  for (
    let hop = 0;
    hop < input.maxHops && frontier.length > 0 && facts.size < input.maxFacts;
    hop += 1
  ) {
    const result = await db.pool.query<EntityFactRow & { id: string }>(
      `
        select f.id,f.subject_entity_id,f.object_entity_id,f.vault_id,
               f.relation
          from knowledge_entity_facts f
          join vault_index_revisions i
            on i.space_id=f.space_id and i.vault_id=f.vault_id
           and i.graph_revision=f.graph_revision
          join knowledge_documents d
            on d.id=f.document_id and d.vault_id=f.vault_id
         where f.space_id=$1
           ${vaultFilter("f.")}
           and (f.subject_entity_id=any($2::uuid[])
                or f.object_entity_id=any($2::uuid[]))
           and ${entityDocumentPredicates(scope, "d", 4, 5)}
         order by f.id
         limit $3
      `,
      [
        scope.spaceId,
        frontier,
        input.maxFacts,
        scope.rawAuthorizationJson,
        scope.documentScopeJson,
      ],
    );
    const next: string[] = [];
    for (const row of result.rows) {
      if (facts.has(row.id) || facts.size >= input.maxFacts) continue;
      const ends = [row.subject_entity_id, row.object_entity_id];
      const added = ends.filter((id) => !entities.has(id));
      if (entities.size + added.length > input.maxEntities) continue;
      for (const id of added) {
        entities.add(id);
        next.push(id);
      }
      facts.set(row.id, {
        subject_entity_id: row.subject_entity_id,
        object_entity_id: row.object_entity_id,
        vault_id: row.vault_id,
        relation: row.relation,
      });
    }
    frontier = next;
  }
  const entityIds = [...entities];
  const mentions =
    entityIds.length === 0
      ? []
      : (
          await db.pool.query<EntityMentionRow>(
            `
              select entity_id,unit_id,document_id,vault_id
                from (
                  select m.entity_id,m.unit_id,m.document_id,m.vault_id,
                         row_number() over (
                           partition by m.entity_id
                           order by m.fact_source desc,m.unit_id
                         ) position
                    from knowledge_entity_mentions m
                    join vault_index_revisions i
                      on i.space_id=m.space_id and i.vault_id=m.vault_id
                     and i.graph_revision=m.graph_revision
                    join knowledge_units u
                      on u.id=m.unit_id and u.corpus_revision=i.lexical_revision
                     and u.vault_id=m.vault_id
                    join knowledge_documents d
                      on d.id=m.document_id and d.id=u.document_id
                     and d.vault_id=m.vault_id
                   where m.space_id=$1
                     ${vaultFilter("m.")}
                     and m.entity_id=any($2::uuid[])
                     and ${entityUnitPredicates(scope, "u")}
                     and ${entityDocumentPredicates(scope, "d", 4, 5)}
                ) ranked
               where position <= $3
               order by entity_id,position
            `,
            [
              scope.spaceId,
              entityIds,
              input.mentionsPerEntity,
              scope.rawAuthorizationJson,
              scope.documentScopeJson,
            ],
          )
        ).rows;
  return { facts: [...facts.values()], mentions, entityIds };
}
