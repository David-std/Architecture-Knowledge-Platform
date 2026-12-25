import type { Postgres } from "./index.js";
import type { PostgresQueryable } from "./transactions.js";

/** The project side of a code-knowledge link. */
export interface CodeLinkProjectRow {
  id: string;
  space_id: string;
  vault_id: string | null;
  slug: string;
  metadata: Record<string, unknown>;
}

/** The knowledge document side of a code-knowledge link. */
export interface CodeLinkDocumentRow {
  id: string;
  space_id: string;
  vault_id: string | null;
  path: string;
  external_id: string | null;
  title: string;
  lifecycle: string;
  current_revision: string;
}

/** The review that approved the linked document revision. */
export interface CodeLinkReviewRow {
  id: string;
  space_id: string;
  vault_id: string | null;
  status: string;
  merged_commit: string | null;
  impact_manifest: Record<string, unknown>;
}

/** A project, by id. */
export async function readCodeLinkProject(
  db: Postgres,
  projectId: string,
): Promise<CodeLinkProjectRow | undefined> {
  const projectResult = await db.pool.query<CodeLinkProjectRow>(
    `select id,space_id,vault_id,slug,metadata
           from projects
          where id=$1
          limit 1`,
    [projectId],
  );
  return projectResult.rows[0];
}

/** A vault document, by id. */
export async function readCodeLinkDocument(
  db: Postgres,
  input: { documentId: string; spaceId: string; vaultId: string },
): Promise<CodeLinkDocumentRow | undefined> {
  const result = await db.pool.query<CodeLinkDocumentRow>(
    `select id,space_id,vault_id,path,external_id,title,lifecycle,current_revision
             from knowledge_documents
            where id=$1 and space_id=$2 and vault_id=$3
            limit 1`,
    [input.documentId, input.spaceId, input.vaultId],
  );
  return result.rows[0];
}

/** A vault review, by id. */
export async function readCodeLinkReview(
  db: Postgres,
  input: { reviewId: string; spaceId: string; vaultId: string },
): Promise<CodeLinkReviewRow | undefined> {
  const result = await db.pool.query<CodeLinkReviewRow>(
    `select id,space_id,vault_id,status,merged_commit,impact_manifest
             from reviews
            where id=$1 and space_id=$2 and vault_id=$3
            limit 1`,
    [input.reviewId, input.spaceId, input.vaultId],
  );
  return result.rows[0];
}

/**
 * Inserts an approved code-knowledge link; undefined when the vault already
 * holds a link with the same mapping hash.
 */
export async function insertCodeKnowledgeLink(
  client: PostgresQueryable,
  input: {
    spaceId: string;
    vaultId: string;
    projectId: string;
    documentId: string;
    reviewId: string;
    relationType: string;
    knowledgeRevision: string;
    codeRepository: string;
    codeCommitSha: string;
    codeNodeIdentityJson: string;
    codeSelectorJson: string;
    mappingHash: string;
    approvedByUserId: string;
    approvedByPrincipalId: string | null | undefined;
  },
): Promise<Record<string, unknown> | undefined> {
  const created = await client.query<Record<string, unknown>>(
    `insert into code_knowledge_links(
             space_id,vault_id,project_id,document_id,review_id,relation_type,
             knowledge_revision,code_repository,code_commit_sha,
             code_node_identity,code_selector,mapping_hash,
             approved_by_user_id,approved_by_principal_id
           ) values(
             $1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14
           )
           on conflict(vault_id,mapping_hash) do nothing
           returning *`,
    [
      input.spaceId,
      input.vaultId,
      input.projectId,
      input.documentId,
      input.reviewId,
      input.relationType,
      input.knowledgeRevision,
      input.codeRepository,
      input.codeCommitSha,
      input.codeNodeIdentityJson,
      input.codeSelectorJson,
      input.mappingHash,
      input.approvedByUserId,
      input.approvedByPrincipalId,
    ],
  );
  return created.rows[0];
}

/** The vault's code-knowledge link with the given mapping hash. */
export async function readCodeKnowledgeLinkByMappingHash(
  client: PostgresQueryable,
  input: { vaultId: string; mappingHash: string },
): Promise<Record<string, unknown> | undefined> {
  const existing = await client.query<Record<string, unknown>>(
    `select * from code_knowledge_links
              where vault_id=$1 and mapping_hash=$2
              limit 1`,
    [input.vaultId, input.mappingHash],
  );
  return existing.rows[0];
}
