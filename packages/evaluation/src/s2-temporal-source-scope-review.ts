import { createHash } from "node:crypto";

/**
 * G31 offline qualifier diagnostic. Requires an as-of DATE and a verified
 * original SOURCE witness which states both effectiveness and explicitly no
 * historical coverage. Its findings require external review: never infer a
 * fact is true, and never grant actor/vault/source or production authority.
 */
export const S2_TEMPORAL_SOURCE_SCOPE_PROFILE =
  "s2-temporal-source-scope-evaluation-v1" as const;

export type S2TemporalSourceScopeStatus =
  | "SOURCE_BINDING_INVALID"
  | "REQUEST_DATE_NOT_EXPLICIT"
  | "REQUEST_DATE_AMBIGUOUS_OR_INVALID"
  | "NO_EXPLICIT_EFFECTIVE_SOURCE_AND_COVERAGE"
  | "PRIOR_PERIOD_UNCOVERED_REVIEW_REQUIRED"
  | "NO_PRIOR_PERIOD_CONFLICT_PROVEN";

export interface S2TemporalSourceScopeReviewInput {
  readonly question: string;
  readonly language: "en" | "es";
  readonly recordKey: string;
  readonly originalSha256: string;
  readonly originalUtf8: Uint8Array;
  readonly witnessStartUtf16: number;
  readonly witnessEndUtf16: number;
  readonly witnessText: string;
}
export interface S2TemporalSourceScopeReviewResult {
  readonly profile: typeof S2_TEMPORAL_SOURCE_SCOPE_PROFILE;
  readonly status: S2TemporalSourceScopeStatus;
  readonly questionAsOfDate: string | null;
  readonly sourceEffectiveFrom: string | null;
  readonly originalSha256Bound: boolean;
  readonly earlierValuesExplicitlyUnavailable: boolean;
  readonly temporalConflictObserved: boolean;
  readonly externalReviewRequired: true;
  readonly evidenceAdmitted: false;
  readonly sourceActorAuthorizationChecked: false;
  readonly productionEnabled: false;
  readonly releaseGateAccepted: false;
}
const HASH = /^[a-f0-9]{64}$/u;
const sha = (v: Uint8Array) => createHash("sha256").update(v).digest("hex");
function dateValid(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(iso)) return false;
  const [year, month, day] = iso.split("-").map(Number);
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    year < 1000 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  )
    return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() + 1 === month &&
    dt.getUTCDate() === day
  );
}
function keyIn(text: string, key: string): boolean {
  // Treat keys as literal data, not dynamic regular expressions.
  const t = text.toLowerCase();
  const k = key.toLowerCase();
  let i = t.indexOf(k);
  while (i >= 0) {
    const before = i ? t[i - 1]! : "";
    const after = t[i + k.length] ?? "";
    const word = /[\p{L}\p{N}_-]/u;
    if (!word.test(before) && !word.test(after)) return true;
    i = t.indexOf(k, i + 1);
  }
  return false;
}
function requestDate(
  question: string,
  language: "en" | "es",
): { status: "NO_DATE" | "INVALID" | "VALID"; iso: string | null } {
  // A date cited incidentally is not necessarily a requested as-of date.
  const isoDates = [
    ...question.matchAll(
      /\b(?:as\s+of|on|at|el|al|en)\s+(\d{4}-\d{2}-\d{2})\b/giu,
    ),
  ].map((m) => m[1]!);
  const dmyDates =
    language === "es"
      ? [
          ...question.matchAll(/\b(?:el|al|en)\s+(\d{2})-(\d{2})-(\d{4})\b/giu),
        ].map((m) => [m[3], m[2], m[1]].join("-"))
      : [];
  const dates = [...new Set([...isoDates, ...dmyDates])];
  if (!dates.length) return { status: "NO_DATE", iso: null };
  if (dates.length !== 1 || !dateValid(dates[0]!))
    return { status: "INVALID", iso: null };
  return { status: "VALID", iso: dates[0]! };
}
export function inspectS2SourceTemporalScope(
  input: S2TemporalSourceScopeReviewInput,
): S2TemporalSourceScopeReviewResult {
  const base = {
    profile: S2_TEMPORAL_SOURCE_SCOPE_PROFILE,
    externalReviewRequired: true as const,
    evidenceAdmitted: false as const,
    sourceActorAuthorizationChecked: false as const,
    productionEnabled: false as const,
    releaseGateAccepted: false as const,
  };
  const result = (
    status: S2TemporalSourceScopeStatus,
    questionAsOfDate: string | null = null,
    sourceEffectiveFrom: string | null = null,
    originalSha256Bound = false,
    earlierValuesExplicitlyUnavailable = false,
  ): S2TemporalSourceScopeReviewResult => ({
    ...base,
    status,
    questionAsOfDate,
    sourceEffectiveFrom,
    originalSha256Bound,
    earlierValuesExplicitlyUnavailable,
    temporalConflictObserved:
      status === "PRIOR_PERIOD_UNCOVERED_REVIEW_REQUIRED",
  });
  if (
    !input ||
    typeof input.question !== "string" ||
    input.question.length > 2048 ||
    !["en", "es"].includes(input.language) ||
    typeof input.recordKey !== "string" ||
    input.recordKey.length < 2 ||
    input.recordKey.length > 80 ||
    !/^[\p{L}\p{N}_.:-]+$/u.test(input.recordKey) ||
    !HASH.test(input.originalSha256) ||
    !(input.originalUtf8 instanceof Uint8Array) ||
    input.originalUtf8.length > 2_000_000 ||
    sha(input.originalUtf8) !== input.originalSha256 ||
    !Number.isSafeInteger(input.witnessStartUtf16) ||
    !Number.isSafeInteger(input.witnessEndUtf16) ||
    input.witnessStartUtf16 < 0 ||
    input.witnessEndUtf16 <= input.witnessStartUtf16 ||
    typeof input.witnessText !== "string" ||
    !keyIn(input.question, input.recordKey) ||
    !keyIn(input.witnessText, input.recordKey)
  )
    return result("SOURCE_BINDING_INVALID");
  let text: string;
  try {
    const original = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(input.originalUtf8);
    text = original.slice(input.witnessStartUtf16, input.witnessEndUtf16);
    if (
      text !== input.witnessText ||
      input.witnessEndUtf16 > original.length ||
      !text.trim()
    )
      return result("SOURCE_BINDING_INVALID");
  } catch {
    return result("SOURCE_BINDING_INVALID");
  }
  const parsed = requestDate(input.question, input.language);
  if (parsed.status === "NO_DATE")
    return result("REQUEST_DATE_NOT_EXPLICIT", null, null, true);
  if (parsed.status !== "VALID")
    return result("REQUEST_DATE_AMBIGUOUS_OR_INVALID", null, null, true);
  const effective = [
    ...text.matchAll(
      /\b(?:took\s+effect\s+on|effective\s+(?:from|on)|entraron?\s+en\s+vigor\s+el|entr[oó]\s+en\s+vigor\s+el|vigente\s+desde)\s+(\d{4}-\d{2}-\d{2})\b/giu,
    ),
  ].map((m) => m[1]!);
  const unavailable =
    /\b(?:no\s+values\s+for\s+earlier\s+dates|no\s+(?:recorded|available)\s+values\s+for\s+earlier\s+dates|no\s+especifica\s+valores\s+anteriores|sin\s+datos\s+anteriores)\b/iu.test(
      text,
    );
  if (effective.length !== 1 || !dateValid(effective[0]!) || !unavailable)
    return result(
      "NO_EXPLICIT_EFFECTIVE_SOURCE_AND_COVERAGE",
      parsed.iso,
      null,
      true,
      unavailable,
    );
  const when = effective[0]!;
  return result(
    parsed.iso! < when
      ? "PRIOR_PERIOD_UNCOVERED_REVIEW_REQUIRED"
      : "NO_PRIOR_PERIOD_CONFLICT_PROVEN",
    parsed.iso,
    when,
    true,
    true,
  );
}
