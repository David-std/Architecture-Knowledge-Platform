import type { Postgres } from "./index.js";
import {
  knowledgeRetrievalScopeSql,
  type KnowledgeRetrievalScope,
} from "./knowledge-retrieval-scope.js";
import {
  entityDocumentPredicates,
  entityUnitPredicates,
} from "./knowledge-retrieval-entity-graph.js";

/**
 * Read model for navigating the entity graph: one node with its kind, its
 * located definition quote, its neighbours by relation and the passages that
 * mention it. Every part is read through the caller's retrieval scope: a
 * node is visible only through an authorized fact or mention, and each
 * neighbour, definition and passage only through an authorized document and
 * current unit. The graph is a DERIVED_INDEX; a definition quote is citable
 * only through the passage it was located in.
 */

export interface EntityNodeRow {
  entity_id: string;
  vault_id: string;
  display_name: string;
  aliases: string[];
  node_kind: "ENTITY" | "CONCEPT";
  mention_count: number;
  fact_count: number;
  graph_revision: string;
}

export interface EntityDefinitionRow {
  quote: string;
  unit_id: string;
  document_id: string;
  path: string;
  title: string;
  heading_path: string[] | null;
  locator: unknown;
}

export interface EntityNeighbourRow {
  entity_id: string;
  display_name: string;
  node_kind: "ENTITY" | "CONCEPT";
  relation: string;
  direction: "OUTGOING" | "INCOMING";
  document_id: string;
  path: string;
}

export interface EntityPassageRow {
  unit_id: string;
  document_id: string;
  path: string;
  title: string;
  heading_path: string[] | null;
  locator: unknown;
  excerpt: string;
  fact_source: boolean;
}

export interface EntityNodeDetail {
  node: EntityNodeRow;
  definition: EntityDefinitionRow | null;
  neighbours: EntityNeighbourRow[];
  passages: EntityPassageRow[];
}

/** The node, or null when it is unknown, stale or not visible to the caller. */
export async function readEntityGraphNode(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  input: { entityId: string; neighbourLimit: number; passageLimit: number },
): Promise<EntityNodeDetail | null> {
  const { vaultFilter } = knowledgeRetrievalScopeSql(scope);
  const parameters = [
    scope.spaceId,
    input.entityId,
    scope.rawAuthorizationJson,
    scope.documentScopeJson,
  ];
  const node = await db.pool.query<EntityNodeRow>(
    `
      select e.id entity_id,e.vault_id,e.display_name,e.aliases,e.node_kind,
             e.mention_count,e.fact_count,e.graph_revision
        from knowledge_entities e
        join vault_index_revisions i
          on i.space_id=e.space_id and i.vault_id=e.vault_id
         and i.graph_revision=e.graph_revision
       where e.space_id=$1 and e.id=$2::uuid
         ${vaultFilter("e.")}
         and (
           exists (
             select 1
               from knowledge_entity_facts f
               join knowledge_documents d on d.id=f.document_id
              where (f.subject_entity_id=e.id or f.object_entity_id=e.id)
                and d.vault_id=e.vault_id
                and ${entityDocumentPredicates(scope, "d", 3, 4)}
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
                and ${entityDocumentPredicates(scope, "d", 3, 4)}
           )
         )
    `,
    parameters,
  );
  const row = node.rows[0];
  if (!row) return null;

  const definition = await db.pool.query<EntityDefinitionRow>(
    `
      select e.definition_quote quote,u.id unit_id,d.id document_id,d.path,
             d.title,u.heading_path,u.locator
        from knowledge_entities e
        join vault_index_revisions i
          on i.space_id=e.space_id and i.vault_id=e.vault_id
        join knowledge_units u
          on u.id=e.definition_unit_id and u.corpus_revision=i.lexical_revision
        join knowledge_documents d
          on d.id=e.definition_document_id and d.id=u.document_id
         and d.vault_id=e.vault_id
       where e.space_id=$1 and e.id=$2::uuid
         and e.definition_quote is not null
         and ${entityUnitPredicates(scope, "u")}
         and ${entityDocumentPredicates(scope, "d", 3, 4)}
    `,
    parameters,
  );

  const neighbours = await db.pool.query<EntityNeighbourRow>(
    `
      select other.id entity_id,other.display_name,other.node_kind,f.relation,
             case when f.subject_entity_id=$2::uuid
                  then 'OUTGOING' else 'INCOMING' end direction,
             d.id document_id,d.path
        from knowledge_entity_facts f
        join knowledge_entities other
          on other.id=case when f.subject_entity_id=$2::uuid
                           then f.object_entity_id else f.subject_entity_id end
        join knowledge_documents d
          on d.id=f.document_id and d.vault_id=f.vault_id
       where f.space_id=$1
         and (f.subject_entity_id=$2::uuid or f.object_entity_id=$2::uuid)
         and ${entityDocumentPredicates(scope, "d", 4, 5)}
       order by f.relation,other.display_name,d.path,f.id
       limit $3
    `,
    [
      scope.spaceId,
      input.entityId,
      input.neighbourLimit,
      scope.rawAuthorizationJson,
      scope.documentScopeJson,
    ],
  );

  const passages = await db.pool.query<EntityPassageRow>(
    `
      select u.id unit_id,d.id document_id,d.path,d.title,u.heading_path,
             u.locator,left(u.body,400) excerpt,m.fact_source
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
       where m.space_id=$1 and m.entity_id=$2::uuid
         and ${entityUnitPredicates(scope, "u")}
         and ${entityDocumentPredicates(scope, "d", 4, 5)}
       order by m.fact_source desc,d.path,u.structural_order,u.id
       limit $3
    `,
    [
      scope.spaceId,
      input.entityId,
      input.passageLimit,
      scope.rawAuthorizationJson,
      scope.documentScopeJson,
    ],
  );

  return {
    node: row,
    definition: definition.rows[0] ?? null,
    neighbours: neighbours.rows,
    passages: passages.rows,
  };
}
