import { expect, it, vi } from "vitest";
import { inBatches } from "../src/pair-batches.js";

it("runs those alike together and gives each result to its passage", async () => {
  const run = vi.fn(async (batch: readonly string[]) =>
    batch.map((one) => one.length),
  );
  expect(await inBatches(["aaaa", "a", "aaa", "aa"], 2, run)).toEqual([
    4, 1, 3, 2,
  ]);
  expect(run.mock.calls).toEqual([[["a", "aa"]], [["aaa", "aaaa"]]]);
  expect(await inBatches([], 2, run)).toEqual([]);
});

it("does not give a result to a passage that has none", async () => {
  await expect(inBatches(["a", "b"], 2, async () => [1])).rejects.toThrow(
    "MODEL_BATCH_INCOMPLETE",
  );
});
