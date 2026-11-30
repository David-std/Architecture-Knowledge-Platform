import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { observeS2NativeSourceLexicalShadow } from "../src/s2-source-native-lexical-shadow.js";

const sha = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");
const source =
  "Fictional North Observatory maintains solar panels.\n".repeat(30) +
  "The original North Observatory calibrates solar sensors every five days.";

function fixture(text = source) {
  const first = "Fictional North Observatory maintains solar panels.\n";
  return {
    caseSha256: sha("synthetic-case"),
    question: "When does North Observatory calibrate solar sensors?",
    sources: [
      {
        vaultId: "vault:synthetic",
        sourceId: "synthetic-source",
        artifactRevision: "revision-one",
        sourceSha256: sha(text),
        originalText: text,
        existingStartUtf16: 0,
        existingEndUtf16: first.length,
        existingText: first,
      },
    ],
  };
}

describe("S2 private native SOURCE shadow observation", () => {
  it("produces original-bound, metadata-only diagnostics", () => {
    const result = observeS2NativeSourceLexicalShadow(fixture());
    expect(result).toMatchObject({
      schemaVersion: "akp.s2.source-native-lexical-shadow.v1",
      verifiedSourceReferences: 1,
      sourceWindowCandidateCount: 1,
      originalOnly: true,
      candidateOnly: true,
      humanClaimGoldVerified: false,
      productionAdmission: false,
      releaseGateAccepted: false,
    });
    expect(result.selectedDistinctTerms).toBeGreaterThanOrEqual(2);
    expect(result.selectedCandidateSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(JSON.stringify(result)).not.toContain("calibrates");
    expect(JSON.stringify(result)).not.toContain("solar panels");
    expect(JSON.stringify(result)).not.toContain("synthetic-source");
  });
  it("is deterministic without using human labels or a generator", () => {
    const a = observeS2NativeSourceLexicalShadow(fixture());
    const b = observeS2NativeSourceLexicalShadow(fixture());
    expect(a).toEqual(b);
  });
  it("deduplicates repeated projections of one original and excludes all admitted windows", () => {
    const f = fixture();
    const repeated = observeS2NativeSourceLexicalShadow({
      ...f,
      sources: [f.sources[0]!, f.sources[0]!],
    });
    expect(repeated.verifiedSourceReferences).toBe(2);
    expect(repeated.sourceWindowCandidateCount).toBe(1);
    expect(repeated.selectedCandidateSha256).toBe(
      observeS2NativeSourceLexicalShadow(f).selectedCandidateSha256,
    );
  });
  it("fails closed on conflicting copies of a supposedly identical original", () => {
    const f = fixture();
    expect(() =>
      observeS2NativeSourceLexicalShadow({
        ...f,
        sources: [
          f.sources[0]!,
          {
            ...f.sources[0]!,
            originalText: source + " tampered",
          },
        ],
      }),
    ).toThrow("S2_NATIVE_SHADOW_DUPLICATE_SOURCE_DRIFT");
  });
  it("rejects unauthorized or rewritten source bytes by SHA", () => {
    const initial = fixture();
    expect(() =>
      observeS2NativeSourceLexicalShadow({
        ...initial,
        sources: [
          { ...initial.sources[0]!, originalText: source + " modified" },
        ],
      }),
    ).toThrow("S2_NATIVE_SOURCE_CUSTODY_MISMATCH");
  });
  it("rejects tampered prior source text and invalid Unicode offsets", () => {
    const initial = fixture();
    expect(() =>
      observeS2NativeSourceLexicalShadow({
        ...initial,
        sources: [{ ...initial.sources[0]!, existingText: "forged" }],
      }),
    ).toThrow("S2_NATIVE_EXISTING_SOURCE_TEXT_MISMATCH");
    const unicode = "🛰 observatory solar record. ".repeat(80);
    const x = fixture(unicode);
    expect(() =>
      observeS2NativeSourceLexicalShadow({
        ...x,
        sources: [
          {
            ...x.sources[0]!,
            existingStartUtf16: 1,
            existingEndUtf16: 20,
            existingText: unicode.slice(1, 20),
          },
        ],
      }),
    ).toThrow("S2_NATIVE_INVALID_UTF16_BOUNDARY");
  });
  it("enforces a bounded SOURCE inventory without broadening scope", () => {
    const f = fixture();
    expect(() =>
      observeS2NativeSourceLexicalShadow({
        ...f,
        sources: Array(5).fill(f.sources[0]),
      }),
    ).toThrow("S2_NATIVE_SOURCE_SHADOW_INPUT_INVALID");
    expect(() =>
      observeS2NativeSourceLexicalShadow({
        ...f,
        caseSha256: "not-a-real-sha",
      }),
    ).toThrow("S2_NATIVE_SOURCE_SHADOW_INPUT_INVALID");
  });
});
