/** The other pages told of a document. */
const MOST_PAGES = 6;

/**
 * What a search found, best first and one passage per document: a document, its
 * section and its paragraph often match the same words. The search checks
 * whether a passage answers and says which it could confirm; that is told on
 * each result and never hides a better placed one. A long document says on
 * which other pages it was found too.
 */
export function foundDocuments<
  H extends {
    documentId: string;
    rank?: number;
    sourceLocation?: { page?: number };
  },
>(
  result: { hits: readonly H[]; exploratoryHits?: readonly H[] },
  limit = 10,
): Array<{
  hit: H;
  confirmed: boolean;
  /** Other pages of the same document that were found, the best first. */
  alsoOn: number[];
}> {
  const seen = new Map<string, { page: number | undefined; also: number[] }>();
  return [
    ...result.hits.map((hit) => ({ hit, confirmed: true })),
    ...(result.exploratoryHits ?? []).map((hit) => ({
      hit,
      confirmed: false,
    })),
  ]
    .map((entry, order) => ({ entry, place: entry.hit.rank ?? order + 1 }))
    .sort((left, right) => left.place - right.place)
    .map(({ entry }) => entry)
    .flatMap((entry) => {
      const page = entry.hit.sourceLocation?.page;
      const known = seen.get(entry.hit.documentId);
      if (!known) {
        const also: number[] = [];
        seen.set(entry.hit.documentId, { page, also });
        return [{ ...entry, alsoOn: also }];
      }
      if (
        page &&
        page !== known.page &&
        !known.also.includes(page) &&
        known.also.length < MOST_PAGES
      )
        known.also.push(page);
      return [];
    })
    .slice(0, limit);
}
