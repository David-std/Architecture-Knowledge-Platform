import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  coalesceS2OriginalOverlappingWindows,
  S2_ORIGINAL_OVERLAP_COALESCER_PROFILE,
  type S2OriginalCoalescingInput,
  type S2OriginalRankedWindow,
} from "../src/s2-original-overlap-coalescer.js";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const scopeId = "s2-g31-authorized-test-scope";
const originalText =
  "a".repeat(160) + "SECOND_WINDOW_ONLY_WITNESS" + "b".repeat(220);
const original = (text = originalText, doc = "A", revision = "rev1") => ({
  documentId: doc,
  revision,
  scopeId,
  sourceSha256: sha(text),
  originalText: text,
});
const win = (
  text: string,
  rank: number,
  start: number,
  end: number,
  doc = "A",
  revision = "rev1",
): S2OriginalRankedWindow => ({
  rank,
  scopeId,
  documentId: doc,
  revision,
  sourceSha256: sha(text),
  startUtf16: start,
  endUtf16: end,
  text: text.slice(start, end),
});
const fixture = (
  rankedWindows: S2OriginalRankedWindow[],
  authorizedOriginals: S2OriginalCoalescingInput["authorizedOriginals"] = [
    original(),
  ],
): S2OriginalCoalescingInput => ({
  scopeId,
  authorizedOriginals,
  rankedWindows,
});

describe("G31 SOURCE original-overlap coalescing (evaluation-only)", () => {
  it("merges both verified original spans, preserving evidence found only in later overlap", () => {
    const first = win(originalText, 1, 0, 180);
    const second = win(originalText, 2, 90, 260);
    const out = coalesceS2OriginalOverlappingWindows(fixture([first, second]));
    expect(out).toMatchObject({
      profile: S2_ORIGINAL_OVERLAP_COALESCER_PROFILE,
      originalWindows: 2,
      originalUtf16Count: 350,
      coalescedUtf16Count: 260,
      candidateOnly: true,
      evidenceAdmitted: false,
      sourceAuthorizationRecheckedAfterSelection: false,
      productionEnabled: false,
    });
    expect(out.coalescedWindows).toHaveLength(1);
    expect(out.coalescedWindows[0]).toMatchObject({
      rank: 1,
      startUtf16: 0,
      endUtf16: 260,
      originalBound: true,
      evidenceAdmitted: false,
      mergedFromRanks: [1, 2],
      text: originalText.slice(0, 260),
    });
    // Neither a source text copy nor a passage citation can be manufactured.
    expect(first.text).not.toContain("SECOND_WINDOW_ONLY_WITNESS");
    expect(out.coalescedWindows[0]!.text).toContain(
      "SECOND_WINDOW_ONLY_WITNESS",
    );
  });
  it("transitively coalesces intersecting intervals and preserves the first rank", () => {
    const a = win(originalText, 1, 0, 160);
    const b = win(originalText, 2, 80, 240);
    const c = win(originalText, 3, 170, 310);
    const out = coalesceS2OriginalOverlappingWindows(fixture([c, a, b]));
    expect(out.coalescedWindows).toHaveLength(1);
    expect(out.coalescedWindows[0]).toMatchObject({
      rank: 1,
      startUtf16: 0,
      endUtf16: 310,
      mergedFromRanks: [1, 2, 3],
      text: originalText.slice(0, 310),
    });
  });
  it("does not merge merely adjacent nonoverlapping SOURCE spans", () => {
    const out = coalesceS2OriginalOverlappingWindows(
      fixture([win(originalText, 2, 180, 260), win(originalText, 1, 0, 180)]),
    );
    expect(out.coalescedWindows.map((x) => x.rank)).toEqual([1, 2]);
    expect(out.coalescedUtf16Count).toBe(260);
  });
  it("never crosses document or revision identities even with the same underlying bytes", () => {
    const out = coalesceS2OriginalOverlappingWindows(
      fixture(
        [
          win(originalText, 1, 0, 200, "A", "r1"),
          win(originalText, 2, 50, 250, "A", "r2"),
          win(originalText, 3, 65, 255, "B", "r1"),
        ],
        [
          original(originalText, "A", "r1"),
          original(originalText, "A", "r2"),
          original(originalText, "B", "r1"),
        ],
      ),
    );
    expect(out.coalescedWindows).toHaveLength(3);
  });
  it("preserves UTF-16 offsets and astral original characters without splitting them", () => {
    const text = "C".repeat(98) + "🔒" + "D".repeat(200);
    const out = coalesceS2OriginalOverlappingWindows(
      fixture([win(text, 1, 20, 150), win(text, 2, 90, 210)], [original(text)]),
    );
    expect(out.coalescedWindows).toHaveLength(1);
    expect(out.coalescedWindows[0]!.text).toBe(text.slice(20, 210));
    expect(out.coalescedWindows[0]!.text).toContain("🔒");
    expect(() =>
      coalesceS2OriginalOverlappingWindows(
        fixture([win(text, 1, 99, 150)], [original(text)]),
      ),
    ).toThrow("S2_ORIGINAL_COALESCE_WINDOW_NOT_BOUND_TO_AUTHORIZED_ORIGINAL");
  });
  it("fails closed for forged SHA, altered body, unauthorized revisions and duplicate ranks", () => {
    const a = win(originalText, 1, 0, 180);
    expect(() =>
      coalesceS2OriginalOverlappingWindows(
        fixture([a], [{ ...original(), sourceSha256: sha("different") }]),
      ),
    ).toThrow("S2_ORIGINAL_COALESCE_ORIGINAL_SOURCE_CUSTODY_INVALID");
    expect(() =>
      coalesceS2OriginalOverlappingWindows(
        fixture([{ ...a, text: a.text + "injected" }]),
      ),
    ).toThrow("S2_ORIGINAL_COALESCE_WINDOW_NOT_BOUND_TO_AUTHORIZED_ORIGINAL");
    expect(() =>
      coalesceS2OriginalOverlappingWindows(
        fixture([{ ...a, revision: "later-revision" }]),
      ),
    ).toThrow("S2_ORIGINAL_COALESCE_WINDOW_NOT_BOUND_TO_AUTHORIZED_ORIGINAL");
    expect(() =>
      coalesceS2OriginalOverlappingWindows(
        fixture([a, { ...a, startUtf16: 30, endUtf16: 190 }]),
      ),
    ).toThrow("S2_ORIGINAL_COALESCE_WINDOW_INVALID");
  });
  it("bounds windows to 12k UTF-16 and originals to 2M UTF-16", () => {
    const text = "x".repeat(12_250);
    expect(() =>
      coalesceS2OriginalOverlappingWindows(
        fixture([win(text, 1, 0, 12_050)], [original(text)]),
      ),
    ).toThrow("S2_ORIGINAL_COALESCE_WINDOW_INVALID");
    const max = "x".repeat(2_000_001);
    expect(() =>
      coalesceS2OriginalOverlappingWindows(fixture([], [original(max)])),
    ).toThrow("S2_ORIGINAL_COALESCE_ORIGINAL_SOURCE_CUSTODY_INVALID");
  });
  it("does not merge an out-of-budget union that would exceed the witness budget", () => {
    const text = "x".repeat(18_000);
    const out = coalesceS2OriginalOverlappingWindows(
      fixture(
        [win(text, 1, 0, 10_000), win(text, 2, 6_000, 16_000)],
        [original(text)],
      ),
    );
    expect(out.coalescedWindows).toHaveLength(2);
    expect(out.coalescedWindows.every((x) => x.text.length <= 12_000)).toBe(
      true,
    );
  });
  it("gives no model, source or permission authority to an empty selection", () => {
    const out = coalesceS2OriginalOverlappingWindows(fixture([]));
    expect(out.coalescedWindows).toEqual([]);
    expect(out.evidenceAdmitted).toBe(false);
  });
});
