import { createHash } from "node:crypto";
import type { S2AuthorizedOriginalInput } from "./s2-native-lexical-window.js";
import { queryAnswerCues } from "./support-verifier.js";

/**
 * G54: conservative ORIGINAL-bound clause witness for exploratory retrieval.
 * No inference, reviewer approval, source authorization or product admission.
 * Only the trusted caller may assemble the authorized originals; revalidate
 * current ACL/vault/revision/source AFTER model latency before using a quote.
 */
export const S2_ORIGINAL_CLAUSE_WITNESS_PROFILE =
  "s2-original-clause-witness-shadow-v1" as const;

export interface S2OriginalClauseWindow {
  readonly scopeId: string;
  readonly documentId: string;
  readonly revision: string;
  readonly sourceSha256: string;
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly text: string;
}

export interface S2OriginalClauseWitnessInput {
  readonly question: string;
  readonly scopeId: string;
  /** Already-authorized original SOURCE, not untrusted hits or model excerpts. */
  readonly authorizedOriginals: readonly S2AuthorizedOriginalInput[];
  readonly window: S2OriginalClauseWindow;
}

export type S2OriginalClauseWitnessKind =
  "EXACT_COPULAR_DEFINITION" | "EXACT_DIRECTED_RELATION";
export type S2OriginalClauseWitnessStatus =
  | "EXACT_CLAUSE_CANDIDATE"
  | "QUESTION_NOT_SUPPORTED_BY_NARROW_GRAMMAR"
  | "NO_EXACT_CLAUSE_CANDIDATE"
  | "AMBIGUOUS_MULTIPLE_CLAUSES";

export interface S2OriginalClauseWitness {
  readonly kind: S2OriginalClauseWitnessKind;
  readonly scopeId: string;
  readonly documentId: string;
  readonly revision: string;
  readonly sourceSha256: string;
  readonly startUtf16: number;
  readonly endUtf16: number;
  /** Exact original UTF-16 slice. Not a generated explanation. */
  readonly text: string;
  readonly originalBound: true;
  readonly evidenceAdmitted: false;
}
export interface S2OriginalClauseWitnessResult {
  readonly profile: typeof S2_ORIGINAL_CLAUSE_WITNESS_PROFILE;
  readonly status: S2OriginalClauseWitnessStatus;
  readonly candidate: S2OriginalClauseWitness | null;
  readonly candidateOnly: true;
  readonly evidenceAdmitted: false;
  readonly sourceAuthorizationRecheckedAfterSelection: false;
  readonly productionEnabled: false;
}

type NarrowQuestion =
  | { readonly kind: "EXACT_COPULAR_DEFINITION"; readonly entity: string[] }
  | {
      readonly kind: "EXACT_DIRECTED_RELATION";
      readonly subject: string;
      readonly predicate: string;
      readonly object: string;
    };
const HASH = /^[a-f0-9]{64}$/u;
const MAX_SOURCE_UTF16 = 2_000_000;
const MAX_WINDOW_UTF16 = 12_000;
const MAX_QUESTION_UTF16 = 2_048;
const FUNCTION_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "de",
  "del",
  "do",
  "does",
  "did",
  "el",
  "en",
  "es",
  "for",
  "is",
  "la",
  "las",
  "los",
  "not",
  "no",
  "of",
  "or",
  "the",
  "to",
  "un",
  "una",
  "y",
]);
const UNSCOPED_QUALIFIERS = new Set([
  "if",
  "unless",
  "only",
  "before",
  "after",
  "until",
  "except",
  "si",
  "salvo",
  "solo",
  "solamente",
  "unicamente",
  "antes",
  "despues",
  "excepto",
  "sin",
]);
const NEGATIONS = new Set(["not", "no", "never", "nunca", "jamás", "jamas"]);
const DEFINITION_LINKS = [
  "is",
  "are",
  "means",
  "significa",
  "es",
  "son",
  "consiste",
];
const RELATION_AUX = new Set([
  "do",
  "does",
  "did",
  "can",
  "could",
  "must",
  "should",
  "will",
  "would",
]);
const sha = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");
function fail(code: string): never {
  throw Error("S2_ORIGINAL_CLAUSE_" + code);
}
function normalize(value: string): string[] {
  return (
    value
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}
function utf16Boundary(s: string, n: number): boolean {
  if (!Number.isSafeInteger(n) || n < 0 || n > s.length) return false;
  if (n === 0 || n === s.length) return true;
  const a = s.charCodeAt(n - 1);
  const b = s.charCodeAt(n);
  return !(a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff);
}
function wellFormedUtf16(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const a = s.charCodeAt(i);
    if (a >= 0xdc00 && a <= 0xdfff) return false;
    if (a >= 0xd800 && a <= 0xdbff) {
      if (++i >= s.length) return false;
      const b = s.charCodeAt(i);
      if (b < 0xdc00 || b > 0xdfff) return false;
    }
  }
  return true;
}
function identity(original: {
  readonly scopeId: string;
  readonly documentId: string;
  readonly revision: string;
  readonly sourceSha256: string;
}): string {
  return JSON.stringify([
    original.scopeId,
    original.documentId,
    original.revision,
    original.sourceSha256,
  ]);
}
function result(
  status: S2OriginalClauseWitnessStatus,
  candidate: S2OriginalClauseWitness | null = null,
): S2OriginalClauseWitnessResult {
  return {
    profile: S2_ORIGINAL_CLAUSE_WITNESS_PROFILE,
    status,
    candidate,
    candidateOnly: true,
    evidenceAdmitted: false,
    sourceAuthorizationRecheckedAfterSelection: false,
    productionEnabled: false,
  };
}
function narrowQuestion(question: string): NarrowQuestion | null {
  const trimmed = question.trim();
  if (
    !trimmed.endsWith("?") ||
    trimmed.includes("\n") ||
    [...trimmed].filter((c) => c === "?").length !== 1
  )
    return null;
  const words = normalize(trimmed);
  if (
    words.length < 3 ||
    words.length > 12 ||
    words.some((w) => NEGATIONS.has(w))
  )
    return null;
  // Reuse the existing question-intent detector. A "what is the monthly cost"
  // question requests a quantity, not an abstract concept definition.
  const answerCues = queryAnswerCues(question);
  const first = words[0];
  const second = words[1];
  if (
    ((first === "what" && (second === "is" || second === "are")) ||
      (first === "que" && (second === "es" || second === "son"))) &&
    words.length >= 3 &&
    words.length <= 10
  ) {
    if (answerCues.length !== 1 || answerCues[0] !== "DEFINITION") return null;
    const entity = words.slice(2);
    while (
      entity.length > 0 &&
      ["the", "el", "la", "los", "las"].includes(entity[0]!)
    )
      entity.shift();
    if (
      entity.length === 0 ||
      entity.length > 7 ||
      entity.some((t) => UNSCOPED_QUALIFIERS.has(t)) ||
      entity.some((t) => ["y", "and", "or", "o"].includes(t))
    )
      return null;
    return { kind: "EXACT_COPULAR_DEFINITION", entity };
  }
  // Grammar is intentionally narrow: entity + predicate + entity ONLY.
  // An adverb, modality, date, comparison or qualifier must not be dropped
  // to create an unqualified positive relation.
  if (answerCues.length !== 1 || answerCues[0] !== "YES_NO") return null;
  const relationWords = RELATION_AUX.has(first ?? "") ? words.slice(1) : words;
  if (
    relationWords.length !== 3 ||
    relationWords.some(
      (t) => FUNCTION_WORDS.has(t) || UNSCOPED_QUALIFIERS.has(t),
    )
  )
    return null;
  const [subject, predicate, object] = relationWords as [
    string,
    string,
    string,
  ];
  if (subject === object || subject.length < 2 || object.length < 2)
    return null;
  // English auxiliaries other than yes/no ones and Spanish copular questions
  // are not supported; don't infer a definition from a relation shape.
  if (predicate === "be" || predicate === "ser" || predicate === "estar")
    return null;
  return {
    kind: "EXACT_DIRECTED_RELATION",
    subject,
    predicate,
    object,
  };
}
function inflectedRelationMatches(query: string, asserted: string): boolean {
  if (query === asserted) return true;
  // English third-person present -s, only when no other inflection changes.
  return asserted.endsWith("s") && asserted.slice(0, -1) === query;
}
function sameTokensAt(
  tokens: readonly string[],
  start: number,
  expected: readonly string[],
): boolean {
  return expected.every((token, offset) => tokens[start + offset] === token);
}
function matchingClause(question: NarrowQuestion, clause: string): boolean {
  if (clause.includes("?") || clause.includes("¿")) return false;
  const words = normalize(clause);
  if (words.length < 3 || words.length > 200) return false;
  if (question.kind === "EXACT_COPULAR_DEFINITION") {
    // Only a leading entity with a copular assertion, not a catalog mention
    // or a trailing mention in another sentence, may yield a candidate.
    let prefix = 0;
    if (["el", "la", "los", "las", "the"].includes(words[0]!)) prefix++;
    if (!sameTokensAt(words, prefix, question.entity)) return false;
    const linker = words[prefix + question.entity.length];
    const rest = words.slice(prefix + question.entity.length + 1);
    return (
      linker !== undefined &&
      DEFINITION_LINKS.includes(linker) &&
      rest.length >= 3 &&
      !rest.some((word) => NEGATIONS.has(word) || UNSCOPED_QUALIFIERS.has(word))
    );
  }
  // Cannot use terms from an adjacent sentence or explanatory heading.
  // Requiring exact S-P-O adjacency avoids relation direction reversal and
  // coordination-as-evidence. This is a recall probe, not a truth judge.
  if (
    words.some((word) => NEGATIONS.has(word) || UNSCOPED_QUALIFIERS.has(word))
  )
    return false;
  for (let i = 0; i < words.length - 2; i++) {
    if (
      words[i] === question.subject &&
      inflectedRelationMatches(question.predicate, words[i + 1]!) &&
      words[i + 2] === question.object
    ) {
      return true;
    }
  }
  return false;
}
function clauses(
  window: string,
): { text: string; start: number; end: number }[] {
  const output: { text: string; start: number; end: number }[] = [];
  const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  for (const segment of segmenter.segment(window)) {
    // Split semicolon and newline while retaining exact UTF-16 offsets.
    let start = 0;
    for (let i = 0; i <= segment.segment.length; i++) {
      const c = segment.segment[i];
      if (i < segment.segment.length && c !== ";" && c !== "\n" && c !== "\r")
        continue;
      const body = segment.segment.slice(start, i);
      const left = body.length - body.trimStart().length;
      const right = body.trimEnd().length;
      if (right > left) {
        const s = segment.index + start + left;
        const e = segment.index + start + right;
        output.push({ text: window.slice(s, e), start: s, end: e });
      }
      start = i + 1;
    }
  }
  return output;
}

export function selectS2OriginalClauseWitness(
  input: S2OriginalClauseWitnessInput,
): S2OriginalClauseWitnessResult {
  if (
    !input ||
    !input.scopeId ||
    typeof input.scopeId !== "string" ||
    typeof input.question !== "string" ||
    input.question.length > MAX_QUESTION_UTF16 ||
    !Array.isArray(input.authorizedOriginals) ||
    input.authorizedOriginals.length > 100 ||
    !input.window
  )
    fail("INPUT_INVALID");
  const available = new Map<string, S2AuthorizedOriginalInput>();
  for (const original of input.authorizedOriginals) {
    if (
      !original ||
      original.scopeId !== input.scopeId ||
      !original.documentId ||
      !original.revision ||
      !HASH.test(original.sourceSha256) ||
      typeof original.originalText !== "string" ||
      original.originalText.length > MAX_SOURCE_UTF16 ||
      !wellFormedUtf16(original.originalText) ||
      sha(original.originalText) !== original.sourceSha256
    )
      fail("ORIGINAL_CUSTODY_INVALID");
    const key = identity(original);
    if (available.has(key)) fail("ORIGINAL_IDENTITY_COLLISION");
    available.set(key, original);
  }
  const w = input.window;
  if (
    w.scopeId !== input.scopeId ||
    !w.documentId ||
    !w.revision ||
    !HASH.test(w.sourceSha256) ||
    typeof w.text !== "string" ||
    !w.text.length ||
    w.text.length > MAX_WINDOW_UTF16
  )
    fail("WINDOW_INVALID");
  const original = available.get(identity(w));
  if (!original) fail("WINDOW_SOURCE_NOT_AUTHORIZED");
  if (
    !utf16Boundary(original.originalText, w.startUtf16) ||
    !utf16Boundary(original.originalText, w.endUtf16) ||
    w.endUtf16 <= w.startUtf16 ||
    original.originalText.slice(w.startUtf16, w.endUtf16) !== w.text
  )
    fail("WINDOW_NOT_ORIGINAL_BOUND");
  const question = narrowQuestion(input.question);
  if (!question) return result("QUESTION_NOT_SUPPORTED_BY_NARROW_GRAMMAR");
  const matches = clauses(w.text).filter((clause) =>
    matchingClause(question, clause.text),
  );
  if (matches.length === 0) return result("NO_EXACT_CLAUSE_CANDIDATE");
  if (matches.length !== 1) return result("AMBIGUOUS_MULTIPLE_CLAUSES");
  const clause = matches[0]!;
  return result("EXACT_CLAUSE_CANDIDATE", {
    kind: question.kind,
    scopeId: input.scopeId,
    documentId: w.documentId,
    revision: w.revision,
    sourceSha256: w.sourceSha256,
    startUtf16: w.startUtf16 + clause.start,
    endUtf16: w.startUtf16 + clause.end,
    text: clause.text,
    originalBound: true,
    evidenceAdmitted: false,
  });
}
