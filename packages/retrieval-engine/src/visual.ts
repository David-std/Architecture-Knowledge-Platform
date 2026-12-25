/**
 * Visual retrieval channel (ADR 0008). The query is embedded by the
 * extractor's image-text encoder and matched against rendered page images;
 * each matching page becomes a hit on the knowledge document extracted from
 * that source, with that page's extracted text as its excerpt, so it is
 * scoped, governed and cited like any other hit. Off unless
 * AKP_VISUAL_ENABLED=true.
 */
import { TrustTier, type SearchHit } from "@akp/contracts";
import {
  readVisualPageUnits,
  searchVisualPages,
  type Postgres,
  type VisualPageUnitRow,
} from "@akp/postgres";

const PAGES_CONSIDERED = 20;

/** A page unit with the governance values its hit carries. */
type PageUnit = VisualPageUnitRow & {
  trust_tier: SearchHit["trust"];
  lifecycle: SearchHit["lifecycle"];
};
const EXCERPT_CHARACTERS = 900;

export function visualChannelEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.AKP_VISUAL_ENABLED === "true";
}

/** Its own service when it has one: the encoder needs far more memory. */
export const visualEncoderUrl = (
  env: NodeJS.ProcessEnv = process.env,
): string =>
  env.AKP_VISUAL_URL ?? env.AKP_EXTRACTOR_URL ?? "http://127.0.0.1:8090";

interface TextEmbedding {
  descriptor: { model: string; modelRevision: string; dimensions: number };
  vectors: number[][];
}

export async function embedVisualQuery(
  query: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ vector: number[]; descriptor: TextEmbedding["descriptor"] }> {
  const response = await fetchImpl(
    `${visualEncoderUrl()}/v1/visual/embed-text`,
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

/**
 * The same passage once: a header on every slide, or a line an edition repeats
 * within its document, would otherwise take the places of other passages.
 */
export function withoutRepeats(hits: readonly SearchHit[]): SearchHit[] {
  const seen = new Set<string>();
  return hits.filter((hit) => {
    const key = `${hit.documentId}\0${hit.excerpt.replace(/\s+/gu, " ").trim().toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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
  const pages = await searchVisualPages(db, {
    spaceId: input.spaceId,
    vaultIds: input.vaultIds,
    model: descriptor.model,
    modelRevision: descriptor.modelRevision,
    dimensions: descriptor.dimensions,
    queryVector: `[${vector.join(",")}]`,
    limit: PAGES_CONSIDERED,
  });
  const floor = input.minimumTrust
    ? TrustTier.options.indexOf(input.minimumTrust)
    : -1;
  const hits: SearchHit[] = [];
  const seenDocuments = new Set<string>();
  for (const page of pages) {
    if (hits.length >= input.limit) break;
    const units = (await readVisualPageUnits(db, {
      spaceId: input.spaceId,
      vaultIds: input.vaultIds,
      sourceId: page.source_id,
      page: page.page,
    })) as PageUnit[];
    const readable = units.filter(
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
          channelWeight: VISUAL_WEIGHT,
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

/**
 * What a page looks like is a weaker sign than what a passage says: with the
 * same vote, pages that only resemble the question pushed out passages that
 * answer it. At half, a page still leads when nothing written matches.
 */
const VISUAL_WEIGHT = 0.5;

/** Reciprocal-rank fusion of two candidate lists, each hit kept once. */
export function fuseVisual(
  indexed: readonly SearchHit[],
  visual: readonly SearchHit[],
): SearchHit[] {
  const key = (hit: SearchHit) => `${hit.documentId}:${hit.unitId ?? ""}`;
  const fused = new Map<string, { hit: SearchHit; score: number }>();
  const add = (hits: readonly SearchHit[], weight: number) =>
    hits.forEach((hit, rank) => {
      const entry = fused.get(key(hit));
      const score = weight / (60 + rank + 1);
      if (entry) entry.score += score;
      else fused.set(key(hit), { hit, score });
    });
  add(indexed, 1);
  // On the scale of the passages, so both can be placed in one ranking.
  add(
    visual.map((hit, rank) => ({
      ...hit,
      score: VISUAL_WEIGHT / (60 + rank + 1),
    })),
    VISUAL_WEIGHT,
  );
  return [...fused.values()]
    .sort((left, right) => right.score - left.score)
    .map((entry) => entry.hit);
}
