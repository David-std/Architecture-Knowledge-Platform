/**
 * Visual retrieval channel (ADR 0008). The query is embedded by the
 * extractor's image-text encoder and matched against rendered page images;
 * each matching page becomes a hit on the knowledge document extracted from
 * that source, with that page's extracted text as its excerpt, so it is
 * scoped, governed and cited like any other hit. Off unless
 * AKP_VISUAL_ENABLED=true.
 */
import { TrustTier, type SearchHit } from "@akp/contracts";
import type { Postgres } from "@akp/postgres";

const PAGES_CONSIDERED = 20;
const EXCERPT_CHARACTERS = 900;

export function visualChannelEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.AKP_VISUAL_ENABLED === "true";
}

interface TextEmbedding {
  descriptor: { model: string; modelRevision: string; dimensions: number };
  vectors: number[][];
}

export async function embedVisualQuery(
  query: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ vector: number[]; descriptor: TextEmbedding["descriptor"] }> {
  const response = await fetchImpl(
    `${process.env.AKP_EXTRACTOR_URL ?? "http://127.0.0.1:8090"}/v1/visual/embed-text`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-akp-extractor-token":
          process.env.AKP_EXTRACTOR_TOKEN ??
          "local-extractor-development-token",
      },
      body: JSON.stringify({ texts: [query.slice(0, 2000)] }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) throw new Error(`VISUAL_QUERY_HTTP_${response.status}`);
  const body = (await response.json()) as TextEmbedding;
  const vector = body.vectors[0];
  if (!vector || vector.length !== body.descriptor.dimensions)
    throw new Error("VISUAL_QUERY_VECTOR_INVALID");
  return { vector, descriptor: body.descriptor };
}

interface PageRow {
  source_id: string;
  page: number;
  similarity: number;
}

interface UnitRow {
  unit_id: string;
  document_id: string;
  vault_id: string;
  body: string;
  heading_path: string[];
  path: string;
  title: string;
  type: string;
  trust_tier: SearchHit["trust"];
  lifecycle: SearchHit["lifecycle"];
  refresh_status: string;
  current_revision: string;
  external_id: string | null;
}

/** Pages that look like the query, as hits on their extracted documents. */
export async function visualHits(
  db: Postgres,
  input: {
    query: string;
    spaceId: string;
    vaultIds: readonly string[];
    authorize: (path: string, vaultId?: string) => boolean;
    minimumTrust?: SearchHit["trust"];
    limit: number;
    embed?: typeof embedVisualQuery;
  },
): Promise<SearchHit[]> {
  const { vector, descriptor } = await (input.embed ?? embedVisualQuery)(
    input.query,
  );
  const literal = `[${vector.join(",")}]`;
  const pages = await db.pool.query<PageRow>(
    `select source_id,page,
            1 - (embedding::vector(${descriptor.dimensions}) <=> $5::vector(${descriptor.dimensions})) similarity
       from visual_page_embeddings
      where space_id=$1 and vault_id=any($2::uuid[])
        and model=$3 and model_revision=$4 and dimensions=${descriptor.dimensions}
      order by embedding::vector(${descriptor.dimensions}) <=> $5::vector(${descriptor.dimensions})
      limit ${PAGES_CONSIDERED}`,
    [
      input.spaceId,
      input.vaultIds,
      descriptor.model,
      descriptor.modelRevision,
      literal,
    ],
  );
  const floor = input.minimumTrust
    ? TrustTier.options.indexOf(input.minimumTrust)
    : -1;
  const hits: SearchHit[] = [];
  const seenDocuments = new Set<string>();
  for (const page of pages.rows) {
    if (hits.length >= input.limit) break;
    const units = await db.pool.query<UnitRow>(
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
      [input.spaceId, input.vaultIds, page.source_id, String(page.page)],
    );
    const readable = units.rows.filter(
      (unit) =>
        input.authorize(unit.path, unit.vault_id) &&
        TrustTier.options.indexOf(unit.trust_tier) >= floor,
    );
    const first = readable[0];
    if (!first || seenDocuments.has(first.document_id)) continue;
    seenDocuments.add(first.document_id);
    const text = readable
      .filter((unit) => unit.document_id === first.document_id)
      .map((unit) => unit.body.trim())
      .join("\n\n");
    hits.push({
      documentId: first.document_id,
      vaultId: first.vault_id,
      unitId: first.unit_id,
      headingPath: first.heading_path,
      document: {
        externalId: first.external_id,
        path: first.path,
        title: first.title,
      },
      revision: first.current_revision,
      title: first.title,
      type: first.type,
      trust: first.trust_tier,
      lifecycle: first.lifecycle,
      refreshStatus: first.refresh_status,
      score: page.similarity,
      reasons: [`visual match on page ${page.page}`],
      fusionContributions: [
        {
          channel: "visual",
          rank: hits.length + 1,
          channelWeight: 1,
          reason: "the rendered page image resembles the query",
          rawScore: page.similarity,
          candidateRevision: first.current_revision,
        },
      ],
      excerpt:
        text.length > EXCERPT_CHARACTERS
          ? `${text.slice(0, EXCERPT_CHARACTERS)}…`
          : text,
      citations: [`${first.path}@${first.current_revision}`],
      warnings: [`VISUAL_PAGE_MATCH:${page.source_id}:${page.page}`],
    });
  }
  return hits;
}

/** Reciprocal-rank fusion of two candidate lists, each hit kept once. */
export function fuseVisual(
  indexed: readonly SearchHit[],
  visual: readonly SearchHit[],
): SearchHit[] {
  const key = (hit: SearchHit) => `${hit.documentId}:${hit.unitId ?? ""}`;
  const fused = new Map<string, { hit: SearchHit; score: number }>();
  const add = (hits: readonly SearchHit[]) =>
    hits.forEach((hit, rank) => {
      const entry = fused.get(key(hit));
      const score = 1 / (60 + rank + 1);
      if (entry) entry.score += score;
      else fused.set(key(hit), { hit, score });
    });
  add(indexed);
  add(visual);
  return [...fused.values()]
    .sort((left, right) => right.score - left.score)
    .map((entry) => entry.hit);
}
