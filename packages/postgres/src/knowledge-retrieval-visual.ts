import type { Postgres } from "./index.js";

/** A rendered source page ranked by similarity to the query embedding. */
export interface VisualPageMatchRow {
  source_id: string;
  page: number;
  similarity: number;
}

/** A knowledge unit extracted from one page of a source, with its document. */
export interface VisualPageUnitRow {
  unit_id: string;
  document_id: string;
  vault_id: string;
  body: string;
  heading_path: string[];
  path: string;
  title: string;
  type: string;
  trust_tier: string;
  lifecycle: string;
  refresh_status: string;
  current_revision: string;
  external_id: string | null;
}

function positiveInteger(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(code);
  return value;
}

/**
 * The page images of the vaults nearest to the query vector under one
 * image-text model; nearest first.
 */
export async function searchVisualPages(
  db: Postgres,
  input: {
    spaceId: string;
    vaultIds: readonly string[];
    model: string;
    modelRevision: string;
    dimensions: number;
    /** The query embedding as a pgvector literal. */
    queryVector: string;
    limit: number;
  },
): Promise<VisualPageMatchRow[]> {
  const dimensions = positiveInteger(
    input.dimensions,
    "VISUAL_EMBEDDING_DIMENSIONS_INVALID",
  );
  const limit = positiveInteger(input.limit, "VISUAL_PAGE_LIMIT_INVALID");
  const result = await db.pool.query<VisualPageMatchRow>(
    `select source_id,page,
            1 - (embedding::vector(${dimensions}) <=> $5::vector(${dimensions})) similarity
       from visual_page_embeddings
      where space_id=$1 and vault_id=any($2::uuid[])
        and model=$3 and model_revision=$4 and dimensions=${dimensions}
      order by embedding::vector(${dimensions}) <=> $5::vector(${dimensions})
      limit ${limit}`,
    [
      input.spaceId,
      input.vaultIds,
      input.model,
      input.modelRevision,
      input.queryVector,
    ],
  );
  return result.rows;
}

/**
 * The first content units of active or disputed documents of the vaults that
 * were extracted from one page of a source, in structural order.
 */
export async function readVisualPageUnits(
  db: Postgres,
  input: {
    spaceId: string;
    vaultIds: readonly string[];
    sourceId: string;
    page: number;
  },
): Promise<VisualPageUnitRow[]> {
  const result = await db.pool.query<VisualPageUnitRow>(
    `select u.id unit_id,u.document_id,d.vault_id,u.body,u.heading_path,
              d.path,d.title,d.type,d.trust_tier,d.lifecycle,d.refresh_status,
              d.current_revision,d.external_id
         from knowledge_units u
         join knowledge_documents d on d.id=u.document_id
        where u.space_id=$1 and d.vault_id=any($2::uuid[])
          and $3=any(u.source_ids)
          and u.locator->>'page'=$4
          and not u.container_only
          and d.lifecycle in ('ACTIVE','DISPUTED')
        order by u.structural_order
        limit 12`,
    [input.spaceId, input.vaultIds, input.sourceId, String(input.page)],
  );
  return result.rows;
}
