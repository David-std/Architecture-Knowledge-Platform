import type { Postgres } from "./index.js";
import {
  knowledgeRetrievalScopeSql,
  type KnowledgeRetrievalScope,
} from "./knowledge-retrieval-scope.js";

/**
 * The projection revisions of one vault's retrieval index: corpus, lexical,
 * vector, graph and context-pack revisions, status, warnings and the
 * retrieval configuration version.
 */
export type VaultIndexRevisionRow = Record<string, unknown> & {
  vault_id: string;
  corpus_revision: string;
};

/** A retrieved document with its cited sources and evidence locators. */
export interface RetrievedDocumentRow {
  id: string;
  space_id: string;
  vault_id: string;
  external_id: string | null;
  current_revision: string;
  path: string;
  title: string;
  aliases: string[] | null;
  type: string;
  layer: string;
  trust_tier: string;
  lifecycle: string;
  body_cache: string | null;
  refresh_status: string;
  citations: Array<{
    id: string;
    spaceId: string;
    vaultId: string;
    path: string;
    revision: string;
  }>;
  evidence_locators: Array<Record<string, unknown>>;
}

/** A retrieved unit with its parent unit's type and body. */
export interface RetrievedUnitRow {
  id: string;
  document_id: string;
  unit_type: string;
  heading_path: string[] | null;
  structural_order: number;
  body: string;
  parent_unit_id: string | null;
  locator: unknown;
  parent_unit_type: string | null;
  parent_body: string | null;
  before_id: string | null;
  before_body: string | null;
  after_id: string | null;
  after_body: string | null;
}

/** A query transformation persisted before its variants are searched. */
export interface RetrievalQueryTraceRecord {
  spaceId: string;
  actorId: string | null;
  traceId: string | null;
  originalQuery: string;
  originalQueryHash: string;
  intent: string;
  transformerId: string;
  transformKind: string;
  /** jsonb array of the variants. */
  variantsJson: string;
  variantCount: number;
  assistedChannels: readonly string[];
  vaultIds: readonly string[];
  /** jsonb of the vaults and graph scopes searched. */
  scopeJson: string;
  /** jsonb of the truth snapshot the query read. */
  truthSnapshotJson: string;
}

/** Persists a query transformation; returns its id, if a row was written. */
export async function recordRetrievalQueryTrace(
  db: Postgres,
  record: RetrievalQueryTraceRecord,
): Promise<string | undefined> {
  const persisted = await db.pool.query<{ id: string }>(
    `
      insert into retrieval_query_traces(
        space_id,actor_id,trace_id,original_query,original_query_hash,
        intent,transformer_id,transform_kind,variants,variant_count,
        assisted_channels,vault_ids,scope,truth_snapshot
      ) values(
        $1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::text[],$12::uuid[],
        $13::jsonb,$14::jsonb
      )
      returning id
      `,
    [
      record.spaceId,
      record.actorId,
      record.traceId,
      record.originalQuery,
      record.originalQueryHash,
      record.intent,
      record.transformerId,
      record.transformKind,
      record.variantsJson,
      record.variantCount,
      record.assistedChannels,
      record.vaultIds,
      record.scopeJson,
      record.truthSnapshotJson,
    ],
  );
  return persisted.rows[0]?.id;
}

/** The index revisions of the vaults, in vault order. */
export async function readVaultIndexRevisions(
  db: Postgres,
  input: { spaceId: string; vaultIds: readonly string[] },
): Promise<VaultIndexRevisionRow[]> {
  const result = await db.pool.query<VaultIndexRevisionRow>(
    `select vault_id,corpus_revision,lexical_revision,vector_revision,
            graph_revision,context_pack_revision,status,warnings,
            retrieval_configuration_version
       from vault_index_revisions
      where space_id=$1 and vault_id=any($2::uuid[])
      order by vault_id`,
    [input.spaceId, input.vaultIds],
  );
  return result.rows;
}

/**
 * The scope's documents among `documentIds` that meet its trust floor, with
 * their live supporting sources and evidence locators.
 */
export async function readRetrievedDocuments(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  documentIds: readonly string[],
): Promise<RetrievedDocumentRow[]> {
  const { vaultFilter, trustClause } = knowledgeRetrievalScopeSql(scope);
  const result = await db.pool.query<RetrievedDocumentRow>(
    `
    select d.id, d.space_id, d.vault_id, d.external_id, d.current_revision, d.path, d.title, d.aliases, d.type, d.layer,
           d.trust_tier, d.lifecycle, d.body_cache,
           d.refresh_status,
           coalesce(
             jsonb_agg(distinct jsonb_build_object(
               'id',cited.id,'spaceId',cited.space_id,'vaultId',cited.vault_id,
               'path',cited.path,'revision',cited.current_revision
             ))
               filter (where cited.id is not null),
             '[]'::jsonb
           ) citations,
           coalesce(jsonb_agg(distinct e.locator) filter (where e.id is not null),'[]'::jsonb)
             evidence_locators
      from knowledge_documents d
      left join knowledge_relations r
        on r.from_document_id = d.id
       and r.space_id = d.space_id
       and r.relation_type in ('supports', 'derives_from', 'related_to')
      left join knowledge_documents cited
        on cited.id = r.to_document_id
       and (cited.layer in ('source', 'resource', 'evidence') or cited.type like '%evidence%')
       and cited.space_id = d.space_id
       and cited.vault_id is not distinct from d.vault_id
       and cited.lifecycle in ('ACTIVE','DISPUTED')
       and cited.refresh_status not in ('STALE_BLOCKED','INVALID')
      left join document_evidence de on de.document_id=d.id
      left join evidence e on e.id=de.evidence_id
       and e.space_id = d.space_id
       and e.vault_id is not distinct from d.vault_id
     where d.id = any($1::uuid[])
       and d.space_id = $2
       ${vaultFilter("d.")}
       and ${trustClause("d.")}
     group by d.id
    `,
    [documentIds, scope.spaceId],
  );
  return result.rows;
}

/**
 * The scope's units among `unitIds`, each with its parent unit and those that
 * go before and after it in the same edition of its document.
 */
export async function readRetrievedUnits(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  unitIds: readonly string[],
): Promise<RetrievedUnitRow[]> {
  const result = await db.pool.query<RetrievedUnitRow>(
    `
          select u.id, u.document_id, u.unit_type, u.heading_path,
                 u.structural_order, u.body, u.parent_unit_id, u.locator,
                 p.unit_type parent_unit_type, p.body parent_body,
                 before.id before_id, before.body before_body,
                 after.id after_id, after.body after_body
            from knowledge_units u
            left join knowledge_units p
              on p.id=u.parent_unit_id
             and p.document_id=u.document_id
             and p.space_id=u.space_id
             and p.vault_id=u.vault_id
            left join lateral (
              select b.id,b.body
                from knowledge_units b
               where b.document_id=u.document_id
                 and b.space_id=u.space_id
                 and b.vault_id=u.vault_id
                 and b.document_revision=u.document_revision
                 and b.corpus_revision=u.corpus_revision
                 and b.lifecycle=u.lifecycle
                 and b.permissions=u.permissions
                 and not b.container_only
                 and b.structural_order<u.structural_order
               order by b.structural_order desc,b.id desc
               limit 1
            ) before on not u.container_only
            left join lateral (
              select b.id,b.body
                from knowledge_units b
               where b.document_id=u.document_id
                 and b.space_id=u.space_id
                 and b.vault_id=u.vault_id
                 and b.document_revision=u.document_revision
                 and b.corpus_revision=u.corpus_revision
                 and b.lifecycle=u.lifecycle
                 and b.permissions=u.permissions
                 and not b.container_only
                 and b.structural_order>u.structural_order
               order by b.structural_order asc,b.id asc
               limit 1
            ) after on not u.container_only
           where u.id=any($1::uuid[])
             and u.space_id=$2
             and u.vault_id=any($3::uuid[])
          `,
    [unitIds, scope.spaceId, scope.vaultIds],
  );
  return result.rows;
}
