import type { FusedItem } from "./rrf.js";

export interface DocumentLengthPriorInput {
  fused: readonly FusedItem[];
  documentOf: (fusionId: string) => string;
  /** Retrievable units per candidate document. */
  unitCounts: ReadonlyMap<string, number>;
  /** 0 disables the prior. */
  strength: number;
  /** What has every word asked for is not there by chance: it keeps its score. */
  hasEveryWord?: (fusionId: string) => boolean;
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/**
 * Corrects the advantage of documents split into many units. A candidate is
 * ranked by its best unit, and the best of many units looks strong by chance
 * alone, so a very long document reaches the top of unrelated queries. A
 * document with `n` units, against the median `m` of the candidate documents,
 * keeps `1 / (1 + strength × ln(n / m))` of its fused score; documents at or
 * below the median are unchanged. The median is taken over the candidates,
 * so the correction follows the corpus without a corpus-wide statistic. What
 * has every word asked for is no chance, however long its document is: a
 * sentence copied from a book came after others that share half of it.
 */
export function applyDocumentLengthPrior(
  input: DocumentLengthPriorInput,
): FusedItem[] {
  const strength = Number.isFinite(input.strength)
    ? Math.max(0, input.strength)
    : 0;
  if (strength === 0 || input.fused.length === 0) return [...input.fused];
  const documents = new Set(
    input.fused.map((item) => input.documentOf(item.id)),
  );
  const counts = [...documents]
    .map((document) => input.unitCounts.get(document))
    .filter((count): count is number => Number.isFinite(count) && count! > 0);
  if (counts.length === 0) return [...input.fused];
  const typical = Math.max(1, median(counts));
  return input.fused
    .map((item) => {
      const units = input.unitCounts.get(input.documentOf(item.id));
      if (!units || units <= typical || input.hasEveryWord?.(item.id))
        return item;
      return {
        ...item,
        score: item.score / (1 + strength * Math.log(units / typical)),
      };
    })
    .sort(
      (left, right) =>
        right.score - left.score ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    );
}
