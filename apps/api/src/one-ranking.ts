import type { SearchHit } from "@akp/contracts";
import { isFoundByPicture } from "@akp/retrieval-engine";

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
  // Search has already placed its hits; a place says more than a score.
  if ([...hits, ...exploratoryHits].every((hit) => hit.rank !== undefined))
    return [...hits, ...exploratoryHits].sort((a, b) => a.rank! - b.rank!);
  const reranked = (hit: SearchHit) => hit.rerankTrace?.postRank;
  const ranked = [...hits, ...exploratoryHits]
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
      const key = `${hit.documentId}:${hit.unitId ?? hit.sourceLocation?.page ?? ""}:${hit.revision}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  // A page found by its picture has no text to be reordered by: each takes
  // its turn with the passages, as when both lists were put together.
  const placed = ranked.filter((hit) => !isFoundByPicture(hit));
  ranked
    .filter(isFoundByPicture)
    .forEach((hit, index) => placed.splice(2 * index + 1, 0, hit));
  return placed;
}

/**
 * The hits of one ranking in the two lists of a Search response, each with its
 * place. Admission says which hits the check confirmed; it does not make them
 * better matches, so what it left out keeps its own place.
 */
export function withPlaces(
  order: readonly SearchHit[],
  confirmed: ReadonlySet<SearchHit>,
): { hits: SearchHit[]; exploratoryHits: SearchHit[] } {
  const hits: SearchHit[] = [];
  const exploratoryHits: SearchHit[] = [];
  order.forEach((hit, index) =>
    (confirmed.has(hit) ? hits : exploratoryHits).push({
      ...hit,
      rank: index + 1,
    }),
  );
  return { hits, exploratoryHits };
}
