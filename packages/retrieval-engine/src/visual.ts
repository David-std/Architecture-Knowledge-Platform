/**
 * Visual retrieval channel (ADR 0008). The query is embedded by the
 * extractor's image-text encoder and matched against rendered page images;
 * each matching page becomes a hit on the knowledge document extracted from
 * that source, with that page's extracted text as its excerpt, so it is
 * scoped, governed and cited like any other hit. Off unless
 * AKP_VISUAL_ENABLED=true.
 *
 * Every image looks a little like every question, so a page counts only when
 * it looks like the question clearly more than a plain page of words does.
 * Those few pages take their place among the passages; the rest are left out
 * instead of filling the list with resemblances.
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
/**
 * How much more than a plain page of words an image has to look like the
 * question. Measured for the default model (docs/quality.md): 1 to 3
 * in 100 questions about the text pass it, and 8 in 10 about a picture do. Another
 * model has another scale.
 */
const CLEAR_MATCH = 0.065;
/** What a list of passages can take in without becoming one of pictures. */
const MOST_PAGES = 3;

const clearMatch = (env: NodeJS.ProcessEnv = process.env): number => {
  const configured = Number(env.AKP_VISUAL_MATCH_MARGIN);
  return Number.isFinite(configured) && configured > 0
    ? configured
    : CLEAR_MATCH;
};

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
  /** How much each text looks like a page of words. */
  plainLikeness: number[];
}

export async function embedVisualQuery(
  query: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  vector: number[];
  plainLikeness: number;
  descriptor: TextEmbedding["descriptor"];
}> {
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
  const plainLikeness = body.plainLikeness?.[0];
  if (typeof plainLikeness !== "number")
    throw new Error("VISUAL_ENCODER_OUTDATED");
  return { vector, plainLikeness, descriptor: body.descriptor };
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

/** Found by what a page shows and not by what its text says. */
export const isFoundByPicture = (
  hit: Pick<SearchHit, "fusionContributions">,
): boolean =>
  hit.fusionContributions?.some(({ channel }) => channel === "visual") ?? false;

/** Pages that clearly look like the query, as hits on their documents. */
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
  const { vector, plainLikeness, descriptor } = await (
    input.embed ?? embedVisualQuery
  )(input.query);
  const nearest = await searchVisualPages(db, {
    spaceId: input.spaceId,
    vaultIds: input.vaultIds,
    model: descriptor.model,
    modelRevision: descriptor.modelRevision,
    dimensions: descriptor.dimensions,
    queryVector: `[${vector.join(",")}]`,
    limit: PAGES_CONSIDERED,
  });
  const margin = clearMatch();
  const pages = nearest.filter(
    ({ similarity }) => similarity - plainLikeness >= margin,
  );
  const limit = Math.min(input.limit, MOST_PAGES);
  const floor = input.minimumTrust
    ? TrustTier.options.indexOf(input.minimumTrust)
    : -1;
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    if (hits.length >= limit) break;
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
    if (!first || seen.has(`${first.document_id}:${page.page}`)) continue;
    seen.add(`${first.document_id}:${page.page}`);
    const onPage = readable.filter(
      (unit) => unit.document_id === first.document_id && unit.on_page,
    );
    const text =
      onPage.map((unit) => unit.body.trim()).join("\n\n") ||
      `Page ${page.page} has nothing written that could be read; open it to see it.`;
    hits.push({
      documentId: first.document_id,
      vaultId: first.vault_id,
      // A page with nothing read has no passage of its own to point at.
      ...(onPage[0]
        ? { unitId: onPage[0].unit_id, headingPath: onPage[0].heading_path }
        : {}),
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
      sourceLocation: { page: page.page },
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
  const key = (hit: SearchHit) =>
    `${hit.documentId}:${hit.unitId ?? `page ${hit.sourceLocation?.page ?? ""}`}`;
  const fused = new Map<string, { hit: SearchHit; score: number }>();
  const add = (hits: readonly SearchHit[]) =>
    hits.forEach((hit, rank) => {
      const entry = fused.get(key(hit));
      const score = 1 / (60 + rank + 1);
      if (!entry) fused.set(key(hit), { hit, score });
      else {
        entry.score += score;
        // Found by its words and by its picture: it says both.
        entry.hit = {
          ...entry.hit,
          reasons: [...(entry.hit.reasons ?? []), ...(hit.reasons ?? [])],
          warnings: [...(entry.hit.warnings ?? []), ...(hit.warnings ?? [])],
        };
      }
    });
  add(indexed);
  // On the scale of the passages, so both can be placed in one ranking.
  add(visual.map((hit, rank) => ({ ...hit, score: 1 / (60 + rank + 1) })));
  return [...fused.values()]
    .sort((left, right) => right.score - left.score)
    .map((entry) => entry.hit);
}
