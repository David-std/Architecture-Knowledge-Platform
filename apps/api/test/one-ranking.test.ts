import type { SearchHit } from "@akp/contracts";
import { describe, expect, it } from "vitest";
import { rankAnswerCandidates, withPlaces } from "../src/one-ranking.js";

const hit = (unitId: string, score: number) =>
  ({ documentId: unitId, unitId, revision: "r", score }) as SearchHit;

describe("withPlaces", () => {
  it("gives what the check left out its own place, among the rest", () => {
    const [best, confirmed, weak] = [
      hit("best", 0.04),
      hit("confirmed", 0.02),
      hit("weak", 0.01),
    ];
    const placed = withPlaces(
      [best, confirmed, weak],
      new Set([confirmed, weak]),
    );
    expect(placed.hits.map(({ rank }) => rank)).toEqual([2, 3]);
    expect(placed.exploratoryHits.map(({ rank }) => rank)).toEqual([1]);
  });

  it("is the order an answer is written from, whatever the scores", () => {
    const [low, high] = [hit("low", 0.01), hit("high", 0.09)];
    const placed = withPlaces([low, high], new Set([high]));
    expect(
      rankAnswerCandidates(placed.hits, placed.exploratoryHits).map(
        ({ unitId }) => unitId,
      ),
    ).toEqual(["low", "high"]);
  });
});
