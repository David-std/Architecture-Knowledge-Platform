import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  ContextRequest,
  SearchRequest,
  SearchWithSourceCandidatesRequest,
} from "@akp/contracts";
import type { RetrievalCandidate } from "@akp/retrieval";
import { restrictCandidatesToDocuments } from "../src/retrieval/query-knowledge.js";

const base = {
  query: "retention",
  spaceId: randomUUID(),
  vaultId: randomUUID(),
};

describe("decided kinds search facet", () => {
  it("is an optional Search field of one to twelve kinds", () => {
    expect(
      SearchWithSourceCandidatesRequest.parse(base).decidedKinds,
    ).toBeUndefined();
    expect(
      SearchWithSourceCandidatesRequest.parse({
        ...base,
        decidedKinds: [" runbook ", "decision"],
      }).decidedKinds,
    ).toEqual(["runbook", "decision"]);
    for (const decidedKinds of [
      [],
      [""],
      Array.from({ length: 13 }, (_, index) => `kind-${index}`),
      ["x".repeat(121)],
    ])
      expect(
        SearchWithSourceCandidatesRequest.safeParse({ ...base, decidedKinds })
          .success,
      ).toBe(false);
  });

  it("is not part of the shared request that Context and federation reuse", () => {
    expect("decidedKinds" in SearchRequest.shape).toBe(false);
    expect(
      "decidedKinds" in ContextRequest.parse({ ...base, decidedKinds: ["x"] }),
    ).toBe(false);
  });

  it("keeps only channel candidates of the matching documents", () => {
    const candidate = (
      candidateId: string,
      documentId?: string,
    ): RetrievalCandidate => ({
      candidateId,
      channel: "LEXICAL",
      rank: 1,
      scopeId: base.spaceId,
      ...(documentId ? { documentId } : {}),
      revision: "r1",
      selectionReason: "test",
    });
    const kept = candidate("unit-a", "doc-a");
    const byCandidateId = candidate("doc-b");
    const dropped = candidate("unit-c", "doc-c");
    expect(
      restrictCandidatesToDocuments(
        [kept, byCandidateId, dropped],
        new Set(["doc-a", "doc-b"]),
      ),
    ).toEqual([kept, byCandidateId]);
    expect(restrictCandidatesToDocuments([kept], new Set())).toEqual([]);
  });
});
