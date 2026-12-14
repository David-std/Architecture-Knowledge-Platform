import { describe, expect, it } from "vitest";
import { graphSeedRanks } from "../src/retrieval/query-knowledge.js";

describe("graphSeedRanks", () => {
  it("orders seeds by their best per-channel document rank", () => {
    expect(
      graphSeedRanks([
        [],
        ["lex-a", "lex-a", "lex-b", "shared", "lex-c"],
        ["vec-a", "shared", "vec-b"],
      ]),
    ).toEqual([
      { id: "lex-a", rank: 1 },
      { id: "vec-a", rank: 2 },
      { id: "lex-b", rank: 3 },
      { id: "shared", rank: 4 },
      { id: "vec-b", rank: 5 },
      { id: "lex-c", rank: 6 },
    ]);
  });

  it("puts an exact match before lexical and vector matches of the same rank", () => {
    expect(
      graphSeedRanks([["exact"], ["lex"], ["vec"]]).map((s) => s.id),
    ).toEqual(["exact", "lex", "vec"]);
  });
});
