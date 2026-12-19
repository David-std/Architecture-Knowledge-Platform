import { describe, expect, it } from "vitest";
import { applyDocumentLengthPrior, type FusedItem } from "../src/index.js";

const item = (id: string, score: number): FusedItem => ({
  id,
  score,
  reasons: [],
  contributions: [],
});
const run = (
  fused: FusedItem[],
  counts: Record<string, number>,
  strength = 0.5,
) =>
  applyDocumentLengthPrior({
    fused,
    documentOf: (id) => id.split("#")[0]!,
    unitCounts: new Map(Object.entries(counts)),
    strength,
  });

describe("applyDocumentLengthPrior", () => {
  it("lowers a document with far more units than the median candidate", () => {
    const result = run(
      [item("ledger#u9", 0.031), item("guide#u2", 0.03), item("note#u1", 0.02)],
      { ledger: 1800, guide: 40, note: 30 },
    );
    expect(result.map((entry) => entry.id)).toEqual([
      "guide#u2",
      "note#u1",
      "ledger#u9",
    ]);
    expect(result[2]?.score).toBeCloseTo(
      0.031 / (1 + 0.5 * Math.log(1800 / 40)),
    );
  });

  it("leaves documents at or below the median and unknown counts unchanged", () => {
    const fused = [item("a", 0.03), item("b", 0.02), item("c", 0.01)];
    expect(run(fused, { a: 10, b: 10 })).toEqual(fused);
    expect(run(fused, { a: 5000, b: 10, c: 10 }, 0)).toEqual(fused);
  });
});
