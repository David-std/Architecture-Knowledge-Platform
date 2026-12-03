import { describe, expect, it } from "vitest";
import {
  MAX_DOCUMENTS_PER_ENTITY,
  sharedEntityEdges,
} from "../src/entity-relations.js";

describe("shared entity edges", () => {
  it("links documents that state the same term and ignores a bare shared value", () => {
    const edges = sharedEntityEdges([
      { id: "a", relations: ["Nordic Supplies | has_term | Exit fee: 20%."] },
      { id: "b", relations: ["Harbor Freight | has_term | exit fee: 20%"] },
      // Same vocabulary, different relation: not evidence of a shared term.
      { id: "c", relations: ["Spring sale | has_value | exit fee: 20%"] },
    ]);
    expect(edges).toEqual([
      { fromId: "a", toId: "b", shared: ["has_term | exit fee: 20%"] },
    ]);
  });

  it("links a document about an entity to one that mentions it", () => {
    expect(
      sharedEntityEdges([
        { id: "z", relations: ["Nordic Supplies | party_to | Contract 9"] },
        { id: "m", relations: ["Depot 4 | uses | Nordic  supplies"] },
      ]),
    ).toEqual([{ fromId: "m", toId: "z", shared: ["nordic supplies"] }]);
  });

  it("does not link through a name that most documents share, or malformed lines", () => {
    const documents = Array.from(
      { length: MAX_DOCUMENTS_PER_ENTITY + 1 },
      (_, index) => ({
        id: `d${index}`,
        relations: ["Acme | uses | Portal", "broken line", "a | b | c | d"],
      }),
    );
    expect(sharedEntityEdges(documents)).toEqual([]);
  });
});
