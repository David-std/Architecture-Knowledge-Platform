import { describe, expect, it } from "vitest";
import { indexState, pageNumber, retrievalChannels } from "./knowledge-base";

const index = (
  lexical: string,
  vector: string | null,
  status = "CONSISTENT",
) => ({
  vault_id: "v",
  corpus_revision: "r2",
  lexical_revision: lexical,
  vector_revision: vector,
  status,
});

describe("indexState", () => {
  it("is current only when lexical search sees the corpus revision", () => {
    expect(indexState(index("r2", "r2")).label).toBe("Al día");
    // Not up to date: half of the search is missing.
    expect(indexState(index("r2", null)).label).toBe("Solo por palabras");
    expect(
      indexState({ ...index("r2", null), warnings: ["VECTOR_BUILD_PENDING"] })
        .label,
    ).toBe("Indexando");
    expect(indexState(index("r1", "r1")).label).toBe("Desactualizado");
    expect(indexState(index("r2", "r2", "BUILDING")).label).toBe("Indexando");
    expect(indexState(undefined).label).toBe("Sin indexar");
    // Waiting would not help: it must not look as if it were under way.
    for (const code of [
      "VECTOR_PROVIDER_NOT_CONFIGURED",
      "VECTOR_BUILD_FAILED",
    ])
      expect(
        indexState({ ...index("r2", "r2", "DEGRADED"), warnings: [code] })
          .label,
      ).toBe("Solo por palabras");
  });
});

describe("retrievalChannels", () => {
  it("names the channels that found a fragment, once each", () => {
    expect(
      retrievalChannels([
        "vector:e5",
        "lexical:bm25-unit-terms",
        "lexical:body-terms",
        "s2-bge-rerank:postRank=1",
      ]),
    ).toEqual(["Significado", "Palabras", "Reordenado por relevancia"]);
    expect(retrievalChannels(["unknown:thing"])).toEqual([]);
  });
});

describe("pageNumber", () => {
  it("accepts only positive integers from the query string", () => {
    expect(pageNumber(undefined)).toBe(1);
    expect(pageNumber("3")).toBe(3);
    expect(pageNumber("-2")).toBe(1);
    expect(pageNumber("abc")).toBe(1);
  });
});
