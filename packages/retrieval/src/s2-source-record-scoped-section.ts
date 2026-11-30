import { createHash } from "node:crypto";
import type { S2AuthorizedOriginalInput } from "./s2-native-lexical-window.js";

/**
 * G32: opt-in DEV selector for literal, explicitly named record sections
 * in already-authorized original Markdown.
 *
 * A request key is discovered only when an exact header key is explicitly
 * present in the question. A neighboring header, filename, snippet,
 * ranking result or model claim cannot authorize its substitution.
 *
 * This returns original-bound candidate context ONLY. Heading similarity
 * does not establish factual correctness, source provenance trust, ACL or
 * complete-answer entailment. The HTTP caller must authorize original
 * custody before invocation and re-check it after any inference.
 */
export const S2_SOURCE_RECORD_SCOPED_PROFILE =
  "s2-source-record-scoped-section-evaluation-v1" as const;

export type S2RecordScopedSectionStatus =
  | "EXACT_RECORD_SECTION_CANDIDATE"
  | "NO_EXPLICIT_MATCHING_RECORD"
  | "MULTIPLE_EXPLICIT_RECORDS_REVIEW_REQUIRED"
  | "AMBIGUOUS_AUTHORIZED_ORIGINALS_REVIEW_REQUIRED"
  | "MATCHING_SECTION_EXCEEDS_BUDGET";

export interface S2RecordScopedSection {
  readonly recordKey: string;
  readonly scopeId: string;
  readonly documentId: string;
  readonly revision: string;
  readonly sourceSha256: string;
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly text: string;
  readonly originalBound: true;
  readonly evidenceAdmitted: false;
}

export interface S2RecordScopedSectionSelection {
  readonly profile: typeof S2_SOURCE_RECORD_SCOPED_PROFILE;
  readonly status: S2RecordScopedSectionStatus;
  readonly questionExplicitRecordKey: string | null;
  readonly candidate: S2RecordScopedSection | null;
  readonly candidateOnly: true;
  readonly evidenceAdmitted: false;
  readonly postInferenceSourceRevalidationPerformed: false;
  readonly productionEnabled: false;
}

const sha = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");
const HASH = /^[a-f0-9]{64}$/u;
const MAX_ORIGINALS = 100;
const MAX_SOURCE = 2_000_000;
const MAX_SECTION = 12_000;
const MAX_QUESTION = 2_048;
const keyHead =
  /^([A-Za-z][A-Za-z0-9]{0,19}(?:[-_.][A-Za-z0-9]{1,19}){1,4})(?=$|[\s:—–])/u;

interface Heading {
  readonly start: number;
  readonly level: number;
  readonly recordKey: string | null;
}
function validUtf16(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c >= 0xdc00 && c <= 0xdfff) return false;
    if (c >= 0xd800 && c <= 0xdbff) {
      if (++i >= value.length) return false;
      const low = value.charCodeAt(i);
      if (low < 0xdc00 || low > 0xdfff) return false;
    }
  }
  return true;
}
function parseHeadings(original: string): Heading[] {
  const headings: Heading[] = [];
  const lines = original.split("\n");
  let offset = 0;
  let fence: { symbol: string; length: number } | null = null;
  for (const raw of lines) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const mark = /^ {0,3}([\x60]{3,}|~{3,})/u.exec(line);
    if (mark && !fence) {
      const symbol = mark[1]![0]!;
      fence = { symbol, length: mark[1]!.length };
    } else if (
      mark &&
      fence &&
      mark[1]![0] === fence.symbol &&
      mark[1]!.length >= fence.length &&
      line.slice(mark[0].length).trim() === ""
    ) {
      fence = null;
    } else if (!fence) {
      const heading = /^(#{1,6})[ \t]+(.+)$/u.exec(line);
      if (heading) {
        const first = keyHead.exec(heading[2]!.trimStart())?.[1] ?? null;
        headings.push({
          start: offset,
          level: heading[1]!.length,
          recordKey: first && /\d/u.test(first) ? first : null,
        });
      }
    }
    offset += raw.length + 1;
  }
  return headings;
}
function explicitKey(question: string, key: string): boolean {
  // A literal key match must be a stand-alone token, not a prefix or
  // suffix of another identifier (no regex interpolation from SOURCE).
  const q = question.toLowerCase();
  const k = key.toLowerCase();
  let i = q.indexOf(k);
  while (i >= 0) {
    const left = i ? q[i - 1]! : "";
    const right = q[i + k.length] ?? "";
    const continuator = /[\p{L}\p{N}_-]/u;
    if (!continuator.test(left) && !continuator.test(right)) return true;
    i = q.indexOf(k, i + 1);
  }
  return false;
}
function validate(
  scopeId: string,
  question: string,
  originals: readonly S2AuthorizedOriginalInput[],
): void {
  if (
    typeof scopeId !== "string" ||
    !scopeId ||
    typeof question !== "string" ||
    question.length > MAX_QUESTION ||
    !validUtf16(question) ||
    !Array.isArray(originals) ||
    originals.length > MAX_ORIGINALS
  )
    throw Error("S2_RECORD_SCOPED_INVALID_INPUT");
  const identities = new Set<string>();
  for (const o of originals) {
    if (
      !o ||
      o.scopeId !== scopeId ||
      typeof o.documentId !== "string" ||
      !o.documentId ||
      typeof o.revision !== "string" ||
      !o.revision ||
      !HASH.test(o.sourceSha256) ||
      typeof o.originalText !== "string" ||
      o.originalText.length > MAX_SOURCE ||
      !validUtf16(o.originalText) ||
      sha(o.originalText) !== o.sourceSha256
    )
      throw Error("S2_RECORD_SCOPED_ORIGINAL_CUSTODY_INVALID");
    const key = JSON.stringify([
      o.scopeId,
      o.documentId,
      o.revision,
      o.sourceSha256,
    ]);
    if (identities.has(key)) throw Error("S2_RECORD_SCOPED_DUPLICATE_ORIGINAL");
    identities.add(key);
  }
}
export function selectS2OriginalRecordSection(input: {
  readonly question: string;
  readonly scopeId: string;
  readonly authorizedOriginals: readonly S2AuthorizedOriginalInput[];
}): S2RecordScopedSectionSelection {
  validate(input?.scopeId, input?.question, input?.authorizedOriginals);
  const basic = (
    status: S2RecordScopedSectionStatus,
    key: string | null = null,
    candidate: S2RecordScopedSection | null = null,
  ): S2RecordScopedSectionSelection => ({
    profile: S2_SOURCE_RECORD_SCOPED_PROFILE,
    status,
    questionExplicitRecordKey: key,
    candidate,
    candidateOnly: true,
    evidenceAdmitted: false,
    postInferenceSourceRevalidationPerformed: false,
    productionEnabled: false,
  });
  const matching: {
    original: S2AuthorizedOriginalInput;
    recordKey: string;
    start: number;
    end: number;
  }[] = [];
  for (const original of input.authorizedOriginals) {
    const heads = parseHeadings(original.originalText);
    for (const [i, h] of heads.entries()) {
      if (!h.recordKey || !explicitKey(input.question, h.recordKey)) continue;
      let end = original.originalText.length;
      for (let next = i + 1; next < heads.length; next++) {
        if (heads[next]!.level <= h.level) {
          end = heads[next]!.start;
          break;
        }
      }
      matching.push({
        original,
        recordKey: h.recordKey,
        start: h.start,
        end,
      });
    }
  }
  if (!matching.length) return basic("NO_EXPLICIT_MATCHING_RECORD");
  const unique = new Set(matching.map((x) => x.recordKey.toLowerCase()));
  if (unique.size !== 1)
    return basic("MULTIPLE_EXPLICIT_RECORDS_REVIEW_REQUIRED");
  if (matching.length !== 1)
    return basic("AMBIGUOUS_AUTHORIZED_ORIGINALS_REVIEW_REQUIRED");
  const only = matching[0]!;
  if (only.end - only.start > MAX_SECTION)
    return basic("MATCHING_SECTION_EXCEEDS_BUDGET", only.recordKey);
  const text = only.original.originalText.slice(only.start, only.end);
  if (!text || !validUtf16(text))
    throw Error("S2_RECORD_SCOPED_ORIGINAL_SECTION_INVALID");
  return basic("EXACT_RECORD_SECTION_CANDIDATE", only.recordKey, {
    recordKey: only.recordKey,
    scopeId: input.scopeId,
    documentId: only.original.documentId,
    revision: only.original.revision,
    sourceSha256: only.original.sourceSha256,
    startUtf16: only.start,
    endUtf16: only.end,
    text,
    originalBound: true,
    evidenceAdmitted: false,
  });
}
