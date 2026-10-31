import { describe, expect, it, vi } from "vitest";
import type { SourcePassageCandidate } from "@akp/contracts";
import type { QueryConditionedEvidenceVerifier } from "@akp/retrieval";
import { observeSourcePassageEvidence } from "../src/source-reader-observations.js";
import { sourceDiscoveryFromCandidates } from "../src/source-passage-candidates.js";

const original = "Rust versions are managed with rustup.";
const source: SourcePassageCandidate = {
  kind: "SOURCE_PASSAGE",
  candidateOnly: true,
  canonicalKnowledge: false,
  trustTier: "MACHINE_EXTRACTED",
  sourceId: "00000000-0000-4000-8000-000000000001",
  sourceArtifactId: "00000000-0000-4000-8000-000000000002",
  vaultId: "00000000-0000-4000-8000-000000000003",
  sourceSha256: "a".repeat(64),
  markdownSha256: "b".repeat(64),
  unitKey: "para-1",
  unitType: "paragraph",
  headingPath: ["Rust tools"],
  structuralOrder: 1,
  body: original,
  bodySha256: "c".repeat(64),
  originalSpanSha256: "d".repeat(64),
  locator: { startChar: 0, endChar: original.length },
  lexicalScore: 1,
};

describe("noncanonical SOURCE Reader observations", () => {
  it("defaults to no verification without the governed Reader", async () => {
    const result = await observeSourcePassageEvidence(
      "Which tool manages Rust versions?",
      [source],
    );
    expect(result).toMatchObject([
      { status: "NOT_CONFIGURED", admitted: false },
    ]);
  });

  it("records a source-bound Reader proposal, never an admitted citation", async () => {
    const verify = vi.fn().mockResolvedValue({
      decision: "SUPPORTS",
      reason: "reader-proposed",
      evidenceSpan: { startOffset: 0, endOffset: original.length },
    });
    const verifier: QueryConditionedEvidenceVerifier = {
      id: "test-source-reader",
      verify,
    };
    const observations = await observeSourcePassageEvidence(
      "Which tool manages Rust versions?",
      [source],
      verifier,
    );
    expect(observations).toMatchObject([
      { status: "READER_PROPOSED_SUPPORT", admitted: false },
    ]);
    const packetRefs = sourceDiscoveryFromCandidates(
      "SEARCHED",
      [source],
      observations,
    );
    expect(packetRefs.readerObservations?.[0]?.admitted).toBe(false);
    expect(JSON.stringify(packetRefs)).not.toContain(original);
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it("reuses the bounded Reader batch instead of serial provider calls", async () => {
    const verify = vi.fn();
    const verifyBatch = vi.fn().mockImplementation(async (inputs) =>
      inputs.map(() => ({
        decision: "SUPPORTS",
        reason: "batch source span",
        evidenceSpan: { startOffset: 0, endOffset: original.length },
      })),
    );
    const verifier: QueryConditionedEvidenceVerifier = {
      id: "bounded-source-batch",
      verify,
      verifyBatch,
    };
    const observations = await observeSourcePassageEvidence(
      "Which tool manages Rust versions?",
      [source, { ...source, unitKey: "para-2" }],
      verifier,
    );
    expect(verifyBatch).toHaveBeenCalledTimes(1);
    expect(verify).not.toHaveBeenCalled();
    expect(observations).toHaveLength(2);
    expect(observations.every((item) => item.admitted === false)).toBe(true);
  });

  it("fails closed when the provider fabricates a non-existent source span", async () => {
    const verifier: QueryConditionedEvidenceVerifier = {
      id: "malformed-reader",
      verify: async () => ({
        decision: "SUPPORTS",
        reason: "invalid span",
        evidenceSpan: {
          startOffset: 0,
          endOffset: original.length + 30,
        },
      }),
    };
    const result = await observeSourcePassageEvidence(
      "Which tool manages Rust versions?",
      [source],
      verifier,
    );
    expect(result[0]).toMatchObject({
      status: "INSUFFICIENT",
      admitted: false,
      reasonCode: "READER_MALFORMED_OR_TIMEOUT",
    });
  });

  it("rejects quantitative SUPPORTS without a source-bound answer value", async () => {
    const verifier: QueryConditionedEvidenceVerifier = {
      id: "count-without-answer",
      verify: async () => ({
        decision: "SUPPORTS",
        reason: "not enough for numeric fact",
        evidenceSpan: { startOffset: 0, endOffset: original.length },
      }),
    };
    const result = await observeSourcePassageEvidence(
      "How many Rust versions are managed?",
      [source],
      verifier,
    );
    expect(result[0]).toMatchObject({
      status: "STRUCTURALLY_REJECTED",
      admitted: false,
      reasonCode: "SOURCE_QUANTITY_UNVERIFIED",
    });
  });
});
