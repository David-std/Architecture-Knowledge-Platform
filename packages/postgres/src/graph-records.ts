import type { Postgres } from "./index.js";

/**
 * Every element of some bases and every relation between them: approved
 * documents, what a model named in them, and the code and systems of the
 * federated graph. Nothing is left out for being much; whoever shows it
 * decides what to show first.
 */
export interface GraphScope {
  spaces: readonly string[];
  vaultIds: readonly string[];
}

export type ElementSource = "KNOWLEDGE" | "ENTITY" | "FEDERATED";

export interface GraphElementRow {
  id: string;
  source: ElementSource;
  title: string;
  path: string | null;
  domain: string;
  kind: string;
  lifecycle: string;
  trust: string;
  freshness: string;
}

export interface GraphRelationRow {
  source: ElementSource;
  from_source: ElementSource;
  from: string;
  to: string;
  type: string;
  derivation: string | null;
}

/** The entity graph in use: another revision's rows are about to go. */
const ENTITIES = `knowledge_entities e
  join knowledge_entity_graph_builds b
    on b.vault_id=e.vault_id and b.graph_revision=e.graph_revision
 where e.space_id=any($1::uuid[]) and e.vault_id=any($2::uuid[])`;

/** Relations that hold now, or that held at $3. */
const HOLDS = `(
  ($3::timestamptz is null and a.lifecycle in ('ACTIVE','DISPUTED')
    and (a.valid_from is null or a.valid_from<=now())
    and (a.valid_to is null or a.valid_to>now()))
  or ($3::timestamptz is not null
    and (a.valid_from is null or a.valid_from<=$3::timestamptz)
    and (a.valid_to is null or a.valid_to>$3::timestamptz)))`;

const ELEMENTS = `
  select id::text,'KNOWLEDGE' source,coalesce(nullif(title,''),path) title,path,
         'EPISTEMIC' "domain",type kind,lifecycle,trust_tier trust,
         refresh_status freshness
    from knowledge_documents
   where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])
     and lifecycle<>'DELETED_TOMBSTONE'
  union all
  select e.id::text,'ENTITY',e.display_name,null,'EPISTEMIC',
         e.node_kind,'ACTIVE','DERIVED','CURRENT'
    from ${ENTITIES}
  union all
  select distinct on (n.id) n.id::text,'FEDERATED',
         coalesce(n.payload->>'title',n.payload->>'name',
                  n.payload->>'qualifiedName',n.canonical_key),
         n.authorization_path,n.graph_domain,n.kind,p.lifecycle,
         coalesce(n.payload->>'trustTier',n.payload->>'trust_tier','DERIVED'),
         p.freshness
    from federated_graph_projection_revisions p
    join federated_graph_projection_nodes pn on pn.projection_revision_id=p.id
    join federated_graph_nodes n on n.id=pn.node_id
   where p.space_id=any($1::uuid[]) and p.vault_id=any($2::uuid[])
     and n.vault_id=any($2::uuid[]) and p.lifecycle='ACTIVE'`;

const RELATIONS = `
  select 'KNOWLEDGE' source,'KNOWLEDGE' from_source,
         r.from_document_id::text "from",r.to_document_id::text "to",
         r.relation_type "type",null derivation
    from knowledge_relations r
    join knowledge_documents s on s.id=r.from_document_id
    join knowledge_documents t on t.id=r.to_document_id
   where r.space_id=any($1::uuid[]) and s.vault_id=any($2::uuid[])
     and t.vault_id=s.vault_id
  union all
  select distinct 'ENTITY','KNOWLEDGE',m.document_id::text,m.entity_id::text,
         'mentions','MODEL_INFERRED'
    from knowledge_entity_mentions m
    join knowledge_entity_graph_builds b
      on b.vault_id=m.vault_id and b.graph_revision=m.graph_revision
   where m.space_id=any($1::uuid[]) and m.vault_id=any($2::uuid[])
  union all
  select distinct 'ENTITY','ENTITY',f.subject_entity_id::text,
         f.object_entity_id::text,f.relation,'MODEL_INFERRED'
    from knowledge_entity_facts f
    join knowledge_entity_graph_builds b
      on b.vault_id=f.vault_id and b.graph_revision=f.graph_revision
   where f.space_id=any($1::uuid[]) and f.vault_id=any($2::uuid[])
  union all
  select distinct 'FEDERATED','FEDERATED',a.from_node_id::text,
         a.to_node_id::text,a.relation_type,a.derivation
    from federated_graph_projection_revisions p
    join federated_graph_projection_edges pe on pe.projection_revision_id=p.id
    join federated_graph_edges e on e.id=pe.edge_id
    join federated_graph_relationship_assertions a
      on a.id=e.assertion_id and a.space_id=e.space_id
   where p.space_id=any($1::uuid[]) and p.vault_id=any($2::uuid[])
     and p.lifecycle='ACTIVE' and ${HOLDS}`;

export async function readWholeGraph(
  db: Postgres,
  scope: GraphScope & { asOf: string | null },
): Promise<{ elements: GraphElementRow[]; relations: GraphRelationRow[] }> {
  const [elements, relations] = await Promise.all([
    db.pool.query<GraphElementRow>(`${ELEMENTS} order by 2,1`, [
      scope.spaces,
      scope.vaultIds,
    ]),
    db.pool.query<GraphRelationRow>(`${RELATIONS} order by 1,3,4,5`, [
      scope.spaces,
      scope.vaultIds,
      scope.asOf,
    ]),
  ]);
  return { elements: elements.rows, relations: relations.rows };
}

/** How much there is to see in each base, without bringing it. */
export async function countGraphs(
  db: Postgres,
  scope: GraphScope,
): Promise<
  Array<{
    vaultId: string;
    documents: number;
    elements: number;
    relations: number;
  }>
> {
  const result = await db.pool.query<{
    vaultId: string;
    documents: number;
    elements: number;
    relations: number;
  }>(
    `select v.id::text "vaultId",
       (select count(*)::int from knowledge_documents d
         where d.vault_id=v.id and d.lifecycle<>'DELETED_TOMBSTONE') documents,
       coalesce((select entity_count from knowledge_entity_graph_builds b
                  where b.vault_id=v.id),0)
       +(select count(distinct pn.node_id)::int
           from federated_graph_projection_revisions p
           join federated_graph_projection_nodes pn
             on pn.projection_revision_id=p.id
          where p.vault_id=v.id and p.lifecycle='ACTIVE') elements,
       (select count(*)::int from knowledge_relations r
          join knowledge_documents d on d.id=r.from_document_id
         where d.vault_id=v.id)
       +coalesce((select fact_count+mention_count
                    from knowledge_entity_graph_builds b
                   where b.vault_id=v.id),0)
       +(select count(distinct pe.edge_id)::int
           from federated_graph_projection_revisions p
           join federated_graph_projection_edges pe
             on pe.projection_revision_id=p.id
          where p.vault_id=v.id and p.lifecycle='ACTIVE') relations
      from vaults v
     where v.space_id=any($1::uuid[]) and v.id=any($2::uuid[])`,
    [scope.spaces, scope.vaultIds],
  );
  return result.rows;
}

export interface GraphElementDetail extends GraphElementRow {
  key: string;
  revision: string | null;
  updatedAt: Date | null;
  payload: Record<string, unknown>;
}

/** All of one element and of every relation it has, with where each is from. */
export async function readGraphElement(
  db: Postgres,
  input: GraphScope & {
    source: ElementSource;
    id: string;
    asOf: string | null;
  },
): Promise<{
  element: GraphElementDetail;
  relations: Array<Record<string, unknown>>;
} | null> {
  const scope = [input.spaces, input.vaultIds];
  const element = await db.pool.query<GraphElementDetail>(
    input.source === "KNOWLEDGE"
      ? `select id::text,'KNOWLEDGE' source,coalesce(nullif(title,''),path) title,
                path,'EPISTEMIC' "domain",type kind,lifecycle,trust_tier trust,
                refresh_status freshness,coalesce(external_id,path) key,
                current_revision revision,updated_at "updatedAt",
                '{}'::jsonb payload
           from knowledge_documents
          where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])
            and lifecycle<>'DELETED_TOMBSTONE' and id=$3`
      : input.source === "ENTITY"
        ? `select e.id::text,'ENTITY' source,e.display_name title,null path,
                  'EPISTEMIC' "domain",e.node_kind kind,'ACTIVE' lifecycle,
                  'DERIVED' trust,'CURRENT' freshness,e.entity_key key,
                  e.graph_revision revision,b.built_at "updatedAt",
                  jsonb_strip_nulls(jsonb_build_object(
                    'aliases',e.aliases,'definition',e.definition_quote)) payload
             from ${ENTITIES} and e.id=$3`
        : `select n.id::text,'FEDERATED' source,
                  coalesce(n.payload->>'title',n.payload->>'name',
                           n.payload->>'qualifiedName',n.canonical_key) title,
                  n.authorization_path path,n.graph_domain "domain",n.kind,
                  p.lifecycle,
                  coalesce(n.payload->>'trustTier',n.payload->>'trust_tier',
                           'DERIVED') trust,
                  p.freshness,n.canonical_key key,n.revision,
                  p.updated_at "updatedAt",n.payload
             from federated_graph_nodes n
             join federated_graph_projection_nodes pn on pn.node_id=n.id
             join federated_graph_projection_revisions p
               on p.id=pn.projection_revision_id
            where p.space_id=any($1::uuid[]) and p.vault_id=any($2::uuid[])
              and p.lifecycle='ACTIVE' and n.vault_id=any($2::uuid[])
              and n.id=$3
            order by p.updated_at desc limit 1`,
    [...scope, input.id],
  );
  const found = element.rows[0];
  if (!found) return null;
  const relations =
    input.source === "FEDERATED"
      ? await db.pool.query(
          `select distinct e.id::text,'FEDERATED' source,
                  a.from_node_id::text "from",a.to_node_id::text "to",
                  a.relation_type "type",a.derivation,a.confidence,
                  a.source_ids "sourceIds",a.evidence_ids "evidenceIds",
                  a.locator_refs "locatorRefs",
                  a.provenance_revision "provenanceRevision",
                  a.support_set_id "supportSetId",a.valid_from "validFrom",
                  a.valid_to "validTo",a.recorded_at "recordedAt",a.lifecycle
             from federated_graph_relationship_assertions a
             join federated_graph_edges e
               on e.assertion_id=a.id and e.space_id=a.space_id
             join federated_graph_projection_edges pe on pe.edge_id=e.id
             join federated_graph_projection_revisions p
               on p.id=pe.projection_revision_id
            where p.space_id=any($1::uuid[]) and p.vault_id=any($2::uuid[])
              and p.lifecycle='ACTIVE' and ${HOLDS}
              and (a.from_node_id=$4 or a.to_node_id=$4)
            order by a.relation_type,e.id::text`,
          [...scope, input.asOf, input.id],
        )
      : await db.pool.query(
          `select r.id::text,'KNOWLEDGE' source,
                  r.from_document_id::text "from",r.to_document_id::text "to",
                  r.relation_type "type",null derivation,
                  jsonb_build_object('provenance',r.provenance,
                                     'weight',r.weight) provenance
             from knowledge_relations r
             join knowledge_documents s on s.id=r.from_document_id
             join knowledge_documents t on t.id=r.to_document_id
            where r.space_id=any($1::uuid[]) and s.vault_id=any($2::uuid[])
              and t.vault_id=s.vault_id
              and (r.from_document_id=$3 or r.to_document_id=$3)
           union all
           select f.id::text,'ENTITY',f.subject_entity_id::text,
                  f.object_entity_id::text,f.relation,'MODEL_INFERRED',
                  jsonb_build_object('statement',f.statement,
                                     'documentId',f.document_id)
             from knowledge_entity_facts f
             join knowledge_entity_graph_builds b
               on b.vault_id=f.vault_id and b.graph_revision=f.graph_revision
            where f.space_id=any($1::uuid[]) and f.vault_id=any($2::uuid[])
              and (f.subject_entity_id=$3 or f.object_entity_id=$3)
           union all
           select m.document_id::text||':'||m.entity_id::text,'ENTITY',
                  m.document_id::text,m.entity_id::text,'mentions',
                  'MODEL_INFERRED',jsonb_build_object('passages',count(*))
             from knowledge_entity_mentions m
             join knowledge_entity_graph_builds b
               on b.vault_id=m.vault_id and b.graph_revision=m.graph_revision
            where m.space_id=any($1::uuid[]) and m.vault_id=any($2::uuid[])
              and (m.document_id=$3 or m.entity_id=$3)
            group by m.document_id,m.entity_id
            order by 5,1`,
          [...scope, input.id],
        );
  return { element: found, relations: relations.rows };
}
