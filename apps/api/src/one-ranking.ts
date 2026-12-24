import type { SearchHit } from "@akp/contracts";

/**
 * Admitted and exploratory hits are one authorized, ranked pool. Passages
 * ordered by the bounded cross-encoder come first in its post-rerank order
 * (the rerank keeps the fused score, so score alone would undo it); the rest
 * follow by fused retrieval score. Ties keep the Search response order.
 * A superseded edition keeps its retrieval rank: its context label marks
 * it, so a question about that edition can still be answered from it.
 */
export function rankAnswerCandidates(
  hits: readonly SearchHit[],
  exploratoryHits: readonly SearchHit[],
): SearchHit[] {
  const seen = new Set<string>();
  const reranked = (hit: SearchHit) => hit.rerankTrace?.postRank;
  return [...hits, ...exploratoryHits]
    .map((hit, order) => ({ hit, order }))
    .sort((a, b) => {
      const ra = reranked(a.hit),
        rb = reranked(b.hit);
      if (ra !== undefined || rb !== undefined) {
        if (ra === undefined) return 1;
        if (rb === undefined) return -1;
        if (ra !== rb) return ra - rb;
      }
      return b.hit.score - a.hit.score || a.order - b.order;
    })
    .map(({ hit }) => hit)
    .filter((hit) => {
      const key = `${hit.documentId}:${hit.unitId ?? ""}:${hit.revision}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/**
 * Both lists of a Search response with each hit's place in one ranking.
 * Admission says which hits the check confirmed; it does not make them better
 * matches, so what it left out keeps the place its score gives it.
 */
export function withPlaces(
  hits: readonly SearchHit[],
  exploratoryHits: readonly SearchHit[],
): { hits: SearchHit[]; exploratoryHits: SearchHit[] } {
  const place = new Map(
    rankAnswerCandidates(hits, exploratoryHits).map((hit, index) => [
      hit,
      index + 1,
    ]),
  );
  const placed = (list: readonly SearchHit[]) =>
    list.map((hit) => {
      const rank = place.get(hit);
      return rank === undefined ? hit : { ...hit, rank };
    });
  return { hits: placed(hits), exploratoryHits: placed(exploratoryHits) };
}
