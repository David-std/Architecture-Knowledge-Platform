import { describe, expect, it } from "vitest";
import {
  LexicalSearchRow,
  mergeLexicalRows,
} from "../src/retrieval/query-knowledge.js";

const row = (
  id: string,
  score: number,
  ordinal?: number,
): LexicalSearchRow => ({
  id,
  unit_id: `${id}-unit`,
  unit_type: "PASSAGE",
  document_revision: "r1",
  score,
  match_reason: "lexical",
  ...(ordinal === undefined
    ? {}
    : {
        query_variant_kind: "MULTI_QUERY" as const,
        query_variant_ordinal: ordinal,
      }),
});

describe("merging lexical rows of a query and its variants", () => {
  it("keeps the plain score order for a single query", () => {
    const merged = mergeLexicalRows([row("a", 1), row("b", 3), row("c", 2)]);
    expect(merged.map((item) => item.id)).toEqual(["b", "c", "a"]);
  });

  it("interleaves queries by rank instead of comparing their raw scores", () => {
    const merged = mergeLexicalRows([
      row("orig-1", 2),
      row("orig-2", 1),
      row("variant-1", 40, 1),
      row("variant-2", 30, 1),
      row("variant-3", 20, 1),
    ]);
    expect(merged.map((item) => item.id)).toEqual([
      "orig-1",
      "variant-1",
      "orig-2",
      "variant-2",
      "variant-3",
    ]);
  });

  it("keeps a unit once, at its best rank over all queries", () => {
    const merged = mergeLexicalRows([
      row("x", 5),
      row("shared", 4),
      row("shared", 50, 1),
    ]);
    expect(merged.map((item) => item.id)).toEqual(["x", "shared"]);
    expect(merged[1]?.query_variant_ordinal).toBe(1);
  });
});
