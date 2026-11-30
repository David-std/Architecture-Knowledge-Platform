import { projectRequestedAnswerSlot } from "./requested-answer-slot.js";
import {
  selectS2OriginalClauseWitness,
  type S2OriginalClauseWitnessInput,
} from "./s2-original-clause-witness.js";

/**
 * G56: optional role-aware, ORIGINAL-byte-bound candidate localization.
 * Reuses existing requested-answer-slot projection. It DOES NOT adjudicate
 * whether a sentence answers the question. It cannot enable SOURCE admission.
 * Callers MUST revalidate current ACL/revision/vault after retrieval/inference.
 */
export const S2_ORIGINAL_SLOT_CLAUSE_PROFILE =
  "s2-original-requested-slot-clause-shadow-v1" as const;

export type S2OriginalSlotClauseStatus =
  | "SOURCE_CLAUSE_CANDIDATE"
  | "UNPROJECTABLE_QUESTION"
  | "QUALIFIED_QUESTION_NOT_PROVABLE_BY_SIMPLE_SLOT"
  | "NO_ROLE_ANCHOR_CLAUSE"
  | "AMBIGUOUS_SOURCE_CLAUSES";

export interface S2OriginalSlotClauseCandidate {
  readonly scopeId: string;
  readonly documentId: string;
  readonly revision: string;
  readonly sourceSha256: string;
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly text: string;
  readonly role: "SUBJECT" | "OBJECT" | "RELATION_VALUE" | "LOCATION";
  readonly matchedBoundArguments: number;
  readonly originalBound: true;
  readonly evidenceAdmitted: false;
  readonly fullQuestionSemanticSupportVerified: false;
}

export interface S2OriginalSlotClauseResult {
  readonly profile: typeof S2_ORIGINAL_SLOT_CLAUSE_PROFILE;
  readonly status: S2OriginalSlotClauseStatus;
  readonly candidate: S2OriginalSlotClauseCandidate | null;
  readonly candidateOnly: true;
  readonly evidenceAdmitted: false;
  readonly postInferenceAuthorizationRechecked: false;
  readonly productionEnabled: false;
}

const BLOCKED_QUERY_QUALIFIERS = new Set([
  "not",
  "never",
  "no",
  "nunca",
  "sin",
  "without",
  "unless",
  "except",
  "salvo",
  "excepto",
  "if",
  "si",
  "before",
  "after",
  "antes",
  "despues",
  "only",
  "solo",
  "unicamente",
  "solamente",
  "every",
  "each",
  "all",
  "todos",
  "cada",
  "none",
  "greater",
  "less",
  "higher",
  "lower",
  "more",
  "mayor",
  "menor",
  "mas",
  "menos",
  "versus",
  "vs",
]);
const BLOCKED_SOURCE_QUALIFIERS = new Set([
  "not",
  "never",
  "no",
  "nunca",
  "sin",
  "unless",
  "salvo",
  "except",
  "excepto",
  "only",
  "solo",
  "unicamente",
  "solamente",
  "if",
  "si",
]);
const STOP_ANCHOR = new Set([
  "what",
  "which",
  "who",
  "where",
  "cual",
  "cuales",
  "que",
  "quien",
  "quienes",
  "donde",
  "the",
  "a",
  "an",
  "el",
  "la",
  "los",
  "las",
  "de",
  "del",
  "and",
  "or",
  "y",
  "o",
  "is",
  "are",
  "es",
  "son",
  "en",
  "for",
]);

function norm(value: string): string[] {
  return (
    value
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLocaleLowerCase("en-US")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}
function clauses(
  value: string,
): { text: string; start: number; end: number }[] {
  const output: { text: string; start: number; end: number }[] = [];
  for (const part of new Intl.Segmenter("en", {
    granularity: "sentence",
  }).segment(value)) {
    let start = 0;
    for (let i = 0; i <= part.segment.length; i++) {
      const char = part.segment[i];
      if (
        i < part.segment.length &&
        char !== ";" &&
        char !== "\n" &&
        char !== "\r"
      )
        continue;
      const chunk = part.segment.slice(start, i);
      const left = chunk.length - chunk.trimStart().length;
      const right = chunk.trimEnd().length;
      if (right > left) {
        const begin = part.index + start + left;
        const end = part.index + start + right;
        output.push({ text: value.slice(begin, end), start: begin, end });
      }
      start = i + 1;
    }
  }
  return output;
}
function result(
  status: S2OriginalSlotClauseStatus,
  candidate: S2OriginalSlotClauseCandidate | null = null,
): S2OriginalSlotClauseResult {
  return {
    profile: S2_ORIGINAL_SLOT_CLAUSE_PROFILE,
    status,
    candidate,
    candidateOnly: true,
    evidenceAdmitted: false,
    postInferenceAuthorizationRechecked: false,
    productionEnabled: false,
  };
}

export function selectS2OriginalSlotClause(
  input: S2OriginalClauseWitnessInput,
): S2OriginalSlotClauseResult {
  // Reuse G54's complete custody, scope, SHA/revision, UTF-16 and exact
  // original-slice checks before examining any query or role candidate.
  selectS2OriginalClauseWitness(input);
  const slot = projectRequestedAnswerSlot(input.question);
  if (!slot) return result("UNPROJECTABLE_QUESTION");
  const queryWords = norm(input.question);
  if (
    queryWords.some((x) => BLOCKED_QUERY_QUALIFIERS.has(x)) ||
    queryWords.filter((x) => /^\d+$/u.test(x)).length > 3 ||
    input.question.length > 2048
  )
    return result("QUALIFIED_QUESTION_NOT_PROVABLE_BY_SIMPLE_SLOT");
  const requestedNumbers = queryWords.filter((x) => /^\d+$/u.test(x));
  const relation = norm(slot.relationAnchor);
  if (relation.length !== 1) return result("UNPROJECTABLE_QUESTION");
  const relationToken = relation[0]!;
  const bound = [
    ...new Set(
      slot.boundArgumentAnchors
        .flatMap(norm)
        .filter((x) => !STOP_ANCHOR.has(x)),
    ),
  ];
  if (bound.length === 0 || bound.length > 24)
    return result("UNPROJECTABLE_QUESTION");
  const windows = clauses(input.window.text);
  const matches: {
    start: number;
    end: number;
    text: string;
    anchors: number;
  }[] = [];
  for (const clause of windows) {
    if (
      clause.text.includes("?") ||
      clause.text.includes("¿") ||
      clause.text.length > 1200
    )
      continue;
    const words = norm(clause.text);
    if (words.length < 4 || words.some((x) => BLOCKED_SOURCE_QUALIFIERS.has(x)))
      continue;
    if (!requestedNumbers.every((x) => words.includes(x))) continue;
    const relationPositions = words.flatMap((w, i) =>
      w === relationToken ? [i] : [],
    );
    if (relationPositions.length !== 1) continue;
    const index = relationPositions[0]!;
    const before = new Set(words.slice(0, index));
    const after = new Set(words.slice(index + 1));
    const all = new Set(words);
    const overlap = bound.filter((x) => all.has(x));
    let roleMatches = false;
    switch (slot.role) {
      case "RELATION_VALUE":
        // An attribute and its named arguments must co-occur inside one
        // original clause. This is a relevance candidate, not an answer.
        roleMatches =
          overlap.length >= Math.min(2, bound.length) &&
          overlap.length + 1 >= 3;
        break;
      case "OBJECT":
      case "LOCATION":
        // Subject must precede the relation; the requested value is not
        // supplied by query text and has to follow within this clause.
        roleMatches =
          before.has(bound[0]!) &&
          after.size > 0 &&
          overlap.length >= Math.min(2, bound.length);
        break;
      case "SUBJECT":
        // The unknown subject must occur before the predicate; named
        // object/qualifier anchors must follow in the same clause.
        roleMatches =
          index > 0 &&
          after.has(bound[0]!) &&
          overlap.length >= Math.min(2, bound.length);
        break;
      default:
        roleMatches = false;
    }
    if (roleMatches)
      matches.push({
        start: clause.start,
        end: clause.end,
        text: clause.text,
        anchors: overlap.length,
      });
  }
  if (matches.length === 0) return result("NO_ROLE_ANCHOR_CLAUSE");
  // Multiple seemingly matching statements can refer to different
  // answers/conditions. Never pick the one that looks convenient.
  if (matches.length !== 1) return result("AMBIGUOUS_SOURCE_CLAUSES");
  const best = matches[0]!;
  return result("SOURCE_CLAUSE_CANDIDATE", {
    scopeId: input.scopeId,
    documentId: input.window.documentId,
    revision: input.window.revision,
    sourceSha256: input.window.sourceSha256,
    startUtf16: input.window.startUtf16 + best.start,
    endUtf16: input.window.startUtf16 + best.end,
    text: best.text,
    role: slot.role,
    matchedBoundArguments: best.anchors,
    originalBound: true,
    evidenceAdmitted: false,
    fullQuestionSemanticSupportVerified: false,
  });
}
