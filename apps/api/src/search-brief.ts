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
  lookAtOriginal?: string | undefined;
  rank?: number | undefined;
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
  lookAtOriginal?: string;
  /** Place among all the results, confirmed or not. */
  rank?: number;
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
    ...(hit.rank ? { rank: hit.rank } : {}),
    ...(hit.lookAtOriginal ? { lookAtOriginal: hit.lookAtOriginal } : {}),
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
   * The requested number of results: the best placed ones, confirmed or not.
   * Without places, exploratory hits only fill what the confirmed ones leave.
   */
  limit?: number,
) {
  const all = [...response.hits, ...response.exploratoryHits];
  const chosen =
    limit === undefined
      ? new Set(all)
      : new Set(
          all
            .map((hit, order) => ({ hit, place: hit.rank ?? order + 1 }))
            .sort((left, right) => left.place - right.place)
            .slice(0, limit)
            .map(({ hit }) => hit),
        );
  const shown: BriefHit[] = [];
  const distinct = (hits: readonly BriefSource[]) =>
    hits
      .map((hit) => briefHit(hit, queries))
      .filter((hit) => {
        if (shown.some((earlier) => repeats(earlier, hit))) return false;
        shown.push(hit);
        return true;
      });
  const hits = distinct(response.hits.filter((hit) => chosen.has(hit)));
  return {
    view: "BRIEF" as const,
    retrievalOutcome: response.retrievalOutcome,
    degraded: response.degraded,
    warnings: response.warnings,
    hits,
    exploratoryHits: distinct(
      response.exploratoryHits.filter((hit) => chosen.has(hit)),
    ),
    ...(response.noAnswer ? { noAnswer: response.noAnswer } : {}),
  };
}

/** Excerpt text without Markdown heading markers, ellipses or spacing. */
function comparableText(excerpt: string): string {
  return excerpt
    .replace(/^#{1,6}\s+/gmu, "")
    .replace(/…/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

/**
 * A later hit repeats an earlier one when both come from the same document
 * and one excerpt contains the other: a document, its section and its
 * paragraph often match the same sentences, and BRIEF shows them once.
 */
function repeats(earlier: BriefHit, later: BriefHit): boolean {
  if (earlier.documentId !== later.documentId) return false;
  const a = comparableText(earlier.excerpt);
  const b = comparableText(later.excerpt);
  if (!a || !b) return false;
  return a.includes(b) || b.includes(a);
}
