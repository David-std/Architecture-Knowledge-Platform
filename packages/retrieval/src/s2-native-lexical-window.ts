import { createHash } from "node:crypto";

/**
 * Owned, model-free S2 lexical discovery over already-authorized SOURCE bytes.
 *
 * This is only a candidate selector. The authenticated SOURCE/vault/revision
 * service MUST filter and authorize the originals BEFORE calling it, and MUST
 * reauthorize them before evidence admission. An IDF, RRF, BGE or model score
 * can never replace that boundary.
 *
 * Mirrors the proven S2 offline V1 one-window selector (1100 code points,
 * 330-code-point stride, unique normalized query-term overlap).
 * Source custody and returned offsets use UTF-16, as the AKP provenance API.
 */
export const S2_NATIVE_LEXICAL_WINDOW_PROFILE =
  "s2-native-lexical-window-v1" as const;
export const S2_NATIVE_WINDOW_CODE_POINTS = 1_100;
export const S2_NATIVE_WINDOW_STRIDE_CODE_POINTS = 330;

export interface S2AuthorizedOriginalInput {
  readonly documentId: string;
  readonly scopeId: string;
  readonly revision: string;
  readonly sourceSha256: string;
  readonly originalText: string;
}
export interface S2PreviouslyAdmittedWindow {
  readonly scopeId: string;
  readonly revision: string;
  readonly sourceSha256: string;
  readonly startUtf16: number;
  readonly endUtf16: number;
  /** When supplied, must be byte-for-byte the original substring. */
  readonly text?: string;
}
export interface S2NativeLexicalSelectionInput {
  readonly question: string;
  readonly scopeId: string;
  /** The caller must pass only originals that the authenticated SOURCE layer authorized. */
  readonly authorizedOriginals: readonly S2AuthorizedOriginalInput[];
  readonly existingWindows: readonly S2PreviouslyAdmittedWindow[];
}
export interface S2NativeLexicalWindowCandidate {
  readonly channel: "LEXICAL";
  readonly profile: typeof S2_NATIVE_LEXICAL_WINDOW_PROFILE;
  readonly candidateId: string;
  readonly documentId: string;
  readonly scopeId: string;
  readonly revision: string;
  readonly sourceSha256: string;
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly text: string;
  readonly distinctQuestionTerms: number;
  /** Selection only: never a probability, entailment or authorization verdict. */
  readonly evidenceAdmitted: false;
}
export type S2NativeLexicalSelection =
  | {
      readonly status: "CANDIDATE";
      readonly candidate: S2NativeLexicalWindowCandidate;
    }
  | { readonly status: "NO_CANDIDATE"; readonly candidate: null };

const STOPWORDS = new Set(
  (
    "what who when where which whose how why does did have has the and or about with from " +
    "that this those these into were whom describe explain list according " +
    "como cual cuales quien quienes cuando donde sobre para entre desde " +
    "esta estos estas este segun cuyo porque explica indica informe documento " +
    "las los del una uno unos unas por con sin que es son fue sera"
  ).split(" "),
);

function validString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
function checkSha(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) {
    throw new Error("S2_NATIVE_INVALID_SOURCE_SHA");
  }
}
function sha256Utf8(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
export function s2NativeLexicalContentTerms(value: string): string[] {
  const normalized = value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
  return (normalized.match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (word) =>
      word.length >= 3 && !STOPWORDS.has(word) && !/^\p{Nd}+$/u.test(word),
  );
}
// Preserve the original selection path exactly; export the shared lexical
// normalization only for an optional, pre-registered SQL candidate adapter.
const terms = s2NativeLexicalContentTerms;
function codePointWindowMap(text: string): {
  readonly points: string[];
  readonly utf16: number[];
} {
  const points = Array.from(text);
  const utf16 = [0];
  for (const point of points)
    utf16.push(utf16[utf16.length - 1]! + point.length);
  return { points, utf16 };
}
function utf16ToCodePoint(utf16: readonly number[], position: number): number {
  if (!Number.isSafeInteger(position) || position < 0) {
    throw new Error("S2_NATIVE_INVALID_UTF16_SPAN");
  }
  let left = 0;
  let right = utf16.length - 1;
  while (left <= right) {
    const middle = (left + right) >>> 1;
    const value = utf16[middle]!;
    if (value === position) return middle;
    if (value < position) left = middle + 1;
    else right = middle - 1;
  }
  throw new Error("S2_NATIVE_INVALID_UTF16_BOUNDARY");
}
function lastStarts(length: number): number[] {
  const last = Math.max(0, length - S2_NATIVE_WINDOW_CODE_POINTS);
  const starts: number[] = [];
  for (
    let start = 0;
    start <= last;
    start += S2_NATIVE_WINDOW_STRIDE_CODE_POINTS
  ) {
    starts.push(start);
  }
  if (starts[starts.length - 1] !== last) starts.push(last);
  return starts;
}
function overlapsExisting(
  sha: string,
  start: number,
  end: number,
  existing: readonly { sha: string; start: number; end: number }[],
): boolean {
  return existing.some(
    (previous) =>
      previous.sha === sha &&
      Math.max(
        0,
        Math.min(end, previous.end) - Math.max(start, previous.start),
      ) >=
        0.75 * Math.min(end - start, previous.end - previous.start),
  );
}

/**
 * Pure, deterministic ranking. Throws on invalid custody/scope instead of
 * silently searching a document from another scope or mismatched revision.
 * An empty source list deliberately yields no candidate.
 */
export function selectS2NativeLexicalWindow(
  input: S2NativeLexicalSelectionInput,
): S2NativeLexicalSelection {
  if (
    !validString(input?.scopeId) ||
    !Array.isArray(input.authorizedOriginals) ||
    !Array.isArray(input.existingWindows) ||
    typeof input.question !== "string"
  ) {
    throw new Error("S2_NATIVE_INVALID_INPUT");
  }
  if (
    input.authorizedOriginals.length > 100 ||
    input.existingWindows.length > 1_000
  ) {
    throw new Error("S2_NATIVE_INPUT_LIMIT");
  }

  const originals = new Map<
    string,
    {
      original: S2AuthorizedOriginalInput;
      points: string[];
      utf16: number[];
    }
  >();

  for (const original of input.authorizedOriginals) {
    if (
      !original ||
      !validString(original.documentId) ||
      !validString(original.revision) ||
      original.scopeId !== input.scopeId ||
      typeof original.originalText !== "string"
    ) {
      throw new Error("S2_NATIVE_SOURCE_SCOPE_OR_REVISION_INVALID");
    }
    checkSha(original.sourceSha256);
    if (
      original.originalText.length > 2_000_000 ||
      sha256Utf8(original.originalText) !== original.sourceSha256
    ) {
      throw new Error("S2_NATIVE_SOURCE_CUSTODY_MISMATCH");
    }
    if (originals.has(original.sourceSha256)) {
      throw new Error("S2_NATIVE_DUPLICATE_SOURCE_IDENTITY");
    }
    const mapped = codePointWindowMap(original.originalText);
    originals.set(original.sourceSha256, { original, ...mapped });
  }
  const excluded: { sha: string; start: number; end: number }[] = [];
  for (const prior of input.existingWindows) {
    if (
      !prior ||
      prior.scopeId !== input.scopeId ||
      !validString(prior.revision)
    ) {
      throw new Error("S2_NATIVE_EXISTING_SCOPE_INVALID");
    }
    checkSha(prior.sourceSha256);
    const owned = originals.get(prior.sourceSha256);
    if (!owned || prior.revision !== owned.original.revision) {
      throw new Error("S2_NATIVE_EXISTING_SOURCE_REVISION_MISMATCH");
    }
    const start = utf16ToCodePoint(owned.utf16, prior.startUtf16);
    const end = utf16ToCodePoint(owned.utf16, prior.endUtf16);
    if (
      end <= start ||
      (prior.text !== undefined &&
        prior.text !==
          owned.original.originalText.slice(prior.startUtf16, prior.endUtf16))
    ) {
      throw new Error("S2_NATIVE_EXISTING_SOURCE_TEXT_MISMATCH");
    }
    excluded.push({ sha: prior.sourceSha256, start, end });
  }

  // A malformed or oversize question never becomes an unlimited corpus scan.
  const unique = new Set(terms(input.question));
  if (!unique.size || input.question.length > 2_048 || unique.size > 100) {
    return { status: "NO_CANDIDATE", candidate: null };
  }

  let best: S2NativeLexicalWindowCandidate | null = null;
  let highest = 0;
  // Stable SHA then offset tie-breaking matches the historical offline selector.
  for (const [sourceSha, owned] of [...originals].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    for (const start of lastStarts(owned.points.length)) {
      const end = Math.min(
        owned.points.length,
        start + S2_NATIVE_WINDOW_CODE_POINTS,
      );
      if (overlapsExisting(sourceSha, start, end, excluded)) continue;
      const candidateWords = new Set(
        terms(owned.points.slice(start, end).join("")),
      );
      let hits = 0;
      for (const word of unique) if (candidateWords.has(word)) hits++;
      if (hits < Math.min(2, unique.size) || hits <= highest) continue;
      const from = owned.utf16[start]!;
      const to = owned.utf16[end]!;
      const text = owned.original.originalText.slice(from, to);
      if (!text) continue;
      highest = hits;
      best = {
        channel: "LEXICAL",
        profile: S2_NATIVE_LEXICAL_WINDOW_PROFILE,
        candidateId: `${sourceSha}:${owned.original.revision}:${from}:${to}`,
        documentId: owned.original.documentId,
        scopeId: owned.original.scopeId,
        revision: owned.original.revision,
        sourceSha256: sourceSha,
        startUtf16: from,
        endUtf16: to,
        text,
        distinctQuestionTerms: hits,
        evidenceAdmitted: false,
      };
    }
  }
  return best === null
    ? { status: "NO_CANDIDATE", candidate: null }
    : { status: "CANDIDATE", candidate: best };
}
