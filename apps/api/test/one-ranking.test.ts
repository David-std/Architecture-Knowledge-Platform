import type { SearchHit } from "@akp/contracts";
import { describe, expect, it } from "vitest";
import { withPlaces } from "../src/one-ranking.js";

const hit = (unitId: string, score: number) =>
  ({ documentId: unitId, unitId, revision: "r", score }) as SearchHit;

describe("withPlaces", () => {
  it("places what the check left out by its score, among the rest", () => {
    const placed = withPlaces(
      [hit("confirmed", 0.02), hit("weak", 0.01)],
      [hit("best", 0.04)],
    );
    expect(placed.hits.map(({ rank }) => rank)).toEqual([2, 3]);
    expect(placed.exploratoryHits.map(({ rank }) => rank)).toEqual([1]);
  });
});
