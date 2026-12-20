import { describe, expect, it } from "vitest";
import type { SearchHit } from "@akp/contracts";
import {
  resolveRetrievalPolicy,
  type RetrievalCandidate,
} from "@akp/retrieval";
import {
  channelRetrievalCandidates,
  type CollectedChannelRows,
} from "../src/channel-candidates.js";
import { retrievalStageSnapshot } from "../src/stage-diagnostics.js";
import type { RetrievalTruthGuard } from "../src/truth-guard.js";

const spaceId = "00000000-0000-4000-8000-000000000001";

function emptyRows(): CollectedChannelRows {
  return {
    exact: [],
    lexical: [],
    lexicalChannelSelected: true,
    vector: [],
    vectorGenerationById: new Map(),
    community: [],
    contextPack: [],
    raw: [],
    code: [],
    graph: [],
    ppr: [],
    entityGraph: [],
  };
}

function truthGuard(
  traces: Record<
    string,
    { state: "SUPPORTED" | "DISPUTED"; supportSetId?: string }
  >,
): RetrievalTruthGuard {
  return {
    consistency: "STRICT",
    snapshot: { spaceId, capturedAt: "2026-01-01T00:00:00.000Z", vaults: [] },
    revisionByVault: new Map(),
    filterDerived: async (rows) => [...rows],
    trace: (kind, ref) => traces[`${kind}:${ref}`],
    finalize: async () => {
      throw new Error("not used");
    },
  };
}

describe("channel retrieval candidates", () => {
  it("ranks each channel independently, in channel order", () => {
    const rows = emptyRows();
    rows.exact = [
      { id: "d1", document_revision: "r1", match_reason: "exact:id" },
    ];
    rows.lexical = [
      { id: "d2", unit_id: "u2", document_revision: "r2", score: 0.4 },
      { id: "d1", document_revision: "r1", score: 0.2 },
    ] as CollectedChannelRows["lexical"];
    rows.raw = [{ id: "d3", document_revision: "r3" }];
    const candidates = channelRetrievalCandidates(
      spaceId,
      rows,
      resolveRetrievalPolicy({}),
      truthGuard({}),
    );
    expect(
      candidates.map(
        ({ channel, rank, documentId, unitId, selectionReason }) => ({
          channel,
          rank,
          documentId,
          unitId,
          selectionReason,
        }),
      ),
    ).toEqual([
      {
        channel: "EXACT",
        rank: 1,
        documentId: "d1",
        unitId: undefined,
        selectionReason: "exact:id",
      },
      {
        channel: "LEXICAL",
        rank: 1,
        documentId: "d2",
        unitId: "u2",
        selectionReason: "lexical",
      },
      {
        channel: "LEXICAL",
        rank: 2,
        documentId: "d1",
        unitId: undefined,
        selectionReason: "lexical",
      },
      {
        channel: "RAW",
        rank: 1,
        documentId: "d3",
        unitId: undefined,
        selectionReason: "raw:source-match",
      },
    ]);
  });

  it("drops lexical rows when only the graph channel asked for them", () => {
    const rows = emptyRows();
    rows.lexical = [
      { id: "d1", document_revision: "r1", score: 1 },
    ] as CollectedChannelRows["lexical"];
    rows.lexicalChannelSelected = false;
    expect(
      channelRetrievalCandidates(
        spaceId,
        rows,
        resolveRetrievalPolicy({}),
        truthGuard({}),
      ),
    ).toEqual([]);
  });

  it("carries the truth state recorded for a derived candidate", () => {
    const rows = emptyRows();
    rows.contextPack = [
      { id: "d1", document_revision: "r1" },
      { id: "d2", document_revision: "r2" },
    ];
    const [annotated, plain] = channelRetrievalCandidates(
      spaceId,
      rows,
      resolveRetrievalPolicy({}),
      truthGuard({
        "CONTEXT_FRAGMENT:context-fragment:d1:r1": {
          state: "DISPUTED",
          supportSetId: "set-1",
        },
      }),
    );
    expect(annotated!.trace).toEqual({
      truthState: "DISPUTED",
      supportSetId: "set-1",
    });
    expect(plain!.trace).toBeUndefined();
  });
});

describe("retrieval stage snapshot", () => {
  it("reports only the channel candidates whose fused hit stayed readable", () => {
    const candidate = (documentId: string): RetrievalCandidate => ({
      candidateId: documentId,
      channel: "LEXICAL",
      rank: 1,
      scopeId: spaceId,
      documentId,
      revision: "r",
      selectionReason: "lexical",
    });
    const hit = { documentId: "d1", unitId: undefined } as unknown as SearchHit;
    const snapshot = retrievalStageSnapshot({
      retrievalCandidates: [candidate("d1"), candidate("d2")],
      fusionIds: ["f1", "f2"],
      projectedEntries: [{ fusionId: "f1", hit }],
      projectedHits: [],
      results: [],
      readyHits: [],
      finalResults: [hit],
    });
    expect(snapshot.channelCandidates).toEqual([
      { documentId: "d1", unitId: null },
    ]);
    expect(snapshot.channelCandidateTrace).toEqual([
      {
        documentId: "d1",
        unitId: null,
        channel: "LEXICAL",
        rank: 1,
        rawScore: null,
        selectionReason: "lexical",
      },
    ]);
    expect(snapshot.returned).toEqual([{ documentId: "d1", unitId: null }]);
  });
});
