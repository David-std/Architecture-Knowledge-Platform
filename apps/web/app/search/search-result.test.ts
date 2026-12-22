import { describe, expect, it } from "vitest";
import {
  onePerDocument,
  readableExcerpt,
  searchResultPresentation,
} from "./search-result.js";

describe("search result presentation", () => {
  it("keeps exploratory candidates distinct from supported evidence", () => {
    expect(
      searchResultPresentation({
        retrievalOutcome: "EXPLORATORY_ONLY",
        hits: [],
        exploratoryHits: [{ id: "candidate-a" }, { id: "candidate-b" }],
      }),
    ).toEqual({
      supportedCount: 0,
      exploratoryCount: 2,
      outcome: "EXPLORATORY_ONLY",
    });
  });

  it("reports supported evidence without exploratory leakage", () => {
    expect(
      searchResultPresentation({
        retrievalOutcome: "SUPPORTED",
        hits: [{ id: "supported-a" }],
        exploratoryHits: [],
      }),
    ).toEqual({
      supportedCount: 1,
      exploratoryCount: 0,
      outcome: "SUPPORTED",
    });
  });

  it("distinguishes a true empty retrieval from rejected candidates", () => {
    expect(searchResultPresentation({ hits: [] })).toEqual({
      supportedCount: 0,
      exploratoryCount: 0,
      outcome: "NO_CANDIDATES",
    });
  });
});

describe("onePerDocument", () => {
  it("keeps each document once, at its best-ranked passage", () => {
    const result = onePerDocument({
      hits: [
        { documentId: "a", excerpt: "section" },
        { documentId: "b", excerpt: "other" },
        { documentId: "a", excerpt: "paragraph" },
      ],
      exploratoryHits: [
        { documentId: "a", excerpt: "again" },
        { documentId: "c", excerpt: "new" },
      ],
    });
    expect(result.hits.map((hit) => hit.excerpt)).toEqual(["section", "other"]);
    expect(result.exploratoryHits?.map((hit) => hit.documentId)).toEqual(["c"]);
  });
});

describe("readableExcerpt", () => {
  it("drops heading and bold marks and keeps everything else", () => {
    expect(
      readableExcerpt("# Regla Espera **diez** segundos. ## Por qué"),
    ).toBe("Regla Espera diez segundos. Por qué");
    expect(readableExcerpt("Usa C# y el canal #pagos, 2 * 3 * 4")).toBe(
      "Usa C# y el canal #pagos, 2 * 3 * 4",
    );
  });
});
