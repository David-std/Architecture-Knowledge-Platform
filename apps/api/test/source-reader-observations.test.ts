import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  SourceReaderObservation,
  type SourcePassageCandidate,
} from "@akp/contracts";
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
  it("binds a distinct original frame without rewriting the retrieved unit", async () => {
    const raw = "😀 Preface.\n" + original + "\nTail.";
    const hash = (text: string) =>
      createHash("sha256").update(text).digest("hex");
    const candidate = {
      ...source,
      sourceSha256: hash(raw),
      bodySha256: hash(original),
    };
    const before = structuredClone(candidate);
    const frame = {
      sourceArtifactId: candidate.sourceArtifactId,
      unitKey: candidate.unitKey,
      sourceSha256: hash(raw),
      originalUtf8Bytes: Buffer.from(raw),
      startUtf16: 0,
      endUtf16: raw.length,
    };
    const verify = vi.fn(async () => ({
      decision: "SUPPORTS" as const,
      reason: "test original",
      evidenceSpan: {
        startOffset: raw.indexOf(original),
        endOffset: raw.indexOf(original) + original.length,
      },
    }));
    const result = await observeSourcePassageEvidence(
      "Which tool manages Rust versions?",
      [candidate],
      { id: "frame-reader", verify },
      [frame],
    );
    expect(verify.mock.calls).toHaveLength(1);
    expect(result[0]).toMatchObject({
      admitted: false,
      status: "READER_PROPOSED_SUPPORT",
      evidenceFrame: {
        kind: "RAW_ORIGINAL",
        sourceSha256: hash(raw),
        windowSha256: hash(raw),
      },
      evidenceSpan: {
        startOffset: raw.indexOf(original),
        endOffset: raw.indexOf(original) + original.length,
      },
    });
    expect(SourceReaderObservation.parse(result[0])).toMatchObject({
      evidenceFrame: { kind: "RAW_ORIGINAL", sourceSha256: hash(raw) },
      admitted: false,
    });
    expect(candidate).toEqual(before);
    for (const invalid of [
      { ...frame, sourceSha256: "0".repeat(64) },
      { ...frame, unitKey: "another-unit" },
      { ...frame, startUtf16: 1 },
      { ...frame, startUtf16: raw.indexOf(original) + 1 },
      { ...frame, endUtf16: raw.length + 1 },
    ]) {
      verify.mockClear();
      const rejected = await observeSourcePassageEvidence(
        "Which tool manages Rust versions?",
        [candidate],
        { id: "frame-reader", verify },
        [invalid],
      );
      expect(rejected[0]).toMatchObject({
        status: "STRUCTURALLY_REJECTED",
        reasonCode: "SOURCE_ORIGINAL_WINDOW_INVALID",
        admitted: false,
      });
      expect(verify).not.toHaveBeenCalled();
    }
  });

  it("refuses a projected SOURCE unit with altered body bytes even if the raw original window is valid", async () => {
    const raw = "Prefix " + original + " Suffix";
    const hash = (text: string) =>
      createHash("sha256").update(text).digest("hex");
    const candidate = {
      ...source,
      sourceSha256: hash(raw),
      body: original + " invented answer",
      bodySha256: hash(original),
    };
    const verifier = { id: "do-not-invoke", verify: vi.fn() };
    const result = await observeSourcePassageEvidence(
      "Which tool manages Rust versions?",
      [candidate],
      verifier,
      [
        {
          sourceArtifactId: candidate.sourceArtifactId,
          unitKey: candidate.unitKey,
          sourceSha256: hash(raw),
          originalUtf8Bytes: Buffer.from(raw),
          startUtf16: 0,
          endUtf16: raw.length,
        },
      ],
    );
    expect(SourceReaderObservation.parse(result[0])).toMatchObject({
      status: "STRUCTURALLY_REJECTED",
      reasonCode: "SOURCE_ORIGINAL_WINDOW_INVALID",
      admitted: false,
    });
    expect(verifier.verify).not.toHaveBeenCalled();
  });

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
