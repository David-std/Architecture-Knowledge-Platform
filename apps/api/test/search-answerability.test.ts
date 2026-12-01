import { describe, expect, it } from "vitest";
import type { SearchHit } from "@akp/contracts";
import {
  assessRetrievalAnswerability,
  retrievalAnswerabilityCandidateKey,
} from "@akp/retrieval";
import {
  internalAnswerabilityCandidateLimit,
  partitionSearchHitsByAnswerability,
  canDeferS2ContextSourceReader,
  registerSearchRoutes,
} from "../src/routes/search.js";

function hit(id: string, unitId?: string): SearchHit {
  return {
    ...(unitId ? { unitId } : {}),
    documentId: id,
    vaultId: "22222222-2222-4222-8222-222222222222",
    document: {
      externalId: `doc-${id.slice(-4)}`,
      path: `docs/${id.slice(-4)}.md`,
      title: "Candidate",
    },
    revision: "revision-1",
    title: "Candidate",
    type: "concept",
    trust: "HUMAN_REVIEWED",
    lifecycle: "ACTIVE",
    refreshStatus: "CURRENT",
    score: 1,
    reasons: ["test"],
    excerpt: "Authorized candidate.",
    citations: [],
  };
}

describe("S2 Context Reader deferral guard", () => {
  const authorized = {
    requested: true,
    evaluatorAuthorized: true,
    shadow: true,
    nativeWriter: true,
    compact: true,
  };
  const source = { mode: "SOURCE_BACKED", includeSourceCandidates: true };
  it("requires explicit SOURCE mode, candidate intent and all independent native Writer controls", () => {
    expect(canDeferS2ContextSourceReader(source, authorized)).toBe(true);
    expect(
      canDeferS2ContextSourceReader(
        { mode: "COMPILED_ONLY", includeSourceCandidates: true },
        authorized,
      ),
    ).toBe(false);
    expect(
      canDeferS2ContextSourceReader(
        { mode: "SOURCE_BACKED", includeSourceCandidates: false },
        authorized,
      ),
    ).toBe(false);
    expect(
      canDeferS2ContextSourceReader(
        { mode: "RAW_ONLY", includeSourceCandidates: true },
        authorized,
      ),
    ).toBe(false);
    for (const missing of [
      "requested",
      "evaluatorAuthorized",
      "shadow",
      "nativeWriter",
      "compact",
    ] as const) {
      expect(
        canDeferS2ContextSourceReader(source, {
          ...authorized,
          [missing]: false,
        }),
      ).toBe(false);
    }
  });
});

describe("search answerability presentation", () => {
  it("keeps an internal answerability pool wider than presentation limits", () => {
    expect(internalAnswerabilityCandidateLimit(1)).toBe(64);
    expect(internalAnswerabilityCandidateLimit(10)).toBe(64);
    expect(internalAnswerabilityCandidateLimit(20)).toBe(80);
    expect(internalAnswerabilityCandidateLimit(100)).toBe(200);
  });

  it("moves unsupported candidates to exploratoryHits without treating them as evidence", () => {
    const candidate = hit("11111111-1111-4111-8111-111111111111");
    expect(partitionSearchHitsByAnswerability([candidate], [])).toEqual({
      hits: [],
      exploratoryHits: [candidate],
      retrievalOutcome: "EXPLORATORY_ONLY",
    });
  });

  it("keeps only passage-supported candidates in hits", () => {
    const supported = hit("11111111-1111-4111-8111-111111111112");
    const exploratory = hit("11111111-1111-4111-8111-111111111113");
    expect(
      partitionSearchHitsByAnswerability(
        [supported, exploratory],
        [retrievalAnswerabilityCandidateKey(supported)],
      ),
    ).toEqual({
      hits: [supported],
      exploratoryHits: [exploratory],
      retrievalOutcome: "SUPPORTED",
    });
  });

  it("does not let a supported unit admit an unsupported sibling from the same document", () => {
    const documentId = "11111111-1111-4111-8111-111111111114";
    const supported = hit(documentId, "22222222-2222-4222-8222-222222222221");
    const sibling = hit(documentId, "22222222-2222-4222-8222-222222222222");

    expect(
      partitionSearchHitsByAnswerability(
        [supported, sibling],
        [retrievalAnswerabilityCandidateKey(supported)],
      ),
    ).toEqual({
      hits: [supported],
      exploratoryHits: [sibling],
      retrievalOutcome: "SUPPORTED",
    });
  });

  it("presents the condition-bearing unit and leaves a topical definition exploratory", () => {
    const documentId = "11111111-1111-4111-8111-111111111115";
    const definition: SearchHit = {
      ...hit(documentId, "22222222-2222-4222-8222-222222222223"),
      excerpt:
        "Periodic checksum validation recomputes digests to detect accidental data corruption during storage.",
      fusionContributions: [
        {
          channel: "exact",
          rank: 1,
          channelWeight: 1,
          reason: "exact:test",
        },
        {
          channel: "vector",
          rank: 1,
          channelWeight: 1,
          rawScore: 0.91,
          reason: "vector:test",
        },
      ],
    };
    const condition: SearchHit = {
      ...hit(documentId, "22222222-2222-4222-8222-222222222224"),
      excerpt:
        "Periodic checksum validation is a poor fit for battery-constrained sensors because repeated digest computation drains limited power.",
      fusionContributions: [
        {
          channel: "vector",
          rank: 2,
          channelWeight: 1,
          rawScore: 0.89,
          reason: "vector:test",
        },
      ],
    };
    const candidates = [definition, condition];
    const assessment = assessRetrievalAnswerability(
      candidates,
      "When should periodic checksum validation be avoided on battery-constrained sensors?",
    );

    expect(
      partitionSearchHitsByAnswerability(
        candidates,
        assessment.supportedCandidateKeys,
      ),
    ).toEqual({
      hits: [condition],
      exploratoryHits: [definition],
      retrievalOutcome: "SUPPORTED",
    });
  });

  it("distinguishes a true empty retrieval from an answerability rejection", () => {
    expect(partitionSearchHitsByAnswerability([], [])).toEqual({
      hits: [],
      exploratoryHits: [],
      retrievalOutcome: "NO_CANDIDATES",
    });
  });
});

it("keeps hidden source assertions exploratory at the search presentation boundary", () => {
  const candidate: SearchHit = {
    ...hit("11111111-1111-4111-8111-111111111116"),
    title: "Integration",
    type: "claim",
    excerpt: "<!-- ALFA can call BETA. -->",
    fusionContributions: [
      { channel: "exact", rank: 1, channelWeight: 1, reason: "fixture" },
    ],
  };
  const assessment = assessRetrievalAnswerability(
    [candidate],
    "Can ALFA call BETA?",
  );
  expect(
    partitionSearchHitsByAnswerability(
      [candidate],
      assessment.supportedCandidateKeys,
    ),
  ).toEqual({
    hits: [],
    exploratoryHits: [candidate],
    retrievalOutcome: "EXPLORATORY_ONLY",
  });
});

describe("layered admission wiring", () => {
  it("refuses LAYERED mode without its admission pipeline", () => {
    expect(() =>
      registerSearchRoutes({} as never, {} as never, {
        evidenceVerifierMode: "LAYERED",
      }),
    ).toThrow(/LAYERED evidence admission requires/);
  });
});
