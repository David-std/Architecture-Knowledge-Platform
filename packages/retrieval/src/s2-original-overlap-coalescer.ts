import { createHash } from "node:crypto";
import type { S2AuthorizedOriginalInput } from "./s2-native-lexical-window.js";

/**
 * G31 experimental SOURCE-context *packing*, not retrieval ranking, answer
 * support or admission. Unlike dropping a near-duplicate window, merging
 * overlapping spans preserves the bytes of BOTH original-bound witnesses.
 *
 * Selection threshold: post-hoc G30 diagnostic, NOT held-out optimization.
 * The authenticated caller must authorize originals before this function
 * and revalidate source/actor/vault/revision after any model inference.
 */
export const S2_ORIGINAL_OVERLAP_COALESCER_PROFILE =
  "s2-original-overlap-coalescer-evaluation-v1" as const;

export interface S2OriginalRankedWindow {
  readonly rank: number;
  readonly scopeId: string;
  readonly documentId: string;
  readonly revision: string;
  readonly sourceSha256: string;
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly text: string;
}

export interface S2OriginalCoalescingInput {
  readonly scopeId: string;
  readonly authorizedOriginals: readonly S2AuthorizedOriginalInput[];
  readonly rankedWindows: readonly S2OriginalRankedWindow[];
}

export interface S2CoalescedOriginalWindow extends S2OriginalRankedWindow {
  /** The stable earliest rank is retained, never re-rank by evidence labels. */
  readonly mergedFromRanks: readonly number[];
  readonly originalBound: true;
  readonly evidenceAdmitted: false;
}

export interface S2OriginalCoalescingResult {
  readonly profile: typeof S2_ORIGINAL_OVERLAP_COALESCER_PROFILE;
  readonly originalWindows: number;
  readonly coalescedWindows: readonly S2CoalescedOriginalWindow[];
  readonly originalUtf16Count: number;
  readonly coalescedUtf16Count: number;
  readonly candidateOnly: true;
  readonly evidenceAdmitted: false;
  readonly sourceAuthorizationRecheckedAfterSelection: false;
  readonly productionEnabled: false;
}

const HASH = /^[a-f0-9]{64}$/u;
const MAX_ORIGINALS = 100;
const MAX_WINDOWS = 24;
const MAX_SOURCE_UTF16 = 2_000_000;
const MAX_SECTION_UTF16 = 12_000;
const OVERLAP_THRESHOLD = 0.5;

const sha = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");
const identity = (item: {
  scopeId: string;
  documentId: string;
  revision: string;
  sourceSha256: string;
}): string =>
  JSON.stringify([
    item.scopeId,
    item.documentId,
    item.revision,
    item.sourceSha256,
  ]);
function fail(code: string): never {
  throw Error("S2_ORIGINAL_COALESCE_" + code);
}
function utf16Boundary(s: string, n: number): boolean {
  if (!Number.isSafeInteger(n) || n < 0 || n > s.length) return false;
  if (n === 0 || n === s.length) return true;
  const before = s.charCodeAt(n - 1);
  const after = s.charCodeAt(n);
  return !(
    before >= 0xd800 &&
    before <= 0xdbff &&
    after >= 0xdc00 &&
    after <= 0xdfff
  );
}
function wellFormedUtf16(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xdc00 && c <= 0xdfff) return false;
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 >= s.length) return false;
      const next = s.charCodeAt(++i);
      if (next < 0xdc00 || next > 0xdfff) return false;
    }
  }
  return true;
}
function overlap(a: S2OriginalRankedWindow, b: S2OriginalRankedWindow): number {
  if (identity(a) !== identity(b)) return 0;
  const intersection = Math.max(
    0,
    Math.min(a.endUtf16, b.endUtf16) - Math.max(a.startUtf16, b.startUtf16),
  );
  return (
    intersection /
    Math.min(a.endUtf16 - a.startUtf16, b.endUtf16 - b.startUtf16)
  );
}

export function coalesceS2OriginalOverlappingWindows(
  input: S2OriginalCoalescingInput,
): S2OriginalCoalescingResult {
  if (
    !input ||
    typeof input.scopeId !== "string" ||
    !input.scopeId ||
    !Array.isArray(input.authorizedOriginals) ||
    !Array.isArray(input.rankedWindows) ||
    input.authorizedOriginals.length > MAX_ORIGINALS ||
    input.rankedWindows.length > MAX_WINDOWS
  )
    fail("INVALID_INPUT_OR_BUDGET");
  const originals = new Map<string, string>();
  for (const o of input.authorizedOriginals) {
    if (
      !o ||
      o.scopeId !== input.scopeId ||
      typeof o.documentId !== "string" ||
      !o.documentId ||
      typeof o.revision !== "string" ||
      !o.revision ||
      !HASH.test(o.sourceSha256) ||
      typeof o.originalText !== "string" ||
      o.originalText.length > MAX_SOURCE_UTF16 ||
      !wellFormedUtf16(o.originalText) ||
      sha(o.originalText) !== o.sourceSha256
    )
      fail("ORIGINAL_SOURCE_CUSTODY_INVALID");
    const key = identity(o);
    if (originals.has(key)) fail("DUPLICATE_ORIGINAL_IDENTITY");
    originals.set(key, o.originalText);
  }
  const seenRanks = new Set<number>();
  let originalUtf16Count = 0;
  const windows: S2CoalescedOriginalWindow[] = input.rankedWindows.map((w) => {
    if (
      !w ||
      w.scopeId !== input.scopeId ||
      !Number.isSafeInteger(w.rank) ||
      w.rank < 1 ||
      w.rank > MAX_WINDOWS ||
      seenRanks.has(w.rank) ||
      typeof w.text !== "string" ||
      !w.text.length ||
      !Number.isSafeInteger(w.startUtf16) ||
      !Number.isSafeInteger(w.endUtf16) ||
      w.endUtf16 <= w.startUtf16 ||
      w.endUtf16 - w.startUtf16 > MAX_SECTION_UTF16
    )
      fail("WINDOW_INVALID");
    seenRanks.add(w.rank);
    const original = originals.get(identity(w));
    if (
      original === undefined ||
      !utf16Boundary(original, w.startUtf16) ||
      !utf16Boundary(original, w.endUtf16) ||
      original.slice(w.startUtf16, w.endUtf16) !== w.text
    )
      fail("WINDOW_NOT_BOUND_TO_AUTHORIZED_ORIGINAL");
    originalUtf16Count += w.text.length;
    return {
      ...w,
      mergedFromRanks: [w.rank],
      originalBound: true,
      evidenceAdmitted: false,
    };
  });
  windows.sort((a, b) => a.rank - b.rank);
  // Deterministic transitive coalescence. Joining original intervals, never
  // joining separately model-generated SOURCE strings, closes span gaps.
  while (true) {
    let combined = false;
    for (let i = 0; i < windows.length && !combined; i++) {
      for (let j = i + 1; j < windows.length; j++) {
        const a = windows[i]!;
        const b = windows[j]!;
        if (overlap(a, b) < OVERLAP_THRESHOLD) continue;
        const startUtf16 = Math.min(a.startUtf16, b.startUtf16);
        const endUtf16 = Math.max(a.endUtf16, b.endUtf16);
        if (endUtf16 - startUtf16 > MAX_SECTION_UTF16) continue;
        const original = originals.get(identity(a));
        if (original === undefined) fail("SOURCE_CHANGED_DURING_MERGE");
        const mergedRanks = [...a.mergedFromRanks, ...b.mergedFromRanks].sort(
          (x, y) => x - y,
        );
        windows[i] = {
          ...a,
          rank: mergedRanks[0]!,
          startUtf16,
          endUtf16,
          text: original.slice(startUtf16, endUtf16),
          mergedFromRanks: mergedRanks,
        };
        windows.splice(j, 1);
        windows.sort((x, y) => x.rank - y.rank);
        combined = true;
        break;
      }
    }
    if (!combined) break;
  }
  for (const w of windows) {
    const original = originals.get(identity(w));
    if (
      original === undefined ||
      w.text !== original.slice(w.startUtf16, w.endUtf16)
    )
      fail("MERGE_OUTPUT_CUSTODY_INVALID");
  }
  return {
    profile: S2_ORIGINAL_OVERLAP_COALESCER_PROFILE,
    originalWindows: input.rankedWindows.length,
    coalescedWindows: windows,
    originalUtf16Count,
    coalescedUtf16Count: windows.reduce((sum, w) => sum + w.text.length, 0),
    candidateOnly: true,
    evidenceAdmitted: false,
    sourceAuthorizationRecheckedAfterSelection: false,
    productionEnabled: false,
  };
}
