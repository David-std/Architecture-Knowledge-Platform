import { describe, expect, it } from "vitest";
import {
  reciprocalRankFusion,
  resolveRetrievalPolicy,
  retrievalCandidatesToRankedChannels,
  type RetrievalCandidate,
} from "@akp/retrieval";
import {
  effectiveHybridFusion,
  hybridRetrievalPolicy,
  mergeRetrievalPolicy,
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
});
