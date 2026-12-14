import type { Postgres } from "./index.js";

/** A live document of a vault as a knowledge export carries it. */
export interface KnowledgeExportDocumentRow {
  id: string;
  external_id: string | null;
  aliases: string[];
  path: string;
  title: string;
  type: string;
  lifecycle: string;
  trust_tier: string;
  current_revision: string;
  body_cache: string;
  content_hash: string | null;
  frontmatter: Record<string, unknown>;
}

/** A document's evidence link with its source hash. */
export interface KnowledgeExportEvidenceRow {
  document_id: string;
  relation_type: string;
  evidence_id: string;
  source_id: string;
  source_hash: string;
  locator: unknown;
  content_hash: string;
  excerpt: string | null;
  review_status: string;
}

/** A relation between two exported documents. */
export interface KnowledgeExportRelationRow {
  from_document_id: string;
  to_document_id: string;
  relation_type: string;
  weight: number;
  provenance: string;
  metadata: Record<string, unknown>;
}

/**
 * The live documents of a vault under a path prefix, optionally only those
 * whose id or external id is among `requestedIds`.
 */
export async function readKnowledgeExportDocuments(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: string;
    pathPrefix: string | null;
    requestedIds: readonly string[];
  },
): Promise<KnowledgeExportDocumentRow[]> {
  const documents = await db.pool.query<KnowledgeExportDocumentRow>(
    `
        select id,external_id,aliases,path,title,type,lifecycle,trust_tier,
               current_revision,body_cache,content_hash,frontmatter
          from knowledge_documents
         where space_id=$1 and vault_id=$2
           and lifecycle not in ('DELETED_TOMBSTONE','INVALID')
           and ($3::text is null or path=$3 or path like $3 || '/%')
           and (cardinality($4::text[])=0 or id::text=any($4::text[]) or external_id=any($4::text[]))
         order by path,id
        `,
    [input.spaceId, input.vaultId, input.pathPrefix, input.requestedIds],
  );
  return documents.rows;
}

/** The evidence of the given documents within one vault. */
export async function readKnowledgeExportEvidence(
  db: Postgres,
  input: { documentIds: readonly string[]; spaceId: string; vaultId: string },
): Promise<KnowledgeExportEvidenceRow[]> {
  const result = await db.pool.query<KnowledgeExportEvidenceRow>(
    `
            select de.document_id,de.relation_type,e.id evidence_id,e.source_id,
                   s.sha256 source_hash,e.locator,e.content_hash,e.excerpt,e.review_status
              from document_evidence de
              join evidence e on e.id=de.evidence_id and e.space_id=$2 and e.vault_id=$3
              join sources s on s.id=e.source_id and s.space_id=$2 and s.vault_id=$3
             where de.document_id=any($1::uuid[])
             order by de.document_id,e.id
            `,
    [input.documentIds, input.spaceId, input.vaultId],
  );
  return result.rows;
}

/** The relations among the given documents. */
export async function readKnowledgeExportRelations(
  db: Postgres,
  input: { spaceId: string; documentIds: readonly string[] },
): Promise<KnowledgeExportRelationRow[]> {
  const result = await db.pool.query<KnowledgeExportRelationRow>(
    `
            select from_document_id,to_document_id,relation_type,weight,provenance,metadata
              from knowledge_relations
             where space_id=$1
               and from_document_id=any($2::uuid[])
               and to_document_id=any($2::uuid[])
             order by from_document_id,to_document_id,relation_type,provenance
            `,
    [input.spaceId, input.documentIds],
  );
  return result.rows;
}

/** The current corpus revision of a vault in a space. */
export async function readVaultCurrentRevision(
  db: Postgres,
  input: { vaultId: string; spaceId: string },
): Promise<string | null | undefined> {
  const vault = await db.pool.query<{ current_revision: string | null }>(
    "select current_revision from vaults where id=$1 and space_id=$2",
    [input.vaultId, input.spaceId],
  );
  return vault.rows[0]?.current_revision;
}
