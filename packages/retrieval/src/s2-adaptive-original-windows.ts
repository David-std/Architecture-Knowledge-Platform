import { createHash } from "node:crypto";
import {
  s2NativeLexicalContentTerms,
  type S2AuthorizedOriginalInput,
} from "./s2-native-lexical-window.js";

/**
 * G18 optional in-memory adaptive packing of source-bound ranked windows.
 *
 * Inspired by candidate diversity and parent/SECTION passage selection, but
 * never assumes any score, graph edge or model citation is evidence. A trusted
 * caller must authorize originals BEFORE passing them and recheck permission
 * AFTER any model inference. Nothing in this module changes the runtime.
 */
export const S2_ADAPTIVE_ORIGINAL_WINDOWS_PROFILE =
  "s2-original-bound-adaptive-window-evaluation-v1" as const;

export type S2AdaptiveWindowStrategy =
  "FIXED_ONE" | "FIXED_THREE" | "NOVEL_QUERY_TERMS" | "SOURCE_DIVERSE_OR_NOVEL";

export interface S2AdaptiveRankedSourceWindow {
  readonly rank: number;
  readonly documentId: string;
  readonly scopeId: string;
  readonly revision: string;
  readonly sourceSha256: string;
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly text: string;
}

export interface S2AdaptiveWindowSelectionInput {
  readonly question: string;
  readonly scopeId: string;
  readonly authorizedOriginals: readonly S2AuthorizedOriginalInput[];
  readonly rankedCandidates: readonly S2AdaptiveRankedSourceWindow[];
  readonly strategy: S2AdaptiveWindowStrategy;
}

export interface S2AdaptiveWindowSelectionOutput {
  readonly profile: typeof S2_ADAPTIVE_ORIGINAL_WINDOWS_PROFILE;
  readonly strategy: S2AdaptiveWindowStrategy;
  readonly candidates: readonly S2AdaptiveRankedSourceWindow[];
  readonly distinctQueryTerms: number;
  readonly selectedDistinctQueryTerms: number;
  readonly maximumAdditionalWindows: 1 | 3;
  readonly candidateOnly: true;
  readonly evidenceAdmitted: false;
  readonly sourceAuthorizationRecheckedAfterSelection: false;
  readonly productionEnabled: false;
}

const HASH = /^[a-f0-9]{64}$/u;
const sha = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");
const STOP_AFTER = 3;
const MAX_CANDIDATES = 24;
const MAX_ORIGINALS = 100;
const MAX_QUESTION_UTF16 = 2048;

function fail(code: string): never {
  throw new Error(code);
}

function checkBoundary(text: string, n: number) {
  if (!Number.isSafeInteger(n) || n < 0 || n > text.length) {
    fail("S2_ADAPTIVE_ORIGINAL_OFFSET_INVALID");
  }
  if (
    n > 0 &&
    n < text.length &&
    text.charCodeAt(n - 1) >= 0xd800 &&
    text.charCodeAt(n - 1) <= 0xdbff &&
    text.charCodeAt(n) >= 0xdc00 &&
    text.charCodeAt(n) <= 0xdfff
  ) {
    fail("S2_ADAPTIVE_ORIGINAL_SURROGATE_BOUNDARY_INVALID");
  }
}

function overlaps(
  a: S2AdaptiveRankedSourceWindow,
  b: S2AdaptiveRankedSourceWindow,
): boolean {
  if (
    a.sourceSha256 !== b.sourceSha256 ||
    a.documentId !== b.documentId ||
    a.revision !== b.revision
  ) {
    return false;
  }
  const intersection = Math.max(
    0,
    Math.min(a.endUtf16, b.endUtf16) - Math.max(a.startUtf16, b.startUtf16),
  );
  const shortest = Math.min(
    a.endUtf16 - a.startUtf16,
    b.endUtf16 - b.startUtf16,
  );
  return intersection >= 0.75 * shortest;
}

const key = (c: {
  documentId: string;
  revision: string;
  sourceSha256: string;
}) => JSON.stringify([c.documentId, c.revision, c.sourceSha256]);

/**
 * Prefix-preserving selector over already ranked proposals. Additional
 * candidates must contribute a previously unseen normalized query term,
 * or (SOURCE_DIVERSE_OR_NOVEL) originate from a different verified source.
 *
 * 'Different source' is a coverage heuristic, never a factual support vote.
 * All strategies preserve the first ranked window for strict comparison.
 */
export function selectS2AdaptiveOriginalWindows(
  input: S2AdaptiveWindowSelectionInput,
): S2AdaptiveWindowSelectionOutput {
  if (
    !input ||
    typeof input.question !== "string" ||
    input.question.length > MAX_QUESTION_UTF16 ||
    typeof input.scopeId !== "string" ||
    !input.scopeId ||
    !Array.isArray(input.authorizedOriginals) ||
    !Array.isArray(input.rankedCandidates)
  ) {
    fail("S2_ADAPTIVE_INPUT_INVALID");
  }
  const strategies: readonly S2AdaptiveWindowStrategy[] = [
    "FIXED_ONE",
    "FIXED_THREE",
    "NOVEL_QUERY_TERMS",
    "SOURCE_DIVERSE_OR_NOVEL",
  ];
  if (!strategies.includes(input.strategy)) {
    fail("S2_ADAPTIVE_STRATEGY_INVALID");
  }
  if (
    input.authorizedOriginals.length > MAX_ORIGINALS ||
    input.rankedCandidates.length > MAX_CANDIDATES
  ) {
    fail("S2_ADAPTIVE_BUDGET_EXCEEDED");
  }
  const originals = new Map<string, S2AuthorizedOriginalInput>();
  for (const original of input.authorizedOriginals) {
    if (
      !original ||
      !original.documentId ||
      !original.revision ||
      original.scopeId !== input.scopeId ||
      typeof original.originalText !== "string" ||
      original.originalText.length > 2_000_000 ||
      !HASH.test(original.sourceSha256) ||
      sha(original.originalText) !== original.sourceSha256
    ) {
      fail("S2_ADAPTIVE_ORIGINAL_CUSTODY_INVALID");
    }
    const k = key(original);
    if (originals.has(k)) fail("S2_ADAPTIVE_ORIGINAL_DUPLICATE");
    originals.set(k, original);
  }

  const ranked = [...input.rankedCandidates].sort(
    (a, b) =>
      a.rank - b.rank ||
      a.sourceSha256.localeCompare(b.sourceSha256) ||
      a.startUtf16 - b.startUtf16 ||
      a.documentId.localeCompare(b.documentId),
  );

  for (const candidate of ranked) {
    if (
      !candidate ||
      !Number.isSafeInteger(candidate.rank) ||
      candidate.rank < 1 ||
      candidate.rank > MAX_CANDIDATES ||
      candidate.scopeId !== input.scopeId ||
      !candidate.documentId ||
      !candidate.revision ||
      !HASH.test(candidate.sourceSha256)
    ) {
      fail("S2_ADAPTIVE_CANDIDATE_SCOPE_OR_RANK_INVALID");
    }
    const original = originals.get(key(candidate));
    if (!original) fail("S2_ADAPTIVE_SOURCE_NOT_AUTHORIZED");
    checkBoundary(original.originalText, candidate.startUtf16);
    checkBoundary(original.originalText, candidate.endUtf16);
    if (
      candidate.startUtf16 >= candidate.endUtf16 ||
      typeof candidate.text !== "string" ||
      candidate.text !==
        original.originalText.slice(candidate.startUtf16, candidate.endUtf16) ||
      Array.from(candidate.text).length > 1100
    ) {
      fail("S2_ADAPTIVE_CANDIDATE_NOT_ORIGINAL");
    }
  }

  const queryTerms = new Set(s2NativeLexicalContentTerms(input.question));
  if (queryTerms.size > 100) fail("S2_ADAPTIVE_QUERY_TERM_LIMIT");
  const selected: S2AdaptiveRankedSourceWindow[] = [];
  const includedSources = new Set<string>();
  const coveredTerms = new Set<string>();
  const limit = input.strategy === "FIXED_ONE" ? 1 : STOP_AFTER;

  for (const candidate of queryTerms.size ? ranked : []) {
    if (selected.some((old) => overlaps(old, candidate))) continue;
    const candidateTerms = new Set(s2NativeLexicalContentTerms(candidate.text));
    const novel = [...queryTerms].some(
      (term) => candidateTerms.has(term) && !coveredTerms.has(term),
    );
    const sourceKey = key(candidate);
    const distinctSource = !includedSources.has(sourceKey);
    const include =
      selected.length === 0 ||
      input.strategy === "FIXED_THREE" ||
      (input.strategy === "NOVEL_QUERY_TERMS" && novel) ||
      (input.strategy === "SOURCE_DIVERSE_OR_NOVEL" &&
        (novel || distinctSource));
    if (!include) continue;

    selected.push(candidate);
    includedSources.add(sourceKey);
    for (const term of queryTerms) {
      if (candidateTerms.has(term)) coveredTerms.add(term);
    }
    if (selected.length >= limit) break;
  }
  return {
    profile: S2_ADAPTIVE_ORIGINAL_WINDOWS_PROFILE,
    strategy: input.strategy,
    candidates: selected,
    distinctQueryTerms: queryTerms.size,
    selectedDistinctQueryTerms: coveredTerms.size,
    maximumAdditionalWindows: limit as 1 | 3,
    candidateOnly: true,
    evidenceAdmitted: false,
    sourceAuthorizationRecheckedAfterSelection: false,
    productionEnabled: false,
  };
}
