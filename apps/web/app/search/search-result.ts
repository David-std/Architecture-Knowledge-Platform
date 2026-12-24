/**
 * What a search found, best first and one passage per document: a document, its
 * section and its paragraph often match the same words. The search checks
 * whether a passage answers and says which it could confirm; that is told on
 * each result and never hides a better placed one.
 */
export function foundDocuments<H extends { documentId: string; rank?: number }>(
  result: { hits: readonly H[]; exploratoryHits?: readonly H[] },
  limit = 10,
): Array<{ hit: H; confirmed: boolean }> {
  const seen = new Set<string>();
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
    .filter(({ hit }) => {
      if (seen.has(hit.documentId)) return false;
      seen.add(hit.documentId);
      return true;
    })
    .slice(0, limit);
}
