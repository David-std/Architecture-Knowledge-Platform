export type SearchRetrievalOutcome =
  "SUPPORTED" | "EXPLORATORY_ONLY" | "NO_CANDIDATES";

export interface SearchResultPresentationInput {
  retrievalOutcome?: SearchRetrievalOutcome;
  hits: readonly unknown[];
  exploratoryHits?: readonly unknown[];
}

export function searchResultPresentation(
  result: SearchResultPresentationInput,
): {
  supportedCount: number;
  exploratoryCount: number;
  outcome: SearchRetrievalOutcome;
} {
  const exploratoryCount = result.exploratoryHits?.length ?? 0;
  const outcome =
    result.retrievalOutcome ??
    (result.hits.length > 0
      ? "SUPPORTED"
      : exploratoryCount > 0
        ? "EXPLORATORY_ONLY"
        : "NO_CANDIDATES");
  return {
    supportedCount: result.hits.length,
    exploratoryCount,
    outcome,
  };
}

/**
 * One result per document, at its best-ranked passage: a document, its
 * section and its paragraph often match the same query. Exploratory results
 * leave out documents already listed as supported.
 */
export function onePerDocument<
  T extends { hits: readonly H[]; exploratoryHits?: readonly H[] },
  H extends { documentId: string },
>(result: T): T {
  const seen = new Set<string>();
  const first = (hits: readonly H[]) =>
    hits.filter((hit) => {
      if (seen.has(hit.documentId)) return false;
      seen.add(hit.documentId);
      return true;
    });
  const hits = first(result.hits);
  return {
    ...result,
    hits,
    ...(result.exploratoryHits
      ? { exploratoryHits: first(result.exploratoryHits) }
      : {}),
  };
}

/** A passage without its Markdown heading and bold marks; for display only. */
export function readableExcerpt(text: string): string {
  return text
    .replace(/^\s*#{1,6}\s+/u, "")
    .replace(/\s#{2,6}\s+/gu, " ")
    .replace(/\*\*([^*]+)\*\*/gu, "$1");
}
