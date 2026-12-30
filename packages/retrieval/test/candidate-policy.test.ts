import { describe, expect, it } from "vitest";

import {
  candidateChannelForRuntimeChannel,
  projectUnitAwareFusionCandidates,
  resolveRetrievalPolicy,
  retrievalCandidatesToRankedChannels,
  runtimeChannelEnabled,
  type RetrievalCandidate,
} from "../src/candidate-policy.js";
import { reciprocalRankFusion } from "../src/rrf.js";

const baseCandidate: RetrievalCandidate = {
  candidateId: "11111111-1111-4111-8111-111111111111",
  channel: "VECTOR",
  rank: 1,
  rawScore: 0.99,
  scopeId: "22222222-2222-4222-8222-222222222222",
  documentId: "11111111-1111-4111-8111-111111111111",
  unitId: "33333333-3333-4333-8333-333333333333",
  revision: "revision-1",
  selectionReason: "vector:cosine",
};

describe("retrieval candidate policy", () => {
  it("keeps advanced channels disabled until a policy explicitly enables them", () => {
    const policy = resolveRetrievalPolicy();
    expect(policy.channels.EXACT).toMatchObject({ enabled: true, weight: 3 });
    expect(policy.channels.GRAPH_TYPED).toMatchObject({
      enabled: true,
      weight: 1.4,
    });
    expect(policy.channels.ENTITY_GRAPH.enabled).toBe(false);
    expect(policy.channels.LATE_INTERACTION.enabled).toBe(false);
    expect(runtimeChannelEnabled(policy, "vector")).toBe(true);
    expect(candidateChannelForRuntimeChannel("context-pack")).toBe(
      "CONTEXT_PACK",
    );
  });

  it("normalizes channel candidates without making raw scores commensurate", () => {
    const policy = resolveRetrievalPolicy();
    const ranked = retrievalCandidatesToRankedChannels(
      [
        baseCandidate,
        {
          ...baseCandidate,
          candidateId: "44444444-4444-4444-8444-444444444444",
          channel: "LEXICAL",
          rank: 1,
          rawScore: 200,
          revision: "revision-2",
          selectionReason: "lexical:bm25",
        },
      ],
      policy,
    );

    expect(ranked).toMatchObject([
      {
        channel: "lexical",
        channelWeight: 1.5,
        items: [
          expect.objectContaining({
            id: "44444444-4444-4444-8444-444444444444",
            rawScore: 200,
            candidateRevision: "revision-2",
          }),
        ],
      },
      {
        channel: "vector",
        channelWeight: 1,
        items: [
          expect.objectContaining({
            id: baseCandidate.candidateId,
            rawScore: 0.99,
            candidateRevision: "revision-1",
          }),
        ],
      },
    ]);
  });

  it("supports unweighted RRF and deterministic per-channel caps", () => {
    const policy = resolveRetrievalPolicy({
      fusion: "RRF",
      maxCandidatesPerChannel: 1,
      channels: {
        VECTOR: { weight: 9 },
      },
    });
    const ranked = retrievalCandidatesToRankedChannels(
      [
        { ...baseCandidate, candidateId: "b", rank: 2 },
        { ...baseCandidate, candidateId: "a", rank: 1 },
      ],
      policy,
    );

    expect(ranked).toHaveLength(1);
    expect(ranked[0]).toMatchObject({
      channel: "vector",
      channelWeight: 1,
      items: [expect.objectContaining({ id: "a", rank: 1 })],
    });
  });

  it("rejects candidates of the retired community and PageRank channels", () => {
    const policy = resolveRetrievalPolicy();
    expect(policy).not.toHaveProperty("graphMode");
    for (const retired of ["COMMUNITY", "GRAPH_PPR"]) {
      expect(policy.channels).not.toHaveProperty(retired);
      expect(() =>
        retrievalCandidatesToRankedChannels(
          [
            {
              ...baseCandidate,
              channel: retired as RetrievalCandidate["channel"],
            },
          ],
          policy,
        ),
      ).toThrow("candidate channel is invalid");
    }
  });

  it("filters policy-disabled channels before fusion", () => {
    const policy = resolveRetrievalPolicy({
      channels: {
        VECTOR: { enabled: false },
        ENTITY_GRAPH: { enabled: true, weight: 0.75 },
      },
    });
    const ranked = retrievalCandidatesToRankedChannels(
      [
        baseCandidate,
        {
          ...baseCandidate,
          candidateId: "entity-graph-node",
          channel: "ENTITY_GRAPH",
          rawScore: 0.42,
          selectionReason: { seed: "policy" },
        },
      ],
      policy,
    );

    expect(ranked).toEqual([
      {
        channel: "entity-graph",
        channelWeight: 0.75,
        items: [
          {
            id: "entity-graph-node",
            rank: 1,
            reason: "entity-graph:structured-reason",
            rawScore: 0.42,
            candidateRevision: "revision-1",
          },
        ],
      },
    ]);
  });

  it("preserves distinct leaf identities and anchors document signals only for a singleton leaf", () => {
    const documentId = baseCandidate.documentId!;
    const documentOnly: RetrievalCandidate = {
      candidateId: documentId,
      channel: "EXACT",
      rank: 1,
      scopeId: baseCandidate.scopeId,
      documentId,
      revision: baseCandidate.revision,
      selectionReason: "exact:external-id",
    };

    const singleton = projectUnitAwareFusionCandidates([
      documentOnly,
      baseCandidate,
    ]);
    const singletonKey = `${documentId}:${baseCandidate.unitId}`;
    expect(singleton.fusionIds).toEqual([singletonKey, singletonKey]);
    expect(
      singleton.candidates.map((candidate) => candidate.candidateId),
    ).toEqual([singletonKey, singletonKey]);
    expect(singleton.targetsByFusionId.get(singletonKey)).toEqual({
      documentId,
      unitId: baseCandidate.unitId,
    });

    const secondUnitId = "44444444-4444-4444-8444-444444444444";
    const ambiguous = projectUnitAwareFusionCandidates([
      documentOnly,
      baseCandidate,
      {
        ...baseCandidate,
        unitId: secondUnitId,
        rank: 2,
      },
    ]);
    expect(ambiguous.fusionIds).toEqual([
      documentId,
      `${documentId}:${baseCandidate.unitId}`,
      `${documentId}:${secondUnitId}`,
    ]);
    expect(ambiguous.targetsByFusionId.get(documentId)).toEqual({
      documentId,
    });
  });

  it("keeps all four conflicting sibling SOURCE units distinct through the actual fusion projection", () => {
    const documentId = baseCandidate.documentId!;
    const siblingUnitIds = [
      "33333333-3333-4333-8333-333333333333",
      "44444444-4444-4444-8444-444444444444",
      "55555555-5555-4555-8555-555555555555",
      "66666666-6666-4666-8666-666666666666",
    ];
    const units: RetrievalCandidate[] = siblingUnitIds.map((unitId, index) => ({
      ...baseCandidate,
      channel: "LEXICAL",
      candidateId: documentId,
      unitId,
      rank: index + 1,
      selectionReason: "lexical:bounded-unit-recall:unit-terms",
    }));
    const projected = projectUnitAwareFusionCandidates([
      {
        candidateId: documentId,
        channel: "EXACT",
        rank: 1,
        scopeId: baseCandidate.scopeId,
        documentId,
        revision: baseCandidate.revision,
        selectionReason: "exact:document",
      },
      ...units,
    ]);
    const expectedIds = siblingUnitIds.map(
      (unitId) => `${documentId}:${unitId}`,
    );
    expect(projected.fusionIds).toEqual([documentId, ...expectedIds]);
    expect(new Set(projected.fusionIds).size).toBe(5);
    for (let index = 0; index < siblingUnitIds.length; index++) {
      expect(projected.targetsByFusionId.get(expectedIds[index]!)).toEqual({
        documentId,
        unitId: siblingUnitIds[index],
      });
    }
    // The document-only exact hit cannot launder an unrelated leaf into an
    // apparently corroborated source because there is no singleton unit.
    expect(projected.targetsByFusionId.get(documentId)).toEqual({ documentId });
    const policy = resolveRetrievalPolicy();
    const ranked = retrievalCandidatesToRankedChannels(
      projected.candidates,
      policy,
    );
    const lexical = ranked.find((channel) => channel.channel === "lexical");
    expect(lexical?.items.map((item) => item.id)).toEqual(expectedIds);
    expect(lexical?.items.map((item) => item.rank)).toEqual([1, 2, 3, 4]);
  });

  it("rejects malformed policy and candidate inputs", () => {
    expect(() =>
      resolveRetrievalPolicy({ maxCandidatesPerChannel: 0 }),
    ).toThrow("maxCandidatesPerChannel");
    expect(() =>
      resolveRetrievalPolicy({
        channels: { VECTOR: { weight: Number.NaN } },
      }),
    ).toThrow("channels.VECTOR.weight");

    const policy = resolveRetrievalPolicy();
    expect(() =>
      retrievalCandidatesToRankedChannels(
        [{ ...baseCandidate, rank: 0 }],
        policy,
      ),
    ).toThrow("candidate rank");
    expect(() =>
      retrievalCandidatesToRankedChannels(
        [{ ...baseCandidate, rawScore: Number.NaN }],
        policy,
      ),
    ).toThrow("rawScore");
  });

  it("gives what has every word a second vote when words are looked for", () => {
    const lexical = (id: string, rank: number, hasEveryWord?: boolean) => ({
      ...baseCandidate,
      candidateId: id,
      documentId: id,
      channel: "LEXICAL" as const,
      rank,
      selectionReason: "lexical:unit-terms",
      ...(hasEveryWord ? { hasEveryWord } : {}),
    });
    const near = (id: string, rank: number) => ({
      ...baseCandidate,
      candidateId: id,
      documentId: id,
      rank,
    });
    const candidates: RetrievalCandidate[] = [
      lexical("complete", 1, true),
      lexical("half", 2),
      near("half", 1),
      near("complete", 40),
    ];
    const channels = retrievalCandidatesToRankedChannels(
      candidates,
      resolveRetrievalPolicy(),
      { everyWordIsAVote: true },
    );
    expect(
      channels.map(({ channel, items }) => [channel, items.length]),
    ).toEqual(
      expect.arrayContaining([
        ["lexical-complete", 1],
        ["lexical", 2],
        ["vector", 2],
      ]),
    );
    expect(reciprocalRankFusion(channels)[0]?.id).toBe("complete");
    const asked = retrievalCandidatesToRankedChannels(
      candidates,
      resolveRetrievalPolicy(),
    );
    expect(asked.map(({ channel }) => channel)).not.toContain(
      "lexical-complete",
    );
  });

  it("lets the place among the words count by the share of the question it has", () => {
    const found = (
      id: string,
      channel: "LEXICAL" | "VECTOR",
      rank: number,
      covered?: number,
    ) => ({
      ...baseCandidate,
      candidateId: id,
      documentId: id,
      channel,
      rank,
      ...(covered === undefined ? {} : { covered }),
    });
    const first = (covered?: number) =>
      reciprocalRankFusion(
        retrievalCandidatesToRankedChannels(
          [
            found("shares a word", "LEXICAL", 1, covered),
            found("shares a word", "VECTOR", 50),
            found("means the same", "VECTOR", 1),
          ],
          resolveRetrievalPolicy(),
        ),
      )[0]?.id;
    // One word of six, as when the documents are in another language.
    expect(first(1 / 6)).toBe("means the same");
    expect(first(0.9)).toBe("shares a word");
    expect(first()).toBe("shares a word");
    expect(() =>
      retrievalCandidatesToRankedChannels(
        [found("x", "LEXICAL", 1, 1.5)],
        resolveRetrievalPolicy(),
      ),
    ).toThrow("covered");
  });
});
