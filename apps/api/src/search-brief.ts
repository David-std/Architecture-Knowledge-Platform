import { withoutLocatorComments } from "./document-window.js";
import { focusedExcerpt } from "./focused-excerpt.js";

/**
 * The BRIEF view of a Search response: per hit only what an agent needs to
 * decide what to read next. Ranking traces, plans and index revisions stay in
 * the FULL view.
 */
interface BriefSource {
  documentId: string;
  unitId?: string | undefined;
  headingPath?: string[] | undefined;
  document: { path: string; title: string };
  trust: string;
  lifecycle: string;
  excerpt: string;
  screening?: { outcome: string; reason?: string | undefined } | undefined;
  warnings?: string[] | undefined;
}

export interface BriefHit {
  documentId: string;
  unitId?: string | undefined;
  title: string;
  path: string;
  section?: string;
  trust: string;
  lifecycle: string;
  screening?: string;
  screeningReason?: string;
  warnings?: string[] | undefined;
  excerpt: string;
}

export function briefHit(
  hit: BriefSource,
  queries: readonly string[] = [],
): BriefHit {
  const section = hit.headingPath?.filter(Boolean).join(" > ");
  return {
    documentId: hit.documentId,
    ...(hit.unitId ? { unitId: hit.unitId } : {}),
    title: hit.document.title,
    path: hit.document.path,
    ...(section ? { section } : {}),
    trust: hit.trust,
    lifecycle: hit.lifecycle,
    ...(hit.screening ? { screening: hit.screening.outcome } : {}),
    ...(hit.screening?.reason ? { screeningReason: hit.screening.reason } : {}),
    ...(hit.warnings?.length ? { warnings: hit.warnings } : {}),
    excerpt: focusedExcerpt(withoutLocatorComments(hit.excerpt), queries),
  };
}

/**
 * `queries` are the query and its authorized variants; each excerpt is cut
 * to the part that shares the most of their terms.
 */
export function briefSearchResponse(
  response: {
    retrievalOutcome: string;
    degraded: boolean;
    warnings: readonly string[];
    hits: readonly BriefSource[];
    exploratoryHits: readonly BriefSource[];
    noAnswer?: unknown;
  },
  queries: readonly string[] = [],
  /**
   * The requested number of results: exploratory hits only fill what the
   * supported hits leave of it.
   */
  limit?: number,
) {
  const exploratory =
    limit === undefined
      ? response.exploratoryHits
      : response.exploratoryHits.slice(
          0,
          Math.max(0, limit - response.hits.length),
        );
  return {
    view: "BRIEF" as const,
    retrievalOutcome: response.retrievalOutcome,
    degraded: response.degraded,
    warnings: response.warnings,
    hits: response.hits.map((hit) => briefHit(hit, queries)),
    exploratoryHits: exploratory.map((hit) => briefHit(hit, queries)),
    ...(response.noAnswer ? { noAnswer: response.noAnswer } : {}),
  };
}
