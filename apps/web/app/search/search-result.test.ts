import { describe, expect, it } from "vitest";
import { foundDocuments } from "./search-result.js";

const hit = (documentId: string, rank?: number) => ({
  documentId,
  ...(rank ? { rank } : {}),
});
const ids = (found: ReturnType<typeof foundDocuments>) =>
  found.map(
    ({ hit: { documentId }, confirmed }) => documentId + (confirmed ? "" : "?"),
  );

describe("foundDocuments", () => {
  it("keeps a better placed passage first though it was not confirmed", () => {
    expect(
      ids(
        foundDocuments({
          hits: [hit("a", 2), hit("b", 4)],
          exploratoryHits: [hit("c", 1), hit("d", 3)],
        }),
      ),
    ).toEqual(["c?", "a", "d?", "b"]);
  });

  it("shows each document once, at its best passage", () => {
    expect(
      ids(
        foundDocuments({
          hits: [hit("a", 3)],
          exploratoryHits: [hit("a", 1), hit("b", 2)],
        }),
      ),
    ).toEqual(["a?", "b?"]);
  });

  it("says on which other pages of a document it was found", () => {
    const at = (page: number, rank: number) => ({
      ...hit("book", rank),
      sourceLocation: { page },
    });
    const [book] = foundDocuments({
      hits: [at(12, 2), at(40, 1)],
      exploratoryHits: [at(12, 4), at(7, 3), hit("book", 5)],
    });
    expect(book).toMatchObject({ hit: at(40, 1), alsoOn: [12, 7] });
  });

  it("puts what was confirmed first when a search gives no places", () => {
    expect(
      ids(foundDocuments({ hits: [hit("a")], exploratoryHits: [hit("b")] }, 1)),
    ).toEqual(["a"]);
  });
});
