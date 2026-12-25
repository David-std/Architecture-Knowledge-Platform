/**
 * Projects the entity graph of one vault: entity nodes and fact edges from
 * approved `entity_relations` frontmatter, and mentions linking each entity
 * to the knowledge units of the graph revision whose text contains its name.
 * The projection is rebuilt whole from Git-derived rows at every index
 * rebuild, like typed relations and communities, so removing a relation in
 * review removes its facts. Rows are DERIVED_INDEX: never evidence.
 */
import type { Postgres } from "@akp/postgres";
import {
  EntityMentionMatcher,
  passageContainsQuote,
  projectEntityGraph,
  type EntityGraphSourceDocument,
} from "@akp/retrieval";

/**
 * Mentions stored per entity beyond the units of documents that state a fact
 * about it. `mention_count` still counts every mention, so specificity is
 * exact while a name found in most passages cannot grow the index unbounded.
 */
export const MAX_STORED_MENTIONS_PER_ENTITY = 1000;
const UNIT_BATCH = 2000;
const INSERT_BATCH = 5000;

export interface RebuildEntityGraphOptions {
  spaceId: string;
  vaultId: string;
  /** The vault's graph revision; mentions use its knowledge units. */
  graphRevision: string;
}

export interface RebuildEntityGraphResult {
  graphRevision: string;
  entities: number;
  facts: number;
  mentions: number;
  /** Entities whose definition quote was located in a source passage. */
  definitions: number;
}

interface RelationDocumentRow {
  id: string;
  current_revision: string;
  title: string;
  external_id: string | null;
  aliases: string[] | null;
  relations: unknown;
  concepts: unknown;
  definitions: unknown;
}

const asStrings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : typeof value === "string"
      ? [value]
      : [];

export async function rebuildEntityGraph(
  db: Postgres,
  options: RebuildEntityGraphOptions,
): Promise<RebuildEntityGraphResult> {
  const graphRevision = options.graphRevision.trim();
  if (!graphRevision) throw new Error("ENTITY_GRAPH_REVISION_REQUIRED");
  const documents = await db.pool.query<RelationDocumentRow>(
    `
    select d.id,d.current_revision,d.title,d.external_id,d.aliases,
           d.frontmatter->'entity_relations' relations,
           d.frontmatter->'entity_concepts' concepts,
           d.frontmatter->'entity_definitions' definitions
      from knowledge_documents d
     where d.space_id=$1 and d.vault_id=$2
       and d.path like 'managed/%'
       and d.lifecycle not in ('DELETED_TOMBSTONE','INVALID')
       and d.frontmatter ? 'entity_relations'
     order by d.id
    `,
    [options.spaceId, options.vaultId],
  );
  const graph = projectEntityGraph(
    documents.rows.map((row): EntityGraphSourceDocument => ({
      id: row.id,
      revision: row.current_revision,
      title: row.title,
      externalId: row.external_id,
      aliases: row.aliases ?? [],
      relations: asStrings(row.relations),
      concepts: asStrings(row.concepts),
      definitions: asStrings(row.definitions),
    })),
  );
  const factDocuments = new Map<string, Set<string>>();
  for (const fact of graph.facts)
    for (const key of [fact.subjectKey, fact.objectKey]) {
      const set = factDocuments.get(key) ?? new Set<string>();
      set.add(fact.documentId);
      factDocuments.set(key, set);
    }

  // Definition quotes still to locate, by the document that states them.
  const pendingDefinitions = new Map<
    string,
    Array<{ key: string; index: number; quote: string }>
  >();
  for (const entity of graph.entities)
    entity.definitions.forEach((definition, index) => {
      const list = pendingDefinitions.get(definition.documentId) ?? [];
      list.push({ key: entity.key, index, quote: definition.quote });
      pendingDefinitions.set(definition.documentId, list);
    });
  const located = new Map<
    string,
    { index: number; unitId: string; documentId: string; quote: string }
  >();

  // Mentions: stream the graph revision's leaf units in id order.
  const matcher = new EntityMentionMatcher(graph.entities);
  const mentionCounts = new Map<string, number>();
  const stored = new Map<string, number>();
  const mentions: Array<{
    key: string;
    unitId: string;
    documentId: string;
    factSource: boolean;
  }> = [];
  let after = "00000000-0000-0000-0000-000000000000";
  // Without entities there is nothing to match; skip reading the units.
  while (graph.entities.length > 0) {
    const units = await db.pool.query<{
      id: string;
      document_id: string;
      body: string;
    }>(
      `
      select u.id,u.document_id,u.body
        from knowledge_units u
       where u.space_id=$1 and u.vault_id=$2 and u.corpus_revision=$3
         and not u.container_only and u.id>$4::uuid
       order by u.id
       limit $5
      `,
      [options.spaceId, options.vaultId, graphRevision, after, UNIT_BATCH],
    );
    for (const unit of units.rows) {
      for (const pending of pendingDefinitions.get(unit.document_id) ?? []) {
        const current = located.get(pending.key);
        if (current && current.index <= pending.index) continue;
        if (passageContainsQuote(unit.body, pending.quote))
          located.set(pending.key, {
            index: pending.index,
            unitId: unit.id,
            documentId: unit.document_id,
            quote: pending.quote,
          });
      }
      for (const key of matcher.match(unit.body)) {
        mentionCounts.set(key, (mentionCounts.get(key) ?? 0) + 1);
        const factSource =
          factDocuments.get(key)?.has(unit.document_id) ?? false;
        const count = stored.get(key) ?? 0;
        if (!factSource && count >= MAX_STORED_MENTIONS_PER_ENTITY) continue;
        stored.set(key, count + 1);
        mentions.push({
          key,
          unitId: unit.id,
          documentId: unit.document_id,
          factSource,
        });
      }
    }
    if (units.rows.length < UNIT_BATCH) break;
    after = units.rows[units.rows.length - 1]!.id;
  }

  const client = await db.pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
      `entity-graph:${options.vaultId}`,
    ]);
    await client.query("delete from knowledge_entities where vault_id=$1", [
      options.vaultId,
    ]);
    const entityIds = new Map<string, string>();
    for (let start = 0; start < graph.entities.length; start += INSERT_BATCH) {
      const batch = graph.entities.slice(start, start + INSERT_BATCH);
      const inserted = await client.query<{ id: string; entity_key: string }>(
        `
        insert into knowledge_entities(
          space_id,vault_id,graph_revision,entity_key,display_name,aliases,
          match_keys,node_kind,definition_quote,definition_unit_id,
          definition_document_id,fact_count,mention_count
        )
        select $1,$2,$3,e.entity_key,e.display_name,
               array(select jsonb_array_elements_text(e.aliases)),
               array(select jsonb_array_elements_text(e.match_keys)),
               e.node_kind,e.definition_quote,e.definition_unit_id,
               e.definition_document_id,e.fact_count,e.mention_count
          from jsonb_to_recordset($4::jsonb) as e(
            entity_key text,display_name text,aliases jsonb,match_keys jsonb,
            node_kind text,definition_quote text,definition_unit_id uuid,
            definition_document_id uuid,fact_count int,mention_count int
          )
        returning id,entity_key
        `,
        [
          options.spaceId,
          options.vaultId,
          graphRevision,
          JSON.stringify(
            batch.map((entity) => ({
              entity_key: entity.key,
              display_name: entity.displayName,
              aliases: entity.aliases,
              match_keys: entity.matchKeys,
              node_kind: entity.kind,
              definition_quote: located.get(entity.key)?.quote ?? null,
              definition_unit_id: located.get(entity.key)?.unitId ?? null,
              definition_document_id:
                located.get(entity.key)?.documentId ?? null,
              fact_count: entity.factCount,
              mention_count: mentionCounts.get(entity.key) ?? 0,
            })),
          ),
        ],
      );
      for (const row of inserted.rows) entityIds.set(row.entity_key, row.id);
    }
    for (let start = 0; start < graph.facts.length; start += INSERT_BATCH) {
      const batch = graph.facts.slice(start, start + INSERT_BATCH);
      await client.query(
        `
        insert into knowledge_entity_facts(
          space_id,vault_id,graph_revision,subject_entity_id,relation,
          object_entity_id,document_id,document_revision,statement
        )
        select $1,$2,$3,f.subject_entity_id,f.relation,f.object_entity_id,
               f.document_id,f.document_revision,f.statement
          from jsonb_to_recordset($4::jsonb) as f(
            subject_entity_id uuid,relation text,object_entity_id uuid,
            document_id uuid,document_revision text,statement text
          )
        `,
        [
          options.spaceId,
          options.vaultId,
          graphRevision,
          JSON.stringify(
            batch.map((fact) => ({
              subject_entity_id: entityIds.get(fact.subjectKey),
              relation: fact.relation,
              object_entity_id: entityIds.get(fact.objectKey),
              document_id: fact.documentId,
              document_revision: fact.documentRevision,
              statement: fact.statement,
            })),
          ),
        ],
      );
    }
    for (let start = 0; start < mentions.length; start += INSERT_BATCH) {
      const batch = mentions.slice(start, start + INSERT_BATCH);
      await client.query(
        `
        insert into knowledge_entity_mentions(
          entity_id,unit_id,document_id,space_id,vault_id,graph_revision,
          fact_source
        )
        select m.entity_id,m.unit_id,m.document_id,$1,$2,$3,m.fact_source
          from jsonb_to_recordset($4::jsonb) as m(
            entity_id uuid,unit_id uuid,document_id uuid,fact_source boolean
          )
        on conflict do nothing
        `,
        [
          options.spaceId,
          options.vaultId,
          graphRevision,
          JSON.stringify(
            batch.map((mention) => ({
              entity_id: entityIds.get(mention.key),
              unit_id: mention.unitId,
              document_id: mention.documentId,
              fact_source: mention.factSource,
            })),
          ),
        ],
      );
    }
    await client.query(
      `
      insert into knowledge_entity_graph_builds(
        vault_id,space_id,graph_revision,entity_count,fact_count,mention_count
      ) values($1,$2,$3,$4,$5,$6)
      on conflict (vault_id) do update set
        space_id=excluded.space_id,
        graph_revision=excluded.graph_revision,
        entity_count=excluded.entity_count,
        fact_count=excluded.fact_count,
        mention_count=excluded.mention_count,
        built_at=now()
      `,
      [
        options.vaultId,
        options.spaceId,
        graphRevision,
        graph.entities.length,
        graph.facts.length,
        mentions.length,
      ],
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  return {
    graphRevision,
    entities: graph.entities.length,
    facts: graph.facts.length,
    mentions: mentions.length,
    definitions: located.size,
  };
}
