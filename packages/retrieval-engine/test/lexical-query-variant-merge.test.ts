import { loadDictionaries } from "@akp/retrieval";
import { beforeAll, describe, expect, it } from "vitest";
import {
  LexicalSearchRow,
  mergeLexicalRows,
  mergeVectorRows,
  type VectorSearchRow,
} from "../src/channel-rows.js";
import { voicesOf } from "../src/query-variants.js";
import { withVoices } from "../src/search-words.js";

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

describe("a question and its translation", () => {
  // Seconds, where every suite starts at once.
  beforeAll(() => loadDictionaries(), 60_000);

  const ways = [
    { query: "¿Cuándo se puede devolver una compra?" },
    {
      query: "When can a purchase be returned?",
      variant: {
        ordinal: 1,
        kind: "MULTI_QUERY" as const,
        query: "When can a purchase be returned?",
        reason: "translation:en",
      },
    },
  ];
  const rows = [
    row("orig-1", 9),
    row("orig-2", 8),
    ...["t-1", "t-2", "t-3"].map((id, index) => row(id, 5 - index, 1)),
  ];

  it("gives the first places to the one in the language of the documents", async () => {
    const voices = voicesOf(await withVoices(ways, ["en"]));
    expect(mergeLexicalRows(rows, voices).map(({ id }) => id)).toEqual([
      "t-1",
      "t-2",
      "t-3",
      "orig-1",
      "orig-2",
    ]);
    const near = rows.map((each) => ({
      ...each,
      generation_id: "one",
    })) as unknown as VectorSearchRow[];
    expect(mergeVectorRows(near)[0]!.id).toBe("orig-1");
    expect(mergeVectorRows(near, voices)[0]!.id).toBe("t-1");
  });

  it("shares the places out when the documents are in both, or it is unknown", async () => {
    for (const languages of [["es", "en"], [], undefined])
      expect(voicesOf(await withVoices(ways, languages)).size).toBe(0);
  });
});
