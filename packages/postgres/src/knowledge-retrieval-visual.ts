import type { Postgres } from "./index.js";

/** A rendered source page ranked by similarity to the query embedding. */
export interface VisualPageMatchRow {
  source_id: string;
  page: number;
  similarity: number;
  /** Where in the page the drawing is that looks like the query. */
  region: [number, number, number, number] | null;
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
  /** Whether it was read from that page. */
  on_page: boolean;
}

function positiveInteger(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(code);
  return value;
}

/**
 * The pages of the vaults nearest to the query vector under one image-text
 * model, each by the drawing in it, or the whole of it, that is nearest.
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
    `select source_id,page,region,1 - distance similarity
       from (
         select distinct on (source_id,page) source_id,page,region,
                embedding::vector(${dimensions}) <=> $5::vector(${dimensions}) distance
           from visual_page_embeddings
          where space_id=$1 and vault_id=any($2::uuid[])
            and model=$3 and model_revision=$4 and dimensions=${dimensions}
          order by source_id,page,distance
       ) nearest
      order by distance,source_id,page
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
 * were extracted from one page of a source, in structural order. A page with
 * nothing written gives none, so then it is the first unit of each document
 * of that source, with `on_page` false.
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
  const read = (onPage: boolean) =>
    db.pool.query<VisualPageUnitRow>(
      `select ${onPage ? "" : "distinct on (d.path,u.document_id) "}u.id unit_id,u.document_id,d.vault_id,u.body,u.heading_path,
              d.path,d.title,d.type,d.trust_tier,d.lifecycle,d.refresh_status,
              d.current_revision,d.external_id,
              ${String(onPage)} on_page
         from knowledge_units u
         join knowledge_documents d on d.id=u.document_id
        where u.space_id=$1 and d.vault_id=any($2::uuid[])
          and $3=any(u.source_ids)
          and ${onPage ? "u.locator->>'page'=$4" : "$4::text is not null"}
          and not u.container_only
          and d.lifecycle in ('ACTIVE','DISPUTED')
        order by ${onPage ? "" : "d.path,u.document_id,"}u.structural_order
        limit 12`,
      [input.spaceId, input.vaultIds, input.sourceId, String(input.page)],
    );
  const written = await read(true);
  return written.rows.length ? written.rows : (await read(false)).rows;
}
