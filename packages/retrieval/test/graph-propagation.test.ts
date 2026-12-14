import { describe, expect, it } from "vitest";
import { propagateGraphRelevance, type FusedItem } from "../src/index.js";

const item = (id: string, score: number): FusedItem => ({
  id,
  score,
  reasons: ["direct"],
  contributions: [
    { channel: "lexical", rank: 1, channelWeight: 1, reason: "direct" },
  ],
});
const run = (
  fused: FusedItem[],
  paths: Array<[string, string, number]>,
  channelWeight = 1,
) =>
  propagateGraphRelevance({
    fused,
    documentOf: (id) => id.split("#")[0]!,
    documentFusionId: (id) => id,
    channels: [
      {
        channel: "graph",
        weight: channelWeight,
        reason: "graph:bounded-path",
        paths: paths.map(([seedDocumentId, targetDocumentId, graphScore]) => ({
          seedDocumentId,
          targetDocumentId,
          graphScore,
        })),
      },
    ],
  });

describe("propagateGraphRelevance", () => {
  it("lets a hub linked by many weak matches gain only its best path", () => {
    const fused = [
      item("strong", 0.05),
      ...[1, 2, 3, 4].map((n) => item(`weak${n}`, 0.01)),
    ];
    const result = run(fused, [
      ["weak1", "hub", 0.5],
      ["weak2", "hub", 0.5],
      ["weak3", "hub", 0.5],
      ["weak4", "hub", 0.5],
    ]);
    expect(result[0]?.id).toBe("strong");
    expect(result.find((entry) => entry.id === "hub")?.score).toBeCloseTo(
      0.005,
    );
  });

  it("adds a neighbor of a strong match and boosts every unit of a matched document", () => {
    const result = run(
      [item("seed", 0.04), item("doc#u1", 0.015), item("doc#u2", 0.01)],
      [
        ["seed", "doc", 0.5],
        ["seed", "new", 0.25],
      ],
    );
    expect(
      result.map((entry) => [entry.id, Number(entry.score.toFixed(3))]),
    ).toEqual([
      ["seed", 0.04],
      ["doc#u1", 0.035],
      ["doc#u2", 0.03],
      ["new", 0.01],
    ]);
    expect(result[1]?.contributions.map((entry) => entry.channel)).toEqual([
      "lexical",
      "graph",
    ]);
  });

  it("changes nothing without paths, with zero weight, or from an unretrieved seed", () => {
    const fused = [item("a", 0.03), item("b", 0.02)];
    expect(run(fused, [])).toEqual(fused);
    expect(run(fused, [["a", "b", 1]], 0)).toEqual(fused);
    expect(run(fused, [["missing", "b", 1]])).toEqual(fused);
  });

  it("reads direct scores for every channel so relation sources do not compound", () => {
    const result = propagateGraphRelevance({
      fused: [item("seed", 0.04)],
      documentOf: (id) => id,
      documentFusionId: (id) => id,
      channels: [
        {
          channel: "graph",
          weight: 1,
          reason: "graph",
          paths: [
            { seedDocumentId: "seed", targetDocumentId: "a", graphScore: 0.5 },
          ],
        },
        {
          channel: "community",
          weight: 0.5,
          reason: "community",
          paths: [
            { seedDocumentId: "a", targetDocumentId: "b", graphScore: 0.5 },
            { seedDocumentId: "seed", targetDocumentId: "a", graphScore: 0.5 },
          ],
        },
      ],
    });
    expect(
      result.map((entry) => [entry.id, Number(entry.score.toFixed(3))]),
    ).toEqual([
      ["seed", 0.04],
      ["a", 0.03],
    ]);
  });
});
