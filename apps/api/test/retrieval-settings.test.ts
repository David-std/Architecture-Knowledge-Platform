import { describe, expect, it } from "vitest";
import {
  reciprocalRankFusion,
  resolveRetrievalPolicy,
  retrievalCandidatesToRankedChannels,
  type RetrievalCandidate,
} from "@akp/retrieval";
import {
  adaptiveHybridAlpha,
  effectiveHybridFusion,
  embeddingChoiceChanged,
  hybridRetrievalPolicy,
  mergeRetrievalPolicy,
  vaultRetrievalDefaults,
} from "../src/routes/retrieval-settings.js";

function candidate(
  candidateId: string,
  channel: RetrievalCandidate["channel"],
  rank: number,
): RetrievalCandidate {
  return {
    candidateId,
    channel,
    rank,
    scopeId: "vault",
    documentId: candidateId,
    revision: "r1",
    selectionReason: `${channel.toLowerCase()}:test`,
  };
}

// One document only the exact-word channel finds first, one only the meaning
// channel finds first: the hybrid weight decides which one leads.
const candidates = [
  candidate("exact-words", "LEXICAL", 1),
  candidate("same-meaning", "LEXICAL", 2),
  candidate("same-meaning", "VECTOR", 1),
  candidate("exact-words", "VECTOR", 2),
];

function leader(weights: { lexical: number; vector: number }): string {
  const policy = resolveRetrievalPolicy(
    hybridRetrievalPolicy({ hybrid: { weights } }) ?? {},
  );
  const fused = reciprocalRankFusion(
    retrievalCandidatesToRankedChannels(candidates, policy),
  );
  return fused[0]!.id;
}

describe("knowledge base hybrid settings", () => {
  it("lets the lexical/vector balance decide between exact words and meaning", () => {
    expect(leader({ lexical: 2, vector: 1 })).toBe("exact-words");
    expect(leader({ lexical: 1, vector: 2 })).toBe("same-meaning");
  });

  it("ignores weights when the knowledge base asks for plain RRF", () => {
    const policy = resolveRetrievalPolicy(
      hybridRetrievalPolicy({
        hybrid: { fusion: "RRF", weights: { lexical: 9, vector: 0.1 } },
      }) ?? {},
    );
    const channels = retrievalCandidatesToRankedChannels(candidates, policy);
    expect(channels.map((channel) => channel.channelWeight)).toEqual([1, 1]);
  });

  it("applies a knowledge base's document length prior, default 0.2", () => {
    expect(resolveRetrievalPolicy({}).documentLengthPrior).toBe(0.2);
    expect(
      resolveRetrievalPolicy(
        hybridRetrievalPolicy({ hybrid: { documentLengthPrior: 0 } }) ?? {},
      ).documentLengthPrior,
    ).toBe(0);
  });

  it("returns no policy when the knowledge base sets nothing", () => {
    expect(hybridRetrievalPolicy({})).toBeUndefined();
    expect(effectiveHybridFusion(undefined)).toEqual({
      fusion: "WEIGHTED_RRF",
      weights: { exact: 3, lexical: 1.5, vector: 1, graph: 1.4 },
    });
  });

  it("reports the weights a retrieval ran with, defaults filled in", () => {
    expect(
      effectiveHybridFusion(
        hybridRetrievalPolicy({ hybrid: { weights: { vector: 2.5 } } }),
      ),
    ).toEqual({
      fusion: "WEIGHTED_RRF",
      weights: { exact: 3, lexical: 1.5, vector: 2.5, graph: 1.4 },
    });
  });

  it("keeps the knowledge base weights under a plan step's own channel", () => {
    const merged = mergeRetrievalPolicy(
      hybridRetrievalPolicy({ hybrid: { weights: { lexical: 0.5 } } }),
      {
        graphMode: "ASSOCIATIVE",
        channels: { GRAPH_PPR: { enabled: true, weight: 1.1 } },
      },
    );
    const policy = resolveRetrievalPolicy(merged);
    expect(policy.channels.LEXICAL.weight).toBe(0.5);
    expect(policy.channels.GRAPH_PPR).toEqual({ enabled: true, weight: 1.1 });
    expect(policy.graphMode).toBe("ASSOCIATIVE");
  });
  it("leaves weights alone unless adaptive alpha is switched on", () => {
    const question = "What does alarm AL-305 on oven H2 mean?";
    expect(
      hybridRetrievalPolicy({ hybrid: { weights: { lexical: 2 } } }, question),
    ).toEqual({ channels: { LEXICAL: { weight: 2 } } });
    expect(adaptiveHybridAlpha({ hybrid: {} }, question)).toBeUndefined();
  });

  it("scales exact and lexical against vector per question, from the base weights", () => {
    const settings = {
      hybrid: { adaptiveAlpha: true, weights: { vector: 2 } },
    } as const;
    const identifier = resolveRetrievalPolicy(
      hybridRetrievalPolicy(
        settings,
        "What does alarm AL-305 on oven H2 mean?",
      ),
    );
    expect(identifier.channels.EXACT.weight).toBe(6);
    expect(identifier.channels.LEXICAL.weight).toBe(3);
    expect(identifier.channels.VECTOR.weight).toBe(1);
    expect(identifier.channels.GRAPH_TYPED.weight).toBe(1.4);

    const neutral = resolveRetrievalPolicy(
      hybridRetrievalPolicy(settings, "When does the library open?"),
    );
    expect(neutral.channels.LEXICAL.weight).toBe(1.5);
    expect(neutral.channels.VECTOR.weight).toBe(2);
  });

  it("lets the question decide between exact words and meaning", () => {
    const leaderFor = (question: string) => {
      const policy = resolveRetrievalPolicy(
        hybridRetrievalPolicy(
          {
            hybrid: { adaptiveAlpha: true, weights: { lexical: 1, vector: 1 } },
          },
          question,
        ),
      );
      return reciprocalRankFusion(
        retrievalCandidatesToRankedChannels(candidates, policy),
      )[0]!.id;
    };
    expect(leaderFor("Which shelf holds SKU 88-410-B?")).toBe("exact-words");
    expect(
      leaderFor(
        "If I keep a novel two weeks too long, how much will I end up paying?",
      ),
    ).toBe("same-meaning");
  });

  it("reports the alpha it applied and does nothing under plain RRF", () => {
    const settings = { hybrid: { adaptiveAlpha: true } };
    const question = "Which shelf holds SKU 88-410-B?";
    const alpha = adaptiveHybridAlpha(settings, question)!;
    expect(
      effectiveHybridFusion(
        hybridRetrievalPolicy(settings, question),
        alpha.alpha,
      ),
    ).toEqual({
      fusion: "WEIGHTED_RRF",
      alpha: 0.2,
      weights: { exact: 6, lexical: 3, vector: 0.5, graph: 1.4 },
    });
    expect(
      adaptiveHybridAlpha(
        { hybrid: { adaptiveAlpha: true, fusion: "RRF" } },
        question,
      ),
    ).toBeUndefined();
    expect(
      hybridRetrievalPolicy(
        { hybrid: { adaptiveAlpha: true, fusion: "RRF" } },
        question,
      ),
    ).toEqual({ fusion: "RRF" });
  });
});

describe("embeddingChoiceChanged", () => {
  const own = {
    embedding: {
      providerKind: "OLLAMA_LOCAL" as const,
      model: "bge-m3:latest",
      modelDigest: "a".repeat(64),
      baseUrl: "http://127.0.0.1:11434" as const,
      dimensions: 1024,
    },
  };
  it("asks for a re-index only when the model really changes", () => {
    expect(
      embeddingChoiceChanged(
        {},
        { embedding: { providerKind: "DEPLOYMENT_DEFAULT" } },
      ),
    ).toBe(false);
    expect(embeddingChoiceChanged(own, own)).toBe(false);
    expect(embeddingChoiceChanged({}, own)).toBe(true);
    expect(embeddingChoiceChanged(own, {})).toBe(true);
  });
});

describe("vaultRetrievalDefaults", () => {
  const reranker = {} as Parameters<
    typeof vaultRetrievalDefaults
  >[2]["crossEncoderReranker"];
  const query = {
    query: "how do I rotate keys",
    lexicalRankingRequested: false,
  };

  it("contributes nothing for a knowledge base without settings", () => {
    const defaults = vaultRetrievalDefaults({}, query, {});
    expect(defaults.ranking).toEqual({});
    expect(defaults.reranker).toEqual({});
    expect(defaults.rerankEnabled).toBe(false);
  });

  it("applies the stored lexical ranking unless the request sets its own", () => {
    expect(
      vaultRetrievalDefaults({ lexicalRanking: "BM25" }, query, {}).ranking,
    ).toEqual({ lexicalBm25: true });
    expect(
      vaultRetrievalDefaults({ lexicalRanking: "ALL_TERMS" }, query, {})
        .ranking,
    ).toEqual({ lexicalBm25: false });
    expect(
      vaultRetrievalDefaults(
        { lexicalRanking: "BM25" },
        { ...query, lexicalRankingRequested: true },
        {},
      ).ranking,
    ).toEqual({});
  });

  it("uses the deployed reranker unless the knowledge base turns it off", () => {
    const on = vaultRetrievalDefaults({ rerank: { candidates: 12 } }, query, {
      crossEncoderReranker: reranker,
      crossEncoderRerankMaxCandidates: 30,
    });
    expect(on.rerankEnabled).toBe(true);
    expect(on.reranker).toEqual({
      crossEncoderReranker: reranker,
      crossEncoderRerankMaxCandidates: 12,
    });
    const deploymentCount = vaultRetrievalDefaults({}, query, {
      crossEncoderReranker: reranker,
      crossEncoderRerankMaxCandidates: 30,
    });
    expect(deploymentCount.reranker.crossEncoderRerankMaxCandidates).toBe(30);
    const off = vaultRetrievalDefaults({ rerank: { enabled: false } }, query, {
      crossEncoderReranker: reranker,
    });
    expect(off.rerankEnabled).toBe(false);
    expect(off.reranker).toEqual({});
  });
});
