import type { GraphPathProvenance } from "@akp/contracts";
import type {
  DocumentChannelRow,
  LexicalCandidateRow,
  VectorCandidateRow,
} from "@akp/postgres";
import type { QueryTransformationKind } from "@akp/retrieval";
import type { QueryTransformContributionTrace } from "./query-variants.js";

export interface GraphCandidateRow {
  id: string;
  weight: number;
  candidateRevision: string;
  provenance: GraphPathProvenance[];
}
export interface LexicalSearchRow extends LexicalCandidateRow {
  /** Set where one passage, or the name, has every word of the question. */
  has_every_word?: boolean;
  query_variant_kind?: QueryTransformationKind;
  query_variant_ordinal?: number;
  query_transform_trace?: QueryTransformContributionTrace;
}
export interface CodeChannelRow extends DocumentChannelRow {
  match_reason?: string;
  code_support_text?: string;
  code_citations?: string[];
}
export interface VectorSearchRow extends VectorCandidateRow {
  query_variant_kind?: QueryTransformationKind;
  query_variant_ordinal?: number;
  query_transform_trace?: QueryTransformContributionTrace;
}
export function lexicalRowKey(row: LexicalSearchRow): string {
  return `${row.id}:${row.unit_id ?? ""}`;
}
/**
 * Orders graph seeds by their best per-channel document rank (ties keep the
 * channel order), and numbers them 1..n for reciprocal-rank seed weights.
 */
export function graphSeedRanks(
  channels: readonly (readonly string[])[],
): Array<{ id: string; rank: number }> {
  const best = new Map<string, { rank: number; channel: number }>();
  channels.forEach((ids, channel) => {
    let rank = 0;
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      rank += 1;
      const current = best.get(id);
      if (!current || rank < current.rank) best.set(id, { rank, channel });
    }
  });
  return [...best.entries()]
    .sort(
      ([leftId, left], [rightId, right]) =>
        left.rank - right.rank ||
        left.channel - right.channel ||
        leftId.localeCompare(rightId),
    )
    .map(([id], index) => ({ id, rank: index + 1 }));
}

/**
 * Merges lexical rows of the original query and its transformed variants.
 * Lexical scores of different query texts are not comparable (a translated
 * query can outscore the original only because it matches a longer document
 * in the other language), so rows are merged by their rank within their own
 * query: the variants interleave, the original query wins ties, and a unit
 * found by several queries keeps its best rank. With one query this is the
 * plain score order.
 */
export function mergeLexicalRows(
  rows: readonly LexicalSearchRow[],
): LexicalSearchRow[] {
  const byQuery = new Map<number, LexicalSearchRow[]>();
  for (const row of rows) {
    const query = row.query_variant_ordinal ?? -1;
    const list = byQuery.get(query);
    if (list) list.push(row);
    else byQuery.set(query, [row]);
  }
  const byScore = (left: LexicalSearchRow, right: LexicalSearchRow) =>
    Number(right.score) - Number(left.score) ||
    // Equal passages of a document stay in the order they came in.
    String(left.id).localeCompare(String(right.id));
  const best = new Map<
    string,
    { row: LexicalSearchRow; rank: number; query: number }
  >();
  const covered = new Map<string, number>();
  for (const row of rows)
    if (row.covered !== undefined)
      covered.set(
        lexicalRowKey(row),
        Math.max(Number(row.covered), covered.get(lexicalRowKey(row)) ?? 0),
      );
  for (const [query, list] of byQuery) {
    const seen = new Set<string>();
    let rank = 0;
    for (const row of [...list].sort(byScore)) {
      const key = lexicalRowKey(row);
      if (seen.has(key)) continue;
      seen.add(key);
      rank += 1;
      const current = best.get(key);
      if (
        !current ||
        rank < current.rank ||
        (rank === current.rank && query < current.query)
      ) {
        best.set(key, { row, rank, query });
      }
    }
  }
  return [...best.values()]
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        left.query - right.query ||
        byScore(left.row, right.row),
    )
    .map(({ row }) => {
      // Of the ways of asking, the one the passage has most of.
      const most = covered.get(lexicalRowKey(row));
      return most === undefined ? row : { ...row, covered: most };
    });
}
export function vectorRowKey(row: VectorSearchRow): string {
  return `${row.generation_id}:${row.unit_id}`;
}
export function mergeVectorRows(
  rows: readonly VectorSearchRow[],
): VectorSearchRow[] {
  const best = new Map<string, VectorSearchRow>();
  for (const row of rows) {
    const key = vectorRowKey(row);
    const current = best.get(key);
    if (
      !current ||
      Number(row.score) > Number(current.score) ||
      (Number(row.score) === Number(current.score) &&
        current.query_variant_kind !== undefined &&
        row.query_variant_kind === undefined)
    ) {
      best.set(key, row);
    }
  }
  return [...best.values()].sort(
    (left, right) =>
      Number(right.score) - Number(left.score) ||
      String(left.id).localeCompare(String(right.id)) ||
      String(left.unit_id).localeCompare(String(right.unit_id)),
  );
}
/**
 * Keeps rows in their order, dropping a document's rows past the first
 * `cap`, until `limit` rows are kept.
 */
export function capUnitsPerDocument<T extends { id: string }>(
  rows: readonly T[],
  cap: number | undefined,
  limit: number,
): T[] {
  if (cap === undefined) return rows.slice(0, limit);
  const perDocument = new Map<string, number>();
  const kept: T[] = [];
  for (const row of rows) {
    if (kept.length >= limit) break;
    const count = perDocument.get(row.id) ?? 0;
    if (count >= cap) continue;
    perDocument.set(row.id, count + 1);
    kept.push(row);
  }
  return kept;
}
