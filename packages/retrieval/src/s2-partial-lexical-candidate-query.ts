import { s2NativeLexicalContentTerms } from "./s2-native-lexical-window.js";

/**
 * S2 G17 EXPERIMENTAL: builds only a bounded query parameter VALUE for a
 * future PostgreSQL 'simple' to_tsquery input. NOT an SQL statement.
 *
 * The caller MUST bind the string as a parameter ($N); never interpolate it.
 * The caller MUST carry forward the authenticated vault, space, revision,
 * approval and revocation controls. This result cannot authorize evidence,
 * invoke a Writer, or alter the runtime's default strict lexical retrieval.
 *
 * This helper is deliberately not invoked by queryKnowledge().
 * The 215-case G17 study measured an in-memory OR-token approximation,
 * NOT an executed PostgreSQL OR search.
 */
export const S2_PARTIAL_LEXICAL_QUERY_PROFILE =
  "s2-bounded-partial-lexical-query-evaluation-v1" as const;

const SQL_QUERY_TOKEN_RE = /[\p{L}\p{N}]+/gu;
const MAX_QUESTION_UTF16 = 2048;
const MAX_QUERY_TERMS = 32;
const MAX_TERM_CODEPOINTS = 64;

export type S2PartialLexicalQueryResult =
  | {
      readonly status: "READY";
      readonly profile: typeof S2_PARTIAL_LEXICAL_QUERY_PROFILE;
      /** This is an argument VALUE for to_tsquery('simple', $n), not SQL. */
      readonly tsqueryParameter: string;
      /** Number of unique accent-preserving lexemes in the parameter. */
      readonly tokenCount: number;
      readonly maximumSqlCandidates: 200;
      readonly minimumDistinctNativeTermMatchesAfterSql: 1 | 2;
      readonly evidenceAdmitted: false;
      readonly sourceAuthorizationChecked: false;
      readonly productionEnabled: false;
    }
  | {
      readonly status: "NO_QUERY";
      readonly profile: typeof S2_PARTIAL_LEXICAL_QUERY_PROFILE;
      readonly reason:
        | "INVALID_QUESTION"
        | "QUESTION_TOO_LONG"
        | "NO_CONTENT_TERMS"
        | "TOO_MANY_TERMS";
      readonly evidenceAdmitted: false;
      readonly sourceAuthorizationChecked: false;
      readonly productionEnabled: false;
    };

function normalized(token: string): string {
  return token.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

export function buildS2PartialLexicalTsqueryParameter(
  question: string,
): S2PartialLexicalQueryResult {
  const basic = {
    profile: S2_PARTIAL_LEXICAL_QUERY_PROFILE,
    evidenceAdmitted: false as const,
    sourceAuthorizationChecked: false as const,
    productionEnabled: false as const,
  };
  if (typeof question !== "string") {
    return { ...basic, status: "NO_QUERY", reason: "INVALID_QUESTION" };
  }
  if (question.length > MAX_QUESTION_UTF16) {
    return { ...basic, status: "NO_QUERY", reason: "QUESTION_TOO_LONG" };
  }
  // Use the EXACT native lexical content-term filter to stay in sync with
  // the proven baseline. Keep NFC accents for PostgreSQL simple FTS, since its
  // lexemes are not automatically accent-folded like the native matcher.
  const native = new Set(s2NativeLexicalContentTerms(question));
  const raw =
    question.normalize("NFC").toLowerCase().match(SQL_QUERY_TOKEN_RE) ?? [];
  const distinct = new Set<string>();
  for (const term of raw) {
    const codepoints = Array.from(term);
    if (codepoints.length > MAX_TERM_CODEPOINTS) continue;
    if (!native.has(normalized(term))) continue;
    distinct.add(term);
    if (distinct.size > MAX_QUERY_TERMS) {
      return { ...basic, status: "NO_QUERY", reason: "TOO_MANY_TERMS" };
    }
  }
  if (distinct.size === 0) {
    return { ...basic, status: "NO_QUERY", reason: "NO_CONTENT_TERMS" };
  }
  // Only literal Unicode letters/digits from the tokenizer are included.
  // The OR operator is authored by this module; punctuation, SQL quotes,
  // tsquery operators, comments, wildcard/prefix operators cannot survive.
  // DO NOT substitute this string into SQL text; bind as a data parameter.
  return {
    ...basic,
    status: "READY",
    tsqueryParameter: [...distinct].join(" | "),
    tokenCount: distinct.size,
    maximumSqlCandidates: 200,
    minimumDistinctNativeTermMatchesAfterSql: Math.min(2, distinct.size) as
      1 | 2,
  };
}
