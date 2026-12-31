import { describe, expect, it } from "vitest";
import type { SearchHit } from "@akp/contracts";
import {
  BOUNDED_CROSS_ENCODER_RERANKER,
  rerankBoundedHitsWithCrossEncoder,
} from "../src/bounded-cross-encoder-rerank.js";

const doc = "11111111-1111-4111-8111-111111111111";
function hit(id: number): SearchHit {
  return {
    documentId: doc,
    unitId: `00000000-0000-4000-8000-00000000000${id}`,
    vaultId: "22222222-2222-4222-8222-222222222222",
    revision: "revision-1",
    title: "Technical source",
    excerpt: `Evidence passage ${id}`,
    score: 1 / id,
    reasons: ["lexical:unit-recall"],
    warnings: ["UNTRUSTED_RETRIEVED_CONTENT"],
    citations: [],
  } as unknown as SearchHit;
}
describe("bounded live candidate-only BGE reranking", () => {
  it("reorders top four only, leaves all remaining hits, fused scores and original identities untouched", async () => {
    const original = [hit(1), hit(2), hit(3), hit(4), hit(5)];
    let supplied: string[] = [];
    const result = await rerankBoundedHitsWithCrossEncoder(
      "Who approved the document?",
      original,
      {
        scoreMany: async (_query, passages) => {
          supplied = [...passages];
          return [0.1, 0.99, 0.7, 0.4];
        },
      },
      4,
    );
    expect(supplied).toEqual(
      original.slice(0, 4).map((item) => `${item.title}. ${item.excerpt}`),
    );
    expect(result.hits.map((item) => item.unitId)).toEqual([
      original[1]!.unitId,
      original[2]!.unitId,
      original[3]!.unitId,
      original[0]!.unitId,
      original[4]!.unitId,
    ]);
    expect(
      result.hits.find((item) => item.unitId === original[1]!.unitId)?.score,
    ).toBe(original[1]!.score);
    expect(result.hits[0]?.rerankTrace).toMatchObject({
      reranker: BOUNDED_CROSS_ENCODER_RERANKER,
      preRank: 2,
      postRank: 1,
    });
    expect(original[0]?.rerankTrace).toBeUndefined();
    expect(result.hits[4]).toBe(original[4]);
  });
  it("reads each passage with the end of what comes before it, and shows it as it was", async () => {
    let supplied: string[] = [];
    const result = await rerankBoundedHitsWithCrossEncoder(
      "Who approved the document?",
      [hit(1), hit(2)],
      {
        scoreMany: async (_query, passages) => {
          supplied = [...passages];
          return [0.2, 0.9];
        },
      },
      2,
      [],
      new Map([
        [
          hit(2).unitId!,
          `${"far away ".repeat(80)}<!-- a mark --> The board met.`,
        ],
      ]),
    );
    expect(supplied[0]).toBe("Technical source. Evidence passage 1");
    expect(supplied[1]).toMatch(
      /^Technical source\. (?:far|away) .*The board met\. Evidence passage 2$/u,
    );
    expect(supplied[1]).not.toContain("a mark");
    expect(supplied[1]!.length).toBeLessThan(400);
    expect(result.hits[0]?.excerpt).toBe("Evidence passage 2");
  });
  it("does not admit, filter or score by entailment: contradictory excerpts are retained", async () => {
    const hits = [hit(1), hit(2)];
    const result = await rerankBoundedHitsWithCrossEncoder(
      "Did Lira approve?",
      hits,
      { scoreMany: async () => [0.999, 0.998] },
    );
    expect(result.hits).toHaveLength(2);
    expect(result.hits.map((item) => item.score)).toEqual([1, 0.5]);
    expect(
      result.hits.every((item) =>
        item.warnings.includes("UNTRUSTED_RETRIEVED_CONTENT"),
      ),
    ).toBe(true);
  });
  it("preserves candidate order and records bounded failure without throwing on model outage", async () => {
    const hits = [hit(1), hit(2)];
    const result = await rerankBoundedHitsWithCrossEncoder("test", hits, {
      scoreMany: async () => {
        throw Error("MODEL_OFFLINE");
      },
    });
    expect(result.warning).toBe("RERANKER_FALLBACK:PROVIDER_ERROR");
    expect(result.hits.map((item) => item.unitId)).toEqual(
      hits.map((item) => item.unitId),
    );
    expect(result.hits[0]?.warnings).toContain(
      "RERANKER_FALLBACK:PROVIDER_ERROR",
    );
  });
  it.each([
    [NaN, 0.8],
    [2, 0.8],
    [-0.1, 0.8],
  ] as number[][])(
    "rejects invalid BGE relevance rather than using it as truth",
    async (a, b) => {
      const result = await rerankBoundedHitsWithCrossEncoder(
        "test",
        [hit(1), hit(2)],
        { scoreMany: async () => [a!, b!] },
      );
      expect(result.warning).toBe("RERANKER_FALLBACK:INVALID_SCORE");
    },
  );
  it("rejects candidate ID collisions before invoking the scorer", async () => {
    await expect(
      rerankBoundedHitsWithCrossEncoder("test", [hit(1), hit(1)], {
        scoreMany: async () => {
          throw Error("SHOULD_NOT_BE_CALLED");
        },
      }),
    ).rejects.toThrow("RERANK_DUPLICATE_CANDIDATE_ID");
  });
  it("rejects unbounded candidate budgets without invoking the model", async () => {
    await expect(
      rerankBoundedHitsWithCrossEncoder(
        "test",
        [hit(1)],
        { scoreMany: async () => [1] },
        101,
      ),
    ).rejects.toThrow("BGE_RERANK_CANDIDATE_BOUND_INVALID");
  });
  it("truncates model input and handles empty candidate pools without inference", async () => {
    const h = { ...hit(1), excerpt: "abc ".repeat(1000) };
    const result = await rerankBoundedHitsWithCrossEncoder("test", [h], {
      scoreMany: async (_q, passages) => {
        expect(passages[0]!.length).toBeLessThan(2_600);
        return [0.4];
      },
    });
    expect(result.hits).toHaveLength(1);
    expect(
      (
        await rerankBoundedHitsWithCrossEncoder("test", [], {
          scoreMany: async () => {
            throw Error("UNEXPECTED");
          },
        })
      ).hits,
    ).toEqual([]);
  });
  it("reads each passage once, with the question in its language", async () => {
    const say = (id: number, excerpt: string) => ({
      ...hit(id),
      title: "",
      excerpt,
    });
    const hits = [
      say(1, "The document was approved by the whole committee yesterday."),
      say(2, "El documento lo aprobó ayer todo el comité de la empresa."),
      say(3, "42"),
    ];
    const asked: Array<[string, number]> = [];
    const result = await rerankBoundedHitsWithCrossEncoder(
      "¿Quién aprobó el documento?",
      hits,
      {
        scoreMany: async (query, passages) => {
          asked.push([query, passages.length]);
          return passages.map((one) => (one.includes("aprobó") ? 0.9 : 0.1));
        },
      },
      3,
      ["Who approved the document?"],
    );
    expect(asked).toEqual([
      ["¿Quién aprobó el documento?", 2],
      ["Who approved the document?", 1],
    ]);
    expect(result.hits[0]!.unitId).toBe(hits[1]!.unitId);
  }, 60_000);
  it("lets the order found stand where all are read alike", async () => {
    const hits = [hit(1), hit(2), hit(3)];
    const ranked = async (scores: number[]) =>
      (
        await rerankBoundedHitsWithCrossEncoder("test", hits, {
          scoreMany: async () => scores,
        })
      ).hits.map((item) => hits.findIndex((h) => h.unitId === item.unitId) + 1);
    expect(await ranked([0.5, 0.52, 0.55])).toEqual([1, 2, 3]);
    expect(await ranked([0.5, 0.52, 0.99])).toEqual([3, 1, 2]);
    // Neither a certain yes nor a certain no breaks it.
    expect(await ranked([0, 1, 1])).toEqual([2, 3, 1]);
  });
  it("leaves in its place what was asked for by its name", async () => {
    const named = {
      ...hit(1),
      document: { path: "rules/retry.md", title: "Retries" },
      fusionContributions: [{ channel: "exact" }],
    } as unknown as SearchHit;
    const result = await rerankBoundedHitsWithCrossEncoder(
      "rules/retry.md",
      [named, hit(2), hit(3)],
      {
        scoreMany: async (_query, passages) => {
          expect(passages).toHaveLength(2);
          return [0.1, 0.9];
        },
      },
    );
    expect(result.hits.map((item) => item.unitId)).toEqual(
      [named, hit(3), hit(2)].map((item) => item.unitId),
    );
  });
});
