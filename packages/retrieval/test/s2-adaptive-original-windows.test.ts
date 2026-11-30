import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  selectS2AdaptiveOriginalWindows,
  type S2AdaptiveWindowSelectionInput,
  type S2AdaptiveRankedSourceWindow,
  S2_ADAPTIVE_ORIGINAL_WINDOWS_PROFILE,
} from "../src/s2-adaptive-original-windows.js";

const sha = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");
const docA =
  "The Orion observatory calibrates a blue engine. " +
  "The Orion telescope records temperature without user identities. " +
  "The Orion observatory has three low-power sensors.";
const docB =
  "The Meridian observatory maintains a digital license. " +
  "Orion stores equipment logs in the approved registry.";
const scopeId = "synthetic-authorized-vault";
const revision = "synthetic-rev1";
function original(documentId: string, text: string) {
  return {
    documentId,
    scopeId,
    revision,
    sourceSha256: sha(text),
    originalText: text,
  };
}
function window(
  documentId: string,
  text: string,
  rank: number,
  start = 0,
  end = text.length,
): S2AdaptiveRankedSourceWindow {
  return {
    rank,
    documentId,
    scopeId,
    revision,
    sourceSha256: sha(text),
    startUtf16: start,
    endUtf16: end,
    text: text.slice(start, end),
  };
}
function fixture(
  strategy: S2AdaptiveWindowSelectionInput["strategy"],
  input?: Partial<S2AdaptiveWindowSelectionInput>,
): S2AdaptiveWindowSelectionInput {
  const first = window("A", docA, 1, 0, 48);
  const second = window("A", docA, 2, 49, 110);
  const third = window("B", docB, 3);
  return {
    question: "Which engine telescope and license are recorded?",
    scopeId,
    strategy,
    authorizedOriginals: [original("A", docA), original("B", docB)],
    rankedCandidates: [first, second, third],
    ...input,
  };
}
describe("G18: adaptive original-bound evidence windows (shadow-only)", () => {
  it("preserves the fixed-one baseline prefix and no evidence admission", () => {
    const out = selectS2AdaptiveOriginalWindows(fixture("FIXED_ONE"));
    expect(out).toMatchObject({
      profile: S2_ADAPTIVE_ORIGINAL_WINDOWS_PROFILE,
      maximumAdditionalWindows: 1,
      candidateOnly: true,
      evidenceAdmitted: false,
      sourceAuthorizationRecheckedAfterSelection: false,
      productionEnabled: false,
    });
    expect(out.candidates.map((c) => c.rank)).toEqual([1]);
  });
  it("retains up to three non-overlapping windows at a separate budget", () => {
    const out = selectS2AdaptiveOriginalWindows(fixture("FIXED_THREE"));
    expect(out.candidates.map((c) => c.rank)).toEqual([1, 2, 3]);
    expect(out.maximumAdditionalWindows).toBe(3);
    expect(out.evidenceAdmitted).toBe(false);
  });
  it("adds only candidates supplying new distinct query terms under NOVEL strategy", () => {
    const out = selectS2AdaptiveOriginalWindows(fixture("NOVEL_QUERY_TERMS"));
    expect(out.candidates.map((c) => c.rank)).toEqual([1, 2, 3]);
    expect(out.selectedDistinctQueryTerms).toBeGreaterThan(1);
  });
  it("does not add another passage with only already covered query terms", () => {
    const same = window("A", docA, 2, 0, 48);
    const input = fixture("NOVEL_QUERY_TERMS", {
      rankedCandidates: [
        window("A", docA, 1, 0, 48),
        same,
        window("B", docB, 3),
      ],
    });
    const out = selectS2AdaptiveOriginalWindows(input);
    expect(out.candidates.map((c) => c.rank)).toEqual([1, 3]);
  });
  it("source-diversity is allowed only for separately SHA-verified originals", () => {
    const in1 = fixture("SOURCE_DIVERSE_OR_NOVEL", {
      question: "engine",
      rankedCandidates: [window("A", docA, 1, 0, 48), window("B", docB, 2)],
    });
    const out = selectS2AdaptiveOriginalWindows(in1);
    expect(out.candidates.map((c) => c.rank)).toEqual([1, 2]);
    expect(out.evidenceAdmitted).toBe(false);
  });
  it("never merges a duplicated 75%-overlapping window as novel evidence", () => {
    const out = selectS2AdaptiveOriginalWindows(
      fixture("FIXED_THREE", {
        rankedCandidates: [
          window("A", docA, 1, 0, 95),
          window("A", docA, 2, 1, 96),
          window("B", docB, 3),
        ],
      }),
    );
    expect(out.candidates.map((c) => c.rank)).toEqual([1, 3]);
  });
  it("rejects cross-vault or unapproved original identity", () => {
    const query = fixture("SOURCE_DIVERSE_OR_NOVEL");
    expect(() =>
      selectS2AdaptiveOriginalWindows({
        ...query,
        rankedCandidates: [
          { ...query.rankedCandidates[0]!, scopeId: "other-vault" },
        ],
      }),
    ).toThrow("S2_ADAPTIVE_CANDIDATE_SCOPE_OR_RANK_INVALID");
    expect(() =>
      selectS2AdaptiveOriginalWindows({
        ...query,
        rankedCandidates: [
          {
            ...query.rankedCandidates[0]!,
            documentId: "unapproved-object",
          },
        ],
      }),
    ).toThrow("S2_ADAPTIVE_SOURCE_NOT_AUTHORIZED");
  });
  it("refuses a changed SHA, original revision or tampered literal excerpt", () => {
    const f = fixture("FIXED_ONE");
    expect(() =>
      selectS2AdaptiveOriginalWindows({
        ...f,
        authorizedOriginals: [
          { ...f.authorizedOriginals[0]!, originalText: docA + " forged" },
        ],
      }),
    ).toThrow("S2_ADAPTIVE_ORIGINAL_CUSTODY_INVALID");
    expect(() =>
      selectS2AdaptiveOriginalWindows({
        ...f,
        rankedCandidates: [{ ...f.rankedCandidates[0]!, revision: "obsolete" }],
      }),
    ).toThrow("S2_ADAPTIVE_SOURCE_NOT_AUTHORIZED");
    expect(() =>
      selectS2AdaptiveOriginalWindows({
        ...f,
        rankedCandidates: [
          { ...f.rankedCandidates[0]!, text: "invented claim" },
        ],
      }),
    ).toThrow("S2_ADAPTIVE_CANDIDATE_NOT_ORIGINAL");
  });
  it("rejects broken UTF-16 boundaries inside a surrogate pair", () => {
    const unicode = "🛰 Orion original evidence about a rover.";
    const f = fixture("FIXED_ONE", {
      authorizedOriginals: [original("U", unicode)],
      rankedCandidates: [window("U", unicode, 1, 1, 24)],
    });
    expect(() => selectS2AdaptiveOriginalWindows(f)).toThrow(
      "S2_ADAPTIVE_ORIGINAL_SURROGATE_BOUNDARY_INVALID",
    );
  });
  it("deduplicates repeated source revisions and checks candidate rank budgets", () => {
    const f = fixture("FIXED_ONE");
    expect(() =>
      selectS2AdaptiveOriginalWindows({
        ...f,
        authorizedOriginals: [
          ...f.authorizedOriginals,
          f.authorizedOriginals[0]!,
        ],
      }),
    ).toThrow("S2_ADAPTIVE_ORIGINAL_DUPLICATE");
    expect(() =>
      selectS2AdaptiveOriginalWindows({
        ...f,
        rankedCandidates: [{ ...f.rankedCandidates[0]!, rank: 0 }],
      }),
    ).toThrow("S2_ADAPTIVE_CANDIDATE_SCOPE_OR_RANK_INVALID");
  });
  it("returns no candidate for all-stopword questions rather than inventing evidence", () => {
    const out = selectS2AdaptiveOriginalWindows(
      fixture("SOURCE_DIVERSE_OR_NOVEL", {
        question: "¿qué es y cómo?",
      }),
    );
    expect(out.candidates).toEqual([]);
    expect(out.distinctQueryTerms).toBe(0);
  });
  it("reorders proposal arrays strictly by rank without changing identities", () => {
    const f = fixture("FIXED_THREE");
    const shuffled = selectS2AdaptiveOriginalWindows({
      ...f,
      rankedCandidates: [...f.rankedCandidates].reverse(),
    });
    const originalOut = selectS2AdaptiveOriginalWindows(f);
    expect(shuffled).toEqual(originalOut);
  });
  it("prevents candidate count and question budget overrun", () => {
    const f = fixture("FIXED_THREE");
    expect(() =>
      selectS2AdaptiveOriginalWindows({
        ...f,
        rankedCandidates: Array(25).fill(f.rankedCandidates[0]),
      }),
    ).toThrow("S2_ADAPTIVE_BUDGET_EXCEEDED");
    expect(() =>
      selectS2AdaptiveOriginalWindows({
        ...f,
        question: "x ".repeat(1200),
      }),
    ).toThrow("S2_ADAPTIVE_INPUT_INVALID");
  });
});
