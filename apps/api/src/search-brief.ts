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
  around?:
    | {
        before?: { unitId: string; text: string } | undefined;
        after?: { unitId: string; text: string } | undefined;
      }
    | undefined;
  screening?: { outcome: string; reason?: string | undefined } | undefined;
  lookAtOriginal?: string | undefined;
  supersededBy?: Array<{ documentId: string; title: string }> | undefined;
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
  /** What holds instead, when this is no longer in force. */
  supersededBy?: Array<{ documentId: string; title: string }>;
  /** Place among all the results, confirmed or not. */
  rank?: number;
  warnings?: string[] | undefined;
  /** What goes right before and after it in its document. */
  before?: string;
  after?: string;
  excerpt: string;
}

/**
 * How many of the best placed results come with their passage whole. Whoever
 * reads them decides whether one answers, and a passage cut before its answer
 * does not: over whole books a large model confirmed the right one 79 times
 * of 100 instead of 64. The one that answers was among the first twelve for
 * 69 of 72 questions, and among the first five for 64. The rest only say
 * whether they are worth opening.
 */
const READ_WHOLE = 12;
/** And how many with what goes around them, which takes three times as much. */
const READ_AROUND = 5;

export function briefHit(
  hit: BriefSource,
  queries: readonly string[] = [],
  whole = false,
  /** With what goes right before and after it. */
  withAround = whole,
  /** The passages that are shown by themselves: they are not said twice. */
  shown: ReadonlySet<string> = new Set(),
): BriefHit {
  const beside = (side: { unitId: string; text: string } | undefined) =>
    withAround && side && !shown.has(side.unitId)
      ? withoutLocatorComments(side.text)
          .replace(/[^\S\n]+/gu, " ")
          .trim()
      : "";
  const before = beside(hit.around?.before);
  const after = beside(hit.around?.after);
  const text = withoutLocatorComments(hit.excerpt);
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
    ...(hit.supersededBy ? { supersededBy: hit.supersededBy } : {}),
    ...(hit.warnings?.length ? { warnings: hit.warnings } : {}),
    ...(before ? { before } : {}),
    ...(after ? { after } : {}),
    excerpt: whole
      ? // Its lines stay: a table or a list is read by them.
        text.replace(/[^\S\n]+/gu, " ").trim()
      : focusedExcerpt(text, queries),
  };
}

/**
 * `queries` are the query and its authorized variants; the excerpts after the
 * first ones are cut to the part that shares the most of their terms.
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
  const placed = all
    .map((hit, order) => ({ hit, place: hit.rank ?? order + 1 }))
    .sort((left, right) => left.place - right.place)
    .map(({ hit }) => hit);
  const chosen = new Set(placed.slice(0, limit ?? all.length));
  const whole = new Set(placed.slice(0, READ_WHOLE));
  const around = new Set(placed.slice(0, READ_AROUND));
  const readWhole = new Set(
    [...whole].flatMap(({ unitId }) => (unitId ? [unitId] : [])),
  );
  const shown: BriefHit[] = [];
  const distinct = (hits: readonly BriefSource[]) =>
    hits
      .map((hit) =>
        briefHit(hit, queries, whole.has(hit), around.has(hit), readWhole),
      )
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
