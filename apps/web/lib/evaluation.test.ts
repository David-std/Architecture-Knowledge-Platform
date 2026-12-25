import { describe, expect, it } from "vitest";
import { placesOf, wasRun, type EvalRun } from "./evaluation";

const run = (metrics: EvalRun["metrics"]): EvalRun => ({
  id: "r",
  vault_id: "v",
  status: "PASSED",
  corpus_revision: "c",
  created_at: "2026-12-24T00:00:00Z",
  metrics,
});

describe("evaluations", () => {
  it("tells one that was made from one that was only asked for", () => {
    expect(wasRun(run({}))).toBe(false);
    expect(wasRun(run({ cases: 3 }))).toBe(true);
  });

  it("says at which place the right document came out", () => {
    const places = placesOf(
      run({
        results: [
          { id: "a", passed: true, metrics: { reciprocalRank: 1 } },
          { id: "b", passed: true, metrics: { reciprocalRank: 1 / 3 } },
          { id: "c", passed: false, metrics: { reciprocalRank: 0 } },
        ],
      }),
    );
    expect([...places]).toEqual([
      ["a", 1],
      ["b", 3],
      ["c", null],
    ]);
    expect(placesOf(undefined).size).toBe(0);
  });
});
