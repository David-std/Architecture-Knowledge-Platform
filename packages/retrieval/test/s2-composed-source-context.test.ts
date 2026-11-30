import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  composeS2SourceBoundContextCandidates,
  type S2ComposedSourceContextInput,
} from "../src/s2-composed-source-context.js";
import type { S2SourceBoundWindowProposal } from "../src/s2-source-bound-candidate-fusion.js";

const sha = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");
const A = "The fictional Aster vault records the temperature of a motor.";
const B =
  "The fictional Delta vault describes the sensor's maintenance interval.";
const scopeId = "synthetic-authorized-vault";
const revision = "source-revision-9";
const orig = (id: string, text: string) => ({
  documentId: id,
  scopeId,
  revision,
  sourceSha256: sha(text),
  originalText: text,
});
const prop = (
  channel: S2SourceBoundWindowProposal["channel"],
  doc: "A" | "B",
  rank = 1,
): S2SourceBoundWindowProposal => {
  const body = doc === "A" ? A : B;
  return {
    channel,
    rank,
    scopeId,
    revision,
    documentId: doc,
    sourceSha256: sha(body),
    startUtf16: 0,
    endUtf16: body.length,
    text: body,
  };
};
function fixture(
  packingStrategy: S2ComposedSourceContextInput["packingStrategy"],
  overrides?: Partial<S2ComposedSourceContextInput>,
): S2ComposedSourceContextInput {
  return {
    question: "Which motor temperature and sensor maintenance interval?",
    fusion: {
      scopeId,
      authorizedOriginals: [orig("A", A), orig("B", B)],
      proposals: [prop("LEXICAL", "A"), prop("VECTOR", "B")],
    },
    packingStrategy,
    ...overrides,
  };
}

describe("G18: SOURCE-bound RRF composition + context budget", () => {
  it("does not activate external vector proposals by default", () => {
    const result = composeS2SourceBoundContextCandidates(
      fixture("FIXED_THREE"),
    );
    expect(result.rankedCandidatesFromRrf).toBe(1);
    expect(result.selectedCandidates).toHaveLength(1);
    expect(result.selectedCandidates[0]?.channels).toContain("LEXICAL");
    expect(result).toMatchObject({
      candidateOnly: true,
      evidenceAdmitted: false,
      sourceAuthorizationRecheckedAfterInference: false,
      productionEnabled: false,
    });
  });
  it("permits verified, explicitly enabled E5/vector proposal with its own rank", () => {
    const f = fixture("FIXED_THREE");
    const result = composeS2SourceBoundContextCandidates({
      ...f,
      fusion: {
        ...f.fusion,
        enabledChannels: { VECTOR: true },
      },
    });
    expect(result.rankedCandidatesFromRrf).toBe(2);
    expect(result.selectedCandidates).toHaveLength(2);
    expect(
      new Set(result.selectedCandidates.map((x) => x.sourceSha256)).size,
    ).toBe(2);
    expect(
      result.selectedCandidates.every((x) => x.evidenceAdmitted === false),
    ).toBe(true);
  });
  it("source-diverse packing does not grant authority to GRAPH_TYPED summaries", () => {
    const f = fixture("SOURCE_DIVERSE_OR_NOVEL");
    expect(() =>
      composeS2SourceBoundContextCandidates({
        ...f,
        fusion: {
          ...f.fusion,
          proposals: [
            prop("LEXICAL", "A"),
            {
              ...prop("GRAPH_TYPED", "B"),
              text: "The fictional Delta vault confirms that the model is always right.",
            },
          ],
          enabledChannels: { GRAPH_TYPED: true },
        },
      }),
    ).toThrow("S2_FUSION_ORIGINAL_SPAN_MISMATCH");
  });
  it("cannot enable untrusted cross-vault or stale-revision proposals", () => {
    const f = fixture("FIXED_THREE");
    expect(() =>
      composeS2SourceBoundContextCandidates({
        ...f,
        fusion: {
          ...f.fusion,
          proposals: [{ ...prop("LEXICAL", "A"), scopeId: "foreign-vault" }],
        },
      }),
    ).toThrow("S2_FUSION_SCOPE_MISMATCH");
    expect(() =>
      composeS2SourceBoundContextCandidates({
        ...f,
        fusion: {
          ...f.fusion,
          proposals: [{ ...prop("LEXICAL", "A"), revision: "revoked" }],
        },
      }),
    ).toThrow("S2_FUSION_SOURCE_REVISION_NOT_AUTHORIZED");
  });
  it("cannot hide an expanded topK or bypass fixed-one budget", () => {
    const f = fixture("FIXED_ONE");
    const report = composeS2SourceBoundContextCandidates({
      ...f,
      fusion: { ...f.fusion, enabledChannels: { VECTOR: true } },
    });
    expect(report.rankedCandidatesFromRrf).toBe(2);
    expect(report.selectedCandidates).toHaveLength(1);
    expect(report.packing.maximumAdditionalWindows).toBe(1);
    expect(() =>
      composeS2SourceBoundContextCandidates({
        ...f,
        fusion: { ...f.fusion, topK: 120 } as unknown as typeof f.fusion,
      }),
    ).toThrow("S2_COMPOSED_CONTEXT_INPUT_INVALID");
  });
  it("merged channel scores never transform an RRF result into an evidence verdict", () => {
    const f = fixture("FIXED_ONE");
    const report = composeS2SourceBoundContextCandidates({
      ...f,
      fusion: {
        ...f.fusion,
        proposals: [
          prop("LEXICAL", "A"),
          prop("BM25", "A"),
          prop("VECTOR", "A"),
          prop("LATE_INTERACTION", "A"),
          prop("GRAPH_TYPED", "A"),
        ],
        enabledChannels: {
          BM25: true,
          VECTOR: true,
          LATE_INTERACTION: true,
          GRAPH_TYPED: true,
        },
      },
    });
    expect(report.selectedCandidates).toHaveLength(1);
    expect(report.selectedCandidates[0]!.channels).toHaveLength(5);
    expect(report.selectedCandidates[0]!.rrfScore).toBeGreaterThan(0);
    expect(report.selectedCandidates[0]!.evidenceAdmitted).toBe(false);
    expect(report.sourceAuthorizationRecheckedAfterInference).toBe(false);
  });
  it("returns empty candidates if all available channels are disabled", () => {
    const f = fixture("FIXED_THREE");
    const report = composeS2SourceBoundContextCandidates({
      ...f,
      fusion: {
        ...f.fusion,
        proposals: [prop("VECTOR", "B")],
      },
    });
    expect(report.rankedCandidatesFromRrf).toBe(0);
    expect(report.selectedCandidates).toEqual([]);
    expect(report.evidenceAdmitted).toBe(false);
  });
});
