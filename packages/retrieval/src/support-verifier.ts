import type { SearchHit } from "@akp/contracts";
import { markdownTableEvidence } from "./markdown-table-evidence.js";
import {
  explicitFullCalendarDateBindingsMatch,
  exactSourceEntityPredicateClauseMatches,
  explicitSourceEntityIdentifiersMatch,
  markdownVisibleSource,
} from "./markdown-visible-source.js";

import {
  hasAskedDate,
  hasAskedQuantity,
  hasFiguresOf,
  samePeriod,
} from "./quantities.js";
import { comparedAs } from "./words.js";

/** Words of a list and their roots: some texts are compared by the root. */
const withRoots = (words: readonly string[]): ReadonlySet<string> =>
  new Set(words.flatMap((word) => [word, comparedAs(word)]));

/**
 * The share of what is asked that one passage has to speak of. Words are
 * compared by their root, so more of them match than when they were compared
 * whole, and less than half proved too little (docs/quality.md).
 */
const LEAST_ANCHORS = 0.5;

const ANSWERABILITY_STOPWORDS = withRoots([
  "a",
  "an",
  "and",
  "are",
  "because",
  "can",
  "como",
  "con",
  "cual",
  "cuales",
  "cuando",
  "de",
  "del",
  "debe",
  "durante",
  "el",
  "en",
  "es",
  "esta",
  "este",
  "for",
  "from",
  "how",
  "is",
  "la",
  "las",
  "los",
  "para",
  "por",
  "puede",
  "que",
  "should",
  "the",
  "un",
  "una",
  "what",
  "when",
  "where",
  "who",
  "whom",
  "whose",
  "which",
  "why",
]);

export type PassageAnswerRequirement =
  | "PROCEDURE"
  | "PREVENTION"
  | "CONDITION"
  | "RATIONALE"
  | "RULE"
  | "DEFINITION"
  | "COMPARISON"
  | "YES_NO"
  | "QUANTITY"
  | "DATE_YEAR";

export type PassageAnswerCue = PassageAnswerRequirement;

export type PassageSupportReason =
  | "PASSAGE_TEXT_SUPPORT"
  | "PASSAGE_CUE_SUPPORT"
  | "CLAIM_RELATION_SUPPORT"
  | "CONCEPT_DEFINITION_SUPPORT"
  | "NO_CONCRETE_PASSAGE"
  | "ANSWER_CUE_MISMATCH"
  | "PASSAGE_SUPPORT_NOT_DEMONSTRATED";

export interface DeterministicPassageSupportPolicy {
  minimumSalientCoverage: number;
  minimumSalientOverlap: number;
}

export const DEFAULT_DETERMINISTIC_PASSAGE_SUPPORT_POLICY: DeterministicPassageSupportPolicy =
  {
    minimumSalientCoverage: 0.4,
    minimumSalientOverlap: 2,
  };

export interface ClaimRelationDiagnostics {
  eligibleClaim: boolean;
  relationExtracted: boolean;
  predicateMatched: boolean;
  subjectAnchorCount: number;
  subjectOverlap: number;
  subjectMatched: boolean;
  objectAnchorCount: number;
  objectOverlap: number;
  queryGlobalScope: boolean;
  excerptGlobalScope: boolean;
  objectOrScopeMatched: boolean;
  /** A real inverse clause is present, without any direct clause. */
  explicitlyInverseOnly: boolean;
  /** The only apparent direct role match uses tokens from separate clauses. */
  unassertedCrossClauseRelation: boolean;
  anchorCount: number;
  anchorOverlap: number;
  supported: boolean;
}

export interface DeterministicPassageSupportSignal {
  supported: boolean;
  reason: PassageSupportReason;
  passageSource: "STRUCTURAL_CONTEXT" | "EXCERPT";
  passageCharacters: number;
  excerptCharacters: number;
  supportSurfaceExtendsExcerpt: boolean;
  queryTokens: string[];
  overlapTokens: string[];
  queryCoverage: number;
  salientQueryTokens: string[];
  salientOverlapTokens: string[];
  salientCoverage: number;
  requiredAnswerCues: PassageAnswerCue[];
  matchedAnswerCues: PassageAnswerCue[];
  answerCueCoverage: number;
  vectorRank: number | null;
  claimRelationDiagnostics: ClaimRelationDiagnostics | null;
  boundedAnchorCoverage: number;
  boundedRelationRoleMatched: boolean;
  /**
   * Whether the passage keeps to what the question states exactly: its years,
   * days, figures and identifiers, the header of a table, and a figure or a
   * date when it asks for one. A model that reads the passage may say that it
   * answers; it cannot say so against these. A yes or no is not one of the
   * answers it can read, so it never holds there.
   */
  exactFactsMatched: boolean;
}

function validFraction(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  ) {
    throw new Error(`${field} must be a finite number between 0 and 1`);
  }
  return value;
}

function validPositiveInteger(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 100
  ) {
    throw new Error(`${field} must be an integer between 1 and 100`);
  }
  return value;
}

export function resolveDeterministicPassageSupportPolicy(
  input: Partial<DeterministicPassageSupportPolicy> = {},
): DeterministicPassageSupportPolicy {
  return {
    minimumSalientCoverage: validFraction(
      input.minimumSalientCoverage ??
        DEFAULT_DETERMINISTIC_PASSAGE_SUPPORT_POLICY.minimumSalientCoverage,
      "minimumSalientCoverage",
    ),
    minimumSalientOverlap: validPositiveInteger(
      input.minimumSalientOverlap ??
        DEFAULT_DETERMINISTIC_PASSAGE_SUPPORT_POLICY.minimumSalientOverlap,
      "minimumSalientOverlap",
    ),
  };
}

export function normalizedAnswerabilityTokens(value: string): string[] {
  return [
    ...new Set(
      (
        value
          .normalize("NFKD")
          .replace(/\p{M}/gu, "")
          .toLocaleLowerCase("en-US")
          .match(/[\p{L}\p{N}]+/gu) ?? []
      ).filter((token) => token.length >= 2),
    ),
  ];
}

function normalizedMatchText(value: string): string {
  return ` ${normalizedAnswerabilityTokens(value).join(" ")} `;
}

function patternMatches(
  normalizedText: string,
  tokens: readonly string[],
  pattern: string,
): boolean {
  const prefix = pattern.endsWith("*");
  const patternTokens = normalizedAnswerabilityTokens(
    prefix ? pattern.slice(0, -1) : pattern,
  );
  if (patternTokens.length === 0) return false;

  if (!prefix) {
    return normalizedText.includes(` ${patternTokens.join(" ")} `);
  }
  if (patternTokens.length === 1) {
    return tokens.some((token) => token.startsWith(patternTokens[0]!));
  }

  const fixedTokens = patternTokens.slice(0, -1);
  const finalPrefix = patternTokens.at(-1)!;
  for (
    let index = 0;
    index <= tokens.length - patternTokens.length;
    index += 1
  ) {
    const fixedMatch = fixedTokens.every(
      (token, offset) => tokens[index + offset] === token,
    );
    if (
      fixedMatch &&
      tokens[index + fixedTokens.length]?.startsWith(finalPrefix)
    ) {
      return true;
    }
  }
  return false;
}

const QUERY_CUE_PATTERNS: Record<PassageAnswerCue, readonly string[]> = {
  PROCEDURE: ["how", "como", "de que manera", "mediante que", "procedimiento"],
  PREVENTION: [
    "avoid*",
    "prevent*",
    "duplicate*",
    "repeat*",
    "stop*",
    "not use",
    "evit*",
    "preven*",
    "duplic*",
    "repet*",
    "deten*",
    "no usar",
  ],
  CONDITION: ["when", "cuando", "under what", "en que caso", "en que casos"],
  RATIONALE: ["why", "por que", "razon", "motivo"],
  RULE: ["rule", "regla"],
  DEFINITION: ["what is", "que es", "define*", "significa*"],
  COMPARISON: [
    "compare*",
    "versus",
    "difference",
    "diferencia",
    "compar*",
    "frente a",
  ],
  YES_NO: [],
  QUANTITY: [],
  DATE_YEAR: [],
};

const PASSAGE_CUE_PATTERNS: Record<PassageAnswerCue, readonly string[]> = {
  PROCEDURE: [
    "must",
    "require*",
    "through",
    "via",
    "submit*",
    "file*",
    "apply*",
    "check*",
    "consult*",
    "persist*",
    "record*",
    "step",
    "then",
    "mediante",
    "debe",
    "requiere",
    "enviar*",
    "consult*",
    "guardar*",
    "registr*",
  ],
  PREVENTION: [
    "avoid*",
    "prevent*",
    "duplicate*",
    "repeat*",
    "twice",
    "idempot*",
    "deduplic*",
    "side effect*",
    "poor fit",
    "not recommended",
    "should not",
    "do not use",
    "reject*",
    "discard*",
    "unsuitable",
    "outweigh*",
    "evit*",
    "preven*",
    "duplic*",
    "repet*",
    "dos veces",
    "sin efectos",
    "rechaz*",
    "descart*",
    "no conviene",
  ],
  CONDITION: [
    "when",
    "if",
    "unless",
    "where",
    "under",
    "only when",
    "scenario*",
    "condition*",
    "threshold*",
    "poor fit",
    "not recommended",
    "suitable only",
    "appropriate only",
    "without",
    "in absence",
    "absent",
    "cuando",
    "si",
    "salvo",
    "donde",
    "bajo",
    "caso",
    "umbral",
    "sin",
    "sin que",
    "a falta de",
  ],
  RATIONALE: [
    "because",
    "due",
    "reason",
    "therefore",
    "tradeoff",
    "overhead",
    "complexity",
    "cost*",
    "so",
    "so that",
    "in order to",
    "to keep",
    "to preserve",
    "thereby",
    "this keep*",
    "this preserv*",
    "this prevent*",
    "this avoid*",
    "this allow*",
    "this ensur*",
    "doing so",
    "as a result",
    "leak*",
    "porque",
    "debido",
    "razon",
    "motivo",
    "sobrecarga",
    "complejidad",
    "costo*",
    "para",
    "para que",
    "con el fin de",
    "de modo que",
    "esto mantien*",
    "esto preserv*",
    "esto evit*",
    "esto permit*",
    "esto asegur*",
    "al hacerlo",
    "asi",
    "de esta forma",
    "de este modo",
    "filtr*",
  ],
  RULE: [
    "bounded",
    "limit*",
    "maximum",
    "minimum",
    "must",
    "policy",
    "rule",
    "acotad*",
    "limite",
    "maximo",
    "minimo",
    "debe",
    "politica",
    "regla",
  ],
  DEFINITION: [
    "means",
    "defined",
    "refers to",
    "consists of",
    "significa",
    "se define",
    "consiste en",
  ],
  COMPARISON: [
    "versus",
    "compared",
    "unlike",
    "tradeoff",
    "better",
    "worse",
    "prefer*",
    "rather than",
    "frente a",
    "comparad*",
    "diferencia",
    "mejor",
    "peor",
  ],
  YES_NO: [
    "is",
    "are",
    "does",
    "do",
    "can",
    "must",
    "requires",
    "require*",
    "define*",
    "determin*",
    "es",
    "son",
    "puede",
    "debe",
    "exig*",
    "requier*",
    "defin*",
    "determin*",
    "no",
    "not",
    "never",
    "nunca",
  ],
  QUANTITY: [],
  DATE_YEAR: [],
};

function identifierLikeQuery(query: string): boolean {
  const trimmed = query.trim();
  if (
    !trimmed ||
    /\s/u.test(trimmed) ||
    !/^[\p{L}\p{N}_.:/-]+$/u.test(trimmed)
  ) {
    return false;
  }
  return (
    /\d/u.test(trimmed) ||
    /[_:/.]/u.test(trimmed) ||
    (trimmed.includes("-") && trimmed === trimmed.toLocaleUpperCase("en-US"))
  );
}

const QUESTION_SHAPE_TOKENS = withRoots([
  "all",
  "are",
  "can",
  "como",
  "cuanto",
  "cuantos",
  "cuanta",
  "cuantas",
  "cual",
  "cuales",
  "cuando",
  "define",
  "defines",
  "donde",
  "do",
  "does",
  "entire",
  "enough",
  "every",
  "overall",
  "alone",
  "es",
  "exige",
  "how",
  "is",
  "many",
  "much",
  "must",
  "por",
  "que",
  "quien",
  "quienes",
  "require",
  "requires",
  "should",
  "son",
  "toda",
  "todas",
  "todo",
  "todos",
  "what",
  "when",
  "where",
  "who",
  "whom",
  "whose",
  "which",
  "why",
]);

/**
 * The word as it is compared: its root, so that "contratos" is "contrato" and
 * "message" is never "month". What another language says is not guessed here:
 * a question can come in both (`alsoAs`), and the readers know both.
 */
const canonicalSemanticToken = (token: string): string => comparedAs(token);

function semanticTokens(value: string): string[] {
  return [
    ...new Set(
      normalizedAnswerabilityTokens(value).map((token) =>
        canonicalSemanticToken(token),
      ),
    ),
  ];
}

const YES_NO_RELATION_PREDICATES = withRoots([
  "define",
  "definir",
  "determine",
  "determinar",
  "require",
  "requiere",
  "requerir",
  "exige",
  "exigir",
  "mandatory",
  "obligatorio",
  "point",
  "apuntar",
]);

const RELATION_GRAMMAR_TOKENS = withRoots([
  "using",
  "use",
  "uses",
  "used",
  "via",
  "through",
  "that",
  "or",
  "either",
  "both",
  "usando",
  "usar",
  "mediante",
  "o",
]);

const RELATION_GENERIC_SUBJECT_HEADS = withRoots([
  "model",
  "modelo",
  "pattern",
  "system",
  "framework",
  "approach",
  "enfoque",
]);

interface QueryRelationRoles {
  predicates: string[];
  subjectAnchors: string[];
  objectAnchors: string[];
}

function orderedSemanticTokens(value: string): string[] {
  return normalizedAnswerabilityTokens(value).map((token) =>
    canonicalSemanticToken(token),
  );
}

function relationAnchorEligible(token: string): boolean {
  return (
    token.length >= 2 &&
    !ANSWERABILITY_STOPWORDS.has(token) &&
    !QUESTION_SHAPE_TOKENS.has(token) &&
    !YES_NO_RELATION_PREDICATES.has(token) &&
    !RELATION_GRAMMAR_TOKENS.has(token)
  );
}

function queryYesNoRelationRoles(query: string): QueryRelationRoles | null {
  const ordered = orderedSemanticTokens(query);
  const predicateIndex = ordered.findIndex((token) =>
    YES_NO_RELATION_PREDICATES.has(token),
  );
  if (predicateIndex < 0) return null;

  const predicate = ordered[predicateIndex]!;
  const subjectAnchors = [
    ...new Set(ordered.slice(0, predicateIndex).filter(relationAnchorEligible)),
  ];
  const objectAnchors = [
    ...new Set(
      ordered.slice(predicateIndex + 1).filter(relationAnchorEligible),
    ),
  ];

  // Spanish asks with the verb first: "¿Exige Orion una revisión?".
  if (subjectAnchors.length === 0 && objectAnchors.length > 1)
    subjectAnchors.push(objectAnchors.shift()!);
  if (subjectAnchors.length === 0 || objectAnchors.length === 0) return null;
  return {
    predicates: [predicate],
    subjectAnchors,
    objectAnchors,
  };
}

function relationRolesMatch(
  evidence: string,
  relation: QueryRelationRoles,
  scopeTitle?: string,
  clauseBounded = false,
): boolean {
  const titleTokens = new Set(scopeTitle ? semanticTokens(scopeTitle) : []);
  // A multi-clause explanation may clarify a previous subject by negation
  // or anaphora, so the ordinary answerability signal retains that context.
  // However, a *directional inverse veto* must be established inside one
  // asserted clause, never by stitching names from unrelated sentences.
  const clauses = clauseBounded
    ? [
        ...new Intl.Segmenter("en", { granularity: "sentence" }).segment(
          evidence,
        ),
      ].flatMap(({ segment }) =>
        segment
          .split(/\n+/u)
          .flatMap((line) => line.split(String.fromCharCode(59))),
      )
    : [evidence];
  for (const clause of clauses) {
    const tokens = orderedSemanticTokens(clause);
    for (let index = 0; index < tokens.length; index += 1) {
      if (!relation.predicates.includes(tokens[index]!)) continue;
      const before = new Set(tokens.slice(0, index));
      const after = new Set(tokens.slice(index + 1));
      const subjectMatched = relation.subjectAnchors.some(
        (token) => before.has(token) || titleTokens.has(token),
      );
      const negationNearPredicate = tokens
        .slice(Math.max(0, index - 6), index)
        .some((token) => ["no", "not", "never", "nunca"].includes(token));
      const objectMatched = relation.objectAnchors.some(
        (token) =>
          after.has(token) || (before.has(token) && negationNearPredicate),
      );
      if (subjectMatched && objectMatched) return true;
    }
  }
  return false;
}

function orderedSubsequencePresent(
  haystack: readonly string[],
  needle: readonly string[],
): boolean {
  if (needle.length === 0) return false;
  let cursor = 0;
  for (const token of haystack) {
    if (token !== needle[cursor]) continue;
    cursor += 1;
    if (cursor === needle.length) return true;
  }
  return false;
}

function genericYesNoRelationRolesMatch(
  evidence: string,
  query: string,
): boolean {
  const queryTokens = orderedSemanticTokens(query).filter(
    (token) => !ANSWERABILITY_STOPWORDS.has(token),
  );
  // In an inverted question, do/does precedes the subject; it is not
  // part of the asserted relation in the evidence clause.
  if (["do", comparedAs("does")].includes(queryTokens[0] ?? "")) {
    queryTokens.shift();
  }
  if (queryTokens.length < 3) return false;
  return orderedSubsequencePresent(
    orderedSemanticTokens(evidence),
    queryTokens,
  );
}

function isSupportEligibleProposition(hit: SearchHit): boolean {
  return (
    hit.lifecycle === "ACTIVE" &&
    (hit.trust === "MACHINE_SUPPORTED" ||
      hit.trust === "HUMAN_REVIEWED" ||
      hit.trust === "ATTESTED") &&
    ["claim", "rule", "decision-rule"].includes(
      hit.type.trim().toLocaleLowerCase("en-US"),
    )
  );
}

function definitionIdentityMatches(
  hit: SearchHit,
  excerpt: string,
  query: string,
): boolean {
  const anchors = queryPredicateAnchors(query, ["DEFINITION"]);
  if (anchors.length === 0) return false;

  const headingPath = hit.headingPath ?? [];
  const canonicalLabels = [
    hit.title?.trim() || hit.document.title,
    headingPath[0] ?? "",
    ...(hit.document.aliases ?? []),
  ].filter((value) => value.trim().length > 0);
  const scopeTokens = new Set(canonicalLabels.flatMap(semanticTokens));
  const scopeOverlap = anchors.filter((token) => scopeTokens.has(token));
  const requiredScopeOverlap = Math.min(2, anchors.length);
  if (
    scopeOverlap.length < requiredScopeOverlap ||
    scopeOverlap.length / anchors.length < 0.6
  ) {
    return false;
  }

  const excerptTokens = new Set(semanticTokens(excerpt));
  return canonicalLabels.some((label) => {
    const identityTokens = semanticTokens(label).filter(
      (token) =>
        token.length >= 3 &&
        !ANSWERABILITY_STOPWORDS.has(token) &&
        !QUESTION_SHAPE_TOKENS.has(token),
    );
    if (identityTokens.length === 0) return false;
    const matched = identityTokens.filter((token) => excerptTokens.has(token));
    return (
      matched.length >= Math.min(2, identityTokens.length) &&
      matched.length / identityTokens.length >= 0.6
    );
  });
}

function definitionExcerptAnchorsMatch(
  excerpt: string,
  query: string,
): boolean {
  const anchors = queryPredicateAnchors(query, ["DEFINITION"]);
  if (anchors.length === 0) return false;
  const excerptTokens = new Set(semanticTokens(excerpt));
  const overlap = anchors.filter((token) => excerptTokens.has(token));
  return (
    overlap.length >= Math.min(2, anchors.length) &&
    overlap.length / anchors.length >= 0.6
  );
}

function isIntroductoryConceptDefinition(
  hit: SearchHit,
  excerpt: string,
  query: string,
  required: readonly PassageAnswerCue[],
): boolean {
  if (
    required.length !== 1 ||
    required[0] !== "DEFINITION" ||
    hit.lifecycle !== "ACTIVE" ||
    !["MACHINE_SUPPORTED", "HUMAN_REVIEWED", "ATTESTED"].includes(hit.trust) ||
    hit.type.trim().toLocaleLowerCase("en-US") !== "concept" ||
    hit.unitType !== "PARAGRAPH" ||
    !Number.isSafeInteger(hit.structuralOrder) ||
    (hit.structuralOrder ?? Number.MAX_SAFE_INTEGER) > 2 ||
    (hit.structuralOrder ?? -1) < 1 ||
    !excerpt.trim()
  ) {
    return false;
  }

  const headingPath = hit.headingPath ?? [];
  if (headingPath.length !== 1) return false;

  const excerptTokenCount = normalizedAnswerabilityTokens(excerpt).length;
  return (
    definitionIdentityMatches(hit, excerpt, query) && excerptTokenCount >= 4
  );
}

function globalRelationScopePresent(value: string): boolean {
  const normalized = normalizedMatchText(value).trim();
  return /\b(?:overall|global|globally|entire|system wide|across the system|across system|globalmente|en todo el sistema|de todo el sistema)\b/u.test(
    normalized,
  );
}

function atomicClaimRelationDiagnostics(
  hit: SearchHit,
  excerpt: string,
  query: string,
): ClaimRelationDiagnostics {
  const eligibleClaim = isSupportEligibleProposition(hit);
  const relation = queryYesNoRelationRoles(query);
  const queryAnchors = queryPredicateAnchors(query, ["YES_NO"]);
  const excerptTokens = new Set(semanticTokens(excerpt));
  const claimSubjectAnchors = relation
    ? (() => {
        const specific = relation.subjectAnchors.filter(
          (token) => !RELATION_GENERIC_SUBJECT_HEADS.has(token),
        );
        return specific.length > 0 ? specific : relation.subjectAnchors;
      })()
    : [];
  const predicateMatched =
    relation?.predicates.some((token) => excerptTokens.has(token)) ?? false;
  const subjectOverlap = claimSubjectAnchors.filter((token) =>
    excerptTokens.has(token),
  ).length;
  const objectOverlap =
    relation?.objectAnchors.filter((token) => excerptTokens.has(token))
      .length ?? 0;
  const anchorOverlap = queryAnchors.filter((token) =>
    excerptTokens.has(token),
  ).length;
  const queryGlobalScope = globalRelationScopePresent(query);
  const excerptGlobalScope = globalRelationScopePresent(excerpt);
  const minimumSubjectOverlap =
    claimSubjectAnchors.length > 0
      ? Math.min(2, claimSubjectAnchors.length)
      : 0;
  const subjectMatched =
    relation !== null && subjectOverlap >= minimumSubjectOverlap;
  const objectOrScopeMatched =
    relation !== null &&
    (objectOverlap > 0 || (queryGlobalScope && excerptGlobalScope));
  const evidenceIsQuestion = isInterrogativeEvidence(excerpt);
  // Token overlap alone can falsely support a reversed relation:
  // "B requires A" is not evidence that "A requires B". Reject the
  // demonstrably inverted ordering without requiring every legitimate
  // paraphrase to use the same English or Spanish clause structure.
  const explicitlyInverseOnly =
    relation !== null &&
    relationRolesMatch(
      excerpt,
      {
        predicates: relation.predicates,
        subjectAnchors: relation.objectAnchors,
        objectAnchors: relation.subjectAnchors,
      },
      undefined,
      true,
    ) &&
    !relationRolesMatch(excerpt, relation, undefined, true);
  // A claim may name the query subject in one catalog sentence and
  // predicate + object in a different sentence about another subject.
  // Such cross-clause token assembly must not become an asserted relation.
  // Scope this veto to claim propositions: generic descriptive passages may
  // legitimately answer via a linked, negated explanatory continuation.
  // Elliptic negated continuations can legitimately inherit the subject
  // of the preceding clause (e.g. "...; no son obligatorias"). Preserve only
  // a clause-leading negation followed by an existing question-grammar word
  // or the predicate itself. A new named actor before the predicate is NOT
  // an elliptic continuation (e.g. "No reviewers require ORION").
  const negatedEllipticContinuation =
    relation !== null &&
    [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(excerpt)]
      .flatMap(({ segment }) =>
        segment
          .split(/\n+/u)
          .flatMap((line) => line.split(String.fromCharCode(59))),
      )
      .some((clause) => {
        const tokens = orderedSemanticTokens(clause);
        return (
          ["no", "not", "never", "nunca"].includes(tokens[0] ?? "") &&
          (QUESTION_SHAPE_TOKENS.has(tokens[1] ?? "") ||
            relation.predicates.includes(tokens[1] ?? "")) &&
          tokens.some((token) => relation.predicates.includes(token))
        );
      });
  const unassertedCrossClauseRelation =
    eligibleClaim &&
    relation !== null &&
    relationRolesMatch(excerpt, relation) &&
    !relationRolesMatch(excerpt, relation, undefined, true) &&
    !negatedEllipticContinuation;
  const supported =
    eligibleClaim &&
    !evidenceIsQuestion &&
    Boolean(excerpt.trim()) &&
    relation !== null &&
    !explicitlyInverseOnly &&
    !unassertedCrossClauseRelation &&
    predicateMatched &&
    subjectMatched &&
    objectOrScopeMatched;

  return {
    eligibleClaim,
    relationExtracted: relation !== null,
    predicateMatched,
    subjectAnchorCount: claimSubjectAnchors.length,
    subjectOverlap,
    subjectMatched,
    objectAnchorCount: relation?.objectAnchors.length ?? 0,
    objectOverlap,
    queryGlobalScope,
    excerptGlobalScope,
    objectOrScopeMatched,
    explicitlyInverseOnly,
    unassertedCrossClauseRelation,
    anchorCount: queryAnchors.length,
    anchorOverlap,
    supported,
  };
}

function queryExplicitlyRequestsQuantity(query: string): boolean {
  const normalized = normalizedMatchText(query).trim();
  return (
    /\b(?:how many|how much|cuant[oa]s?)\b/u.test(normalized) ||
    /\bwhat\s+(?:does|do|did)\b.{0,80}\bcost\b/u.test(normalized) ||
    /\b(?:what|which)\s+(?:is|are|was|were)\s+(?:the|its|their)?\s*(?:(?:monthly|annual|yearly|daily|weekly|operating|operational|infrastructure|estimated|expected|total)\s+){0,4}(?:cost|price|amount)\b/u.test(
      normalized,
    ) ||
    /\bcuanto\s+cuesta\b/u.test(normalized) ||
    /\b(?:cual|cuanto|cuanta)\s+(?:es|son|fue|eran)?\s*(?:el|la|los|las)?\s*(?:(?:mensual|anual|diario|semanal|operativo|operacional|infraestructura|estimado|esperado|total)\s+){0,4}(?:costo|coste|precio|importe|monto)\b/u.test(
      normalized,
    )
  );
}

function queryExplicitlyRequestsRule(query: string): boolean {
  const normalized = normalizedMatchText(query).trim();
  return (
    /\b(?:what|which)\s+(?:rule|policy)\b/u.test(normalized) ||
    /\b(?:under|according to)\s+(?:what|which)\s+(?:rule|policy)\b/u.test(
      normalized,
    ) ||
    /\b(?:que|cual)\s+(?:regla|politica)\b/u.test(normalized)
  );
}

/**
 * The words that ask for something other than a yes or a no. In Spanish their
 * written accent tells them from the conjunctions ("que", "como"); without it
 * they ask where a clause begins, maybe behind a preposition ("¿En que
 * país...?"). In English "what" always asks, and the others do behind a
 * preposition too ("a gift from which company?") or at the end.
 */
const ASKING_WORD =
  "(?:what|which|who|whom|whose|when|where|why|how|que|cual|cuales|quien|quienes|cuant[oa]s?|como|cuando|donde)";
const PREPOSITION =
  "(?:a|ante|con|contra|de|desde|durante|en|entre|hacia|hasta|para|por|segun|según|sin|sobre|tras)";
const ENGLISH_PREPOSITION =
  "(?:about|after|at|before|between|by|during|for|from|in|into|of|on|through|to|toward|towards|under|until|with)";
const ASKS_FOR_MORE = new RegExp(
  [
    "(?<!\\p{L})(?:what|qué|cuáles|cuál|quiénes|quién|cuánt[oa]s?|cómo|cuándo|dónde|adónde)(?!\\p{L})",
    `(?:^|[¿,;:])\\s*(?:${PREPOSITION}\\s+)?${ASKING_WORD}(?!\\p{L})`,
    `(?<!\\p{L})${ENGLISH_PREPOSITION}\\s+(?:which|whom|whose|how)(?!\\p{L})`,
    `(?<!\\p{L})${ASKING_WORD}\\s*\\?\\s*$`,
  ].join("|"),
  "iu",
);

/** Whether it asks something, and is not a few loose words. */
export function asksSomething(query: string): boolean {
  return (
    isInterrogativeEvidence(query) || ASKS_FOR_MORE.test(query.normalize("NFC"))
  );
}

export function queryAnswerCues(query: string): PassageAnswerCue[] {
  if (identifierLikeQuery(query)) return [];
  const normalized = normalizedMatchText(query);
  const tokens = normalizedAnswerabilityTokens(query);
  const cues = new Set<PassageAnswerCue>();

  const quantity = queryExplicitlyRequestsQuantity(query);
  const dateYear =
    /\b(which year|what year|in what year|que ano|en que ano|which date|what date|que fecha|en que fecha)\b/u.test(
      normalized.trim(),
    );
  const yesNo =
    /^(?:\s*[¿?]?\s*)?(?:do|does|did|is|are|can|could|should|must|will|would|es|son|puede|pueden|debe|deben|define|definen|determina|determinan|exige|exigen|requiere|requieren)\b/u.test(
      normalized.trim(),
    );

  if (quantity) cues.add("QUANTITY");
  if (dateYear) cues.add("DATE_YEAR");
  if (yesNo) cues.add("YES_NO");
  if (queryExplicitlyRequestsRule(query)) cues.add("RULE");

  for (const cue of Object.keys(QUERY_CUE_PATTERNS) as PassageAnswerCue[]) {
    if (
      cue === "YES_NO" ||
      cue === "QUANTITY" ||
      cue === "DATE_YEAR" ||
      cue === "RULE"
    )
      continue;
    if (cue === "PROCEDURE" && quantity) continue;
    // "Does X define Y?" asks for a yes/no assertion about a relation; it is
    // not a request for a dictionary-style definition of Y.
    if (cue === "DEFINITION" && (yesNo || quantity || dateYear)) continue;
    if (
      QUERY_CUE_PATTERNS[cue].some((pattern) =>
        patternMatches(normalized, tokens, pattern),
      )
    ) {
      cues.add(cue);
    }
  }

  // An infinitive-led question still asks whether its relation holds.
  // It must not fall through to thematic token overlap.
  if (
    cues.size === 0 &&
    query.trim().endsWith("?") &&
    !QUESTION_SHAPE_TOKENS.has(tokens[0] ?? "") &&
    !ASKS_FOR_MORE.test(query.normalize("NFC"))
  ) {
    cues.add("YES_NO");
  }

  // "How can X be prevented/stopped?" asks for the prevention mechanism.
  // PROCEDURE is a generic interrogative cue here, not a second independent
  // predicate that the passage must prove.
  if (cues.has("PREVENTION")) cues.delete("PROCEDURE");

  return [...cues];
}

function explicitlyLinkedContinuation(sentence: string): boolean {
  const normalized = normalizedMatchText(sentence).trim();
  return /^(?:without (?:them|those|these|it)|in (?:their|its) absence|sin (?:ellos|ellas|estos|estas|eso|esos|esas)|a falta de (?:ellos|ellas|estos|estas|eso)|because of (?:this|that)|therefore|thus|consequently|this (?:keeps?|preserves?|prevents?|avoids?|allows?|ensures?)|doing so|as a result|por (?:ello|eso)|de modo que|esto (?:mantiene|preserva|evita|permite|asegura)|al hacerlo|asi|de esta forma|de este modo)\b/u.test(
    normalized,
  );
}

function isInterrogativeEvidence(value: string): boolean {
  return /[?？؟][\p{Pe}\p{Pf}"'`*_]*\s*$/u.test(value.trim());
}

function withoutInterrogativeSentences(value: string): string {
  const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  return value
    .split(/\n+/u)
    .flatMap((line) =>
      [...segmenter.segment(line)].map((part) => part.segment.trim()),
    )
    .filter((sentence) => sentence && !isInterrogativeEvidence(sentence))
    .join("\n");
}
interface PassageWindow {
  text: string;
  evidence: string;
  scopeTitle?: string;
  structuralAnswerCues?: readonly PassageAnswerCue[];
}

function withoutReferenceMarkup(passage: string): string {
  return passage
    .replace(/\[\[[^\]]+\]\]/gu, " ")
    .replace(/\[[^\]]+\]\([^)]*\)/gu, " ");
}

const TABLE_CONDITION_HEADER_PATTERNS = [
  ...QUERY_CUE_PATTERNS.CONDITION,
  ...PASSAGE_CUE_PATTERNS.CONDITION,
  "situation*",
  "situacion*",
] as const;

const TABLE_DECISION_HEADER_PATTERNS = ["decision*"] as const;

function tableHeaderMatches(
  value: string,
  patterns: readonly string[],
): boolean {
  const normalized = normalizedMatchText(value);
  const tokens = normalizedAnswerabilityTokens(value);
  if (patterns === TABLE_DECISION_HEADER_PATTERNS && tokens.length !== 1) {
    return false;
  }
  return patterns.some((pattern) =>
    patternMatches(normalized, tokens, pattern),
  );
}

function tableConditionWindows(
  passage: string,
  query: string,
): PassageWindow[] {
  const anchors = queryPredicateAnchors(query, ["CONDITION"]);
  const requiredAnchorOverlap = Math.min(2, Math.max(1, anchors.length));

  return markdownTableEvidence(passage).flatMap((table) => {
    const conditionColumns = new Set(
      table.header.cells
        .filter((cell) =>
          tableHeaderMatches(cell.source, TABLE_CONDITION_HEADER_PATTERNS),
        )
        .map((cell) => cell.columnIndex),
    );
    const decisionColumns = new Set(
      table.header.cells
        .filter((cell) =>
          tableHeaderMatches(cell.source, TABLE_DECISION_HEADER_PATTERNS),
        )
        .map((cell) => cell.columnIndex),
    );
    if (
      conditionColumns.size !== 1 ||
      decisionColumns.size !== 1 ||
      [...conditionColumns].some((column) => decisionColumns.has(column))
    )
      return [];

    return table.rows.flatMap((row) => {
      const conditionText = row.cells
        .filter((cell) => conditionColumns.has(cell.columnIndex))
        .map((cell) => cell.source)
        .join(" ")
        .trim();
      const decisionText = row.cells
        .filter((cell) => decisionColumns.has(cell.columnIndex))
        .map((cell) => cell.source)
        .join(" ")
        .trim();
      if (
        !conditionText ||
        !decisionText ||
        isInterrogativeEvidence(decisionText)
      )
        return [];

      const decisionTokens = new Set(semanticTokens(decisionText));
      const overlap = anchors.filter((token) => decisionTokens.has(token));
      const anchorCoverage =
        anchors.length === 0 ? 0 : overlap.length / anchors.length;
      if (overlap.length < requiredAnchorOverlap || anchorCoverage < 0.4) {
        return [];
      }

      return [
        {
          text: table.header.source.concat(String.fromCharCode(10), row.source),
          evidence: row.source,
          structuralAnswerCues: ["CONDITION"] as const,
        },
      ];
    });
  });
}

function passageWindows(passage: string, title?: string): PassageWindow[] {
  // Evidence for an answer predicate must stay local. A unit title may scope a
  // sentence, and an adjacent sentence may be joined only when it explicitly
  // refers back to its predecessor. For relation questions, the title may
  // identify the subject but cannot supply the predicate or object.
  // A link to a proposition is a pointer, not an assertion of its content.
  const evidentialPassage = withoutReferenceMarkup(passage);
  const sentences = evidentialPassage
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((sentence) => sentence.slice(0, 900).trim())
    .filter((sentence) => !isInterrogativeEvidence(sentence));
  const boundedSentences = sentences;
  const boundedTitle = title?.trim().slice(0, 240);
  const windows: PassageWindow[] = boundedSentences.map((sentence) => ({
    text: sentence,
    evidence: sentence,
  }));

  if (boundedTitle) {
    for (const sentence of boundedSentences) {
      windows.push({
        text: `${boundedTitle}: ${sentence}`.slice(0, 1200),
        evidence: sentence,
        scopeTitle: boundedTitle,
      });
    }
  }

  for (let index = 1; index < boundedSentences.length; index += 1) {
    const current = boundedSentences[index]!;
    if (!explicitlyLinkedContinuation(current)) continue;
    const linked = `${boundedSentences[index - 1]} ${current}`.slice(0, 1800);
    windows.push({ text: linked, evidence: linked });
    if (boundedTitle) {
      windows.push({
        text: `${boundedTitle}: ${linked}`.slice(0, 2040),
        evidence: linked,
        scopeTitle: boundedTitle,
      });
    }
  }

  const seen = new Set<string>();
  return windows.filter((window) => {
    if (!window.text || seen.has(window.text)) return false;
    seen.add(window.text);
    return true;
  });
}

const CUE_TOKENS_THAT_REMAIN_PREDICATE_ANCHORS = withRoots([
  "duplicate",
  "repeat",
]);

const PREDICATE_GRAMMAR_TOKENS = withRoots([
  "using",
  "use",
  "or",
  "either",
  "both",
  "toward",
  "rather",
  "than",
  "instead",
  "via",
  "through",
  "usando",
  "usar",
  "o",
  "hacia",
  "mediante",
]);

function queryPredicateAnchors(
  query: string,
  requirements: readonly PassageAnswerCue[],
): string[] {
  const requirementWords = new Set<string>();
  for (const requirement of requirements) {
    for (const pattern of QUERY_CUE_PATTERNS[requirement] ?? []) {
      for (const token of normalizedAnswerabilityTokens(
        pattern.replace("*", ""),
      )) {
        const canonical = canonicalSemanticToken(token);
        if (CUE_TOKENS_THAT_REMAIN_PREDICATE_ANCHORS.has(canonical)) continue;
        requirementWords.add(canonical);
      }
    }
  }
  return [
    ...new Set(
      semanticTokens(query).filter(
        (token) =>
          token.length >= 2 &&
          !ANSWERABILITY_STOPWORDS.has(token) &&
          !QUESTION_SHAPE_TOKENS.has(token) &&
          !PREDICATE_GRAMMAR_TOKENS.has(token) &&
          !requirementWords.has(token),
      ),
    ),
  ];
}

/** Quantity scope is independent of how the source spells its answer value. */
export function quantityMeasureScopeMatches(
  query: string,
  scope: string,
): boolean {
  return samePeriod(query, scope);
}

/** Whether the window has a figure of what the question asks: `quantities`. */
export function quantitativeEvidenceMatches(
  window: string,
  query: string,
  scope: string = window,
): boolean {
  return hasAskedQuantity(query, window, scope);
}

export function dateYearEvidenceMatches(
  window: string,
  query: string,
): boolean {
  return hasAskedDate(query, window);
}

export function explicitYearValues(value: string): string[] {
  return normalizedAnswerabilityTokens(value).filter((token) => {
    const year = Number(token);
    return Number.isInteger(year) && year >= 1900 && year <= 2099;
  });
}

export function explicitYearBindingsMatch(
  scope: string,
  query: string,
): boolean {
  const requested = explicitYearValues(query);
  if (requested.length === 0) return true;
  const available = new Set(normalizedAnswerabilityTokens(scope));
  return requested.every((year) => available.has(year));
}

interface ShortNumericRun {
  value: number;
  startOffset: number;
}

function asciiDigitAt(value: string, index: number): boolean {
  if (index < 0 || index >= value.length) return false;
  const code = value.charCodeAt(index);
  return code >= 48 && code <= 57;
}

function whitespaceCode(code: number): boolean {
  return (
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 32 ||
    code === 160 ||
    code === 8239
  );
}

function previousNonWhitespaceIndex(value: string, index: number): number {
  for (let cursor = index; cursor >= 0; cursor -= 1) {
    if (!whitespaceCode(value.charCodeAt(cursor))) return cursor;
  }
  return -1;
}

function nextNonWhitespaceIndex(value: string, index: number): number {
  for (let cursor = index; cursor < value.length; cursor += 1) {
    if (!whitespaceCode(value.charCodeAt(cursor))) return cursor;
  }
  return -1;
}

function shortNumericRunIsComposite(
  value: string,
  startOffset: number,
  endOffset: number,
): boolean {
  const leftCode = startOffset > 0 ? value.charCodeAt(startOffset - 1) : -1;
  const rightCode = endOffset < value.length ? value.charCodeAt(endOffset) : -1;

  if (
    leftCode === 36 ||
    leftCode === 43 ||
    leftCode === 45 ||
    leftCode === 163 ||
    leftCode === 8364 ||
    rightCode === 37 ||
    rightCode === 176
  ) {
    return true;
  }

  const separators = new Set([44, 46, 47, 58]);
  if (separators.has(leftCode)) {
    const before = previousNonWhitespaceIndex(value, startOffset - 2);
    if (asciiDigitAt(value, before)) return true;
  }
  if (separators.has(rightCode)) {
    const after = nextNonWhitespaceIndex(value, endOffset + 1);
    if (asciiDigitAt(value, after)) return true;
  }

  const before = previousNonWhitespaceIndex(value, startOffset - 1);
  const after = nextNonWhitespaceIndex(value, endOffset);
  if (
    (before >= 0 && before < startOffset - 1 && asciiDigitAt(value, before)) ||
    (after >= endOffset && after > endOffset && asciiDigitAt(value, after))
  ) {
    return true;
  }

  return false;
}

function shortNumericRuns(value: string): ShortNumericRun[] {
  const output: ShortNumericRun[] = [];
  let startOffset = -1;
  let digits = 0;
  let numericValue = 0;
  for (let index = 0; index <= value.length; index += 1) {
    const code = index < value.length ? value.charCodeAt(index) : -1;
    if (code >= 48 && code <= 57) {
      if (startOffset < 0) startOffset = index;
      digits += 1;
      if (digits <= 3) numericValue = numericValue * 10 + code - 48;
      continue;
    }
    if (
      startOffset >= 0 &&
      digits <= 3 &&
      !shortNumericRunIsComposite(value, startOffset, index)
    ) {
      output.push({ value: numericValue, startOffset });
    }
    startOffset = -1;
    digits = 0;
    numericValue = 0;
  }
  return output;
}

interface CompactNumericSelector {
  token: string;
  prefix: string;
}

function compactNumericSelectors(value: string): CompactNumericSelector[] {
  return normalizedAnswerabilityTokens(value).flatMap((token) => {
    let digitStart = token.length;
    while (digitStart > 0 && asciiDigitAt(token, digitStart - 1)) {
      digitStart -= 1;
    }
    const digitCount = token.length - digitStart;
    if (digitStart === 0 || digitCount < 1 || digitCount > 3) return [];
    return [{ token, prefix: token.slice(0, digitStart) }];
  });
}

function compactHeaderSelectorMatch(
  table: ReturnType<typeof markdownTableEvidence>[number],
  query: string,
): boolean | null {
  const requested = compactNumericSelectors(query);
  if (requested.length === 0) return null;

  const available = table.header.cells.flatMap((cell) =>
    compactNumericSelectors(cell.source),
  );
  if (available.length === 0) return null;

  const prefixes = new Set(available.map((selector) => selector.prefix));
  const relevant = requested.filter((selector) =>
    prefixes.has(selector.prefix),
  );
  if (relevant.length === 0) return null;

  const tokens = new Set(available.map((selector) => selector.token));
  return relevant.every((selector) => tokens.has(selector.token));
}

function compactTableHeaderSelectorsMatch(
  passage: string,
  query: string,
): boolean {
  let applicable = false;
  for (const table of markdownTableEvidence(passage)) {
    const result = compactHeaderSelectorMatch(table, query);
    if (result === null) continue;
    applicable = true;
    if (result) return true;
  }
  return !applicable;
}

function tableQuantityWindows(
  passage: string,
  query: string,
): PassageWindow[] | null {
  let applicable = false;
  const windows: PassageWindow[] = [];
  for (const table of markdownTableEvidence(passage)) {
    const bindings = shortNumericRuns(query).flatMap((run) => {
      const anchor = semanticTokens(query.slice(0, run.startOffset)).at(-1);
      if (!anchor) return [];
      const columns = table.header.cells
        .filter((cell) => semanticTokens(cell.source).includes(anchor))
        .map((cell) => cell.columnIndex);
      if (columns.length === 0) return [];
      return [{ value: run.value, columns: new Set(columns) }];
    });
    if (bindings.length === 0) continue;
    applicable = true;

    for (const row of table.rows) {
      const rowMatches = bindings.every((binding) =>
        row.cells.some(
          (cell) =>
            binding.columns.has(cell.columnIndex) &&
            shortNumericRuns(cell.source).some(
              (run) => run.value === binding.value,
            ),
        ),
      );
      if (!rowMatches) continue;
      windows.push({
        text: table.header.source.concat(String.fromCharCode(10), row.source),
        evidence: row.source,
      });
    }
  }
  return applicable ? windows : null;
}

function answerRequirementsMatch(
  window: string,
  query: string,
  required: readonly PassageAnswerCue[],
  relationEvidence: string = window,
  relationScopeTitle?: string,
  structuralAnswerCues: readonly PassageAnswerCue[] = [],
): {
  matched: PassageAnswerCue[];
  allMatched: boolean;
  relationRoleMatched: boolean;
} {
  const genericRequired = required.filter(
    (cue) => cue !== "YES_NO" && cue !== "QUANTITY" && cue !== "DATE_YEAR",
  );
  const genericMatched = passageAnswerCues(window, genericRequired);
  const matched = new Set<PassageAnswerCue>([
    ...genericMatched,
    ...structuralAnswerCues.filter((cue) => required.includes(cue)),
  ]);

  if (required.includes("DEFINITION") && !matched.has("DEFINITION")) {
    const normalizedWindow = normalizedMatchText(window);
    const windowTokens = new Set(semanticTokens(window));
    const definitionAnchors = queryPredicateAnchors(query, ["DEFINITION"]);
    const overlap = definitionAnchors.filter((token) =>
      windowTokens.has(token),
    );
    const copularRelation =
      /\b(is|are|means|defined|refers|consists|es|son|significa|define|consiste)\b/u.test(
        normalizedWindow.trim(),
      );
    if (
      copularRelation &&
      overlap.length >= Math.min(2, definitionAnchors.length)
    ) {
      matched.add("DEFINITION");
    }
  }

  if (
    required.includes("QUANTITY") &&
    quantitativeEvidenceMatches(window, query)
  ) {
    matched.add("QUANTITY");
  }
  if (
    required.includes("DATE_YEAR") &&
    dateYearEvidenceMatches(window, query)
  ) {
    matched.add("DATE_YEAR");
  }
  let relationRoleMatched = false;
  // An interrogative sentence can state the same subject, predicate and object
  // as the query without asserting that the relation is true. Questions are
  // therefore never evidence for a YES_NO proposition by themselves.
  const relationEvidenceIsQuestion = isInterrogativeEvidence(relationEvidence);
  if (required.includes("YES_NO") && !relationEvidenceIsQuestion) {
    const relation = queryYesNoRelationRoles(query);
    if (relation) {
      relationRoleMatched = relationRolesMatch(
        relationEvidence,
        relation,
        relationScopeTitle,
      );
      if (relationRoleMatched) matched.add("YES_NO");
    } else {
      relationRoleMatched = genericYesNoRelationRolesMatch(
        relationEvidence,
        query,
      );
      if (relationRoleMatched) matched.add("YES_NO");
    }
  }

  return {
    matched: [...matched],
    allMatched: required.every((cue) => matched.has(cue)),
    relationRoleMatched,
  };
}

function boundedPredicateSupport(
  passage: string,
  query: string,
  required: readonly PassageAnswerCue[],
  title?: string,
  allowStructuredTableCondition = false,
  allowStructuredTableQuantity = false,
): {
  supported: boolean;
  matchedAnswerCues: PassageAnswerCue[];
  anchorCoverage: number;
  semanticAnchorOverlap: string[];
  relationRoleMatched: boolean;
} {
  const anchors = queryPredicateAnchors(query, required);
  const requiredAnchorOverlap = Math.min(2, Math.max(1, anchors.length));
  let best = {
    supported: false,
    matchedAnswerCues: [] as PassageAnswerCue[],
    anchorCoverage: 0,
    semanticAnchorOverlap: [] as string[],
    relationRoleMatched: false,
  };

  const quantityWindows =
    allowStructuredTableQuantity && required.includes("QUANTITY")
      ? tableQuantityWindows(passage, query)
      : null;
  const windows =
    allowStructuredTableCondition && required.includes("CONDITION")
      ? tableConditionWindows(passage, query)
      : (quantityWindows ?? passageWindows(passage, title));

  for (const window of windows) {
    const windowTokens = new Set(semanticTokens(window.text));
    const overlap = anchors.filter((token) => windowTokens.has(token));
    const anchorCoverage =
      anchors.length === 0 ? 1 : overlap.length / anchors.length;
    const answer = answerRequirementsMatch(
      window.text,
      query,
      required,
      window.evidence,
      window.scopeTitle,
      window.structuralAnswerCues,
    );
    const boundedDefinitionRelation =
      required.includes("DEFINITION") &&
      answer.matched.includes("DEFINITION") &&
      overlap.length >= requiredAnchorOverlap;
    const enoughAnchors =
      anchors.length === 0 ||
      (overlap.length >= requiredAnchorOverlap &&
        (anchorCoverage >= LEAST_ANCHORS || boundedDefinitionRelation));
    const supported = answer.allMatched && enoughAnchors;
    if (
      supported ||
      anchorCoverage > best.anchorCoverage ||
      answer.matched.length > best.matchedAnswerCues.length
    ) {
      best = {
        supported,
        matchedAnswerCues: answer.matched,
        anchorCoverage,
        semanticAnchorOverlap: overlap,
        relationRoleMatched: answer.relationRoleMatched,
      };
    }
    if (supported) break;
  }
  return best;
}

function passageAnswerCues(
  passage: string,
  required: readonly PassageAnswerCue[],
): PassageAnswerCue[] {
  const normalized = normalizedMatchText(passage);
  const tokens = normalizedAnswerabilityTokens(passage);
  return required.filter((cue) =>
    PASSAGE_CUE_PATTERNS[cue].some((pattern) =>
      patternMatches(normalized, tokens, pattern),
    ),
  );
}

/**
 * Re-checks a bounded compact projection without treating a repeated query
 * string as its own answer. Identifier/look-up queries are supported when the
 * exact query remains present. Queries that ask for a procedure, rationale,
 * prevention rule, condition, definition or comparison must also retain the
 * corresponding answer cue outside the echoed query text.
 */
export function deterministicProjectionRetainsSupport(
  passage: string,
  query: string,
): boolean {
  const needle = query.trim();
  if (!needle || !passage.trim()) return false;

  const match = passage
    .toLocaleLowerCase("en-US")
    .indexOf(needle.toLocaleLowerCase("en-US"));
  if (match < 0) return false;

  const requiredAnswerCues = queryAnswerCues(query);
  if (requiredAnswerCues.length === 0 && identifierLikeQuery(query))
    return true;

  const passageWithoutQueryEcho =
    passage.slice(0, match) + " " + passage.slice(match + needle.length);
  return boundedPredicateSupport(
    passageWithoutQueryEcho,
    query,
    requiredAnswerCues,
  ).supported;
}

function minVectorRank(hit: SearchHit): number | null {
  const ranks = (hit.fusionContributions ?? []).flatMap((contribution) =>
    contribution.channel === "vector" &&
    Number.isInteger(contribution.rank) &&
    contribution.rank > 0
      ? [contribution.rank]
      : [],
  );
  return ranks.length ? Math.min(...ranks) : null;
}

export function verifyDeterministicPassageSupport(
  hit: SearchHit,
  query: string,
  policyInput: Partial<DeterministicPassageSupportPolicy> = {},
): DeterministicPassageSupportSignal {
  const policy = resolveDeterministicPassageSupportPolicy(policyInput);
  const excerpt = markdownVisibleSource(hit.excerpt).text.trim();
  const sourcePassage = withoutReferenceMarkup(excerpt).trim();
  const passage =
    hit.unitType === "TABLE"
      ? sourcePassage
      : withoutInterrogativeSentences(sourcePassage);
  const passageSource = "EXCERPT" as const;
  const explicitYearsMatched = explicitYearBindingsMatch(
    `${hit.title?.trim() || hit.document.title?.trim() || ""} ${passage}`,
    query,
  );
  const compactHeaderSelectorsMatched =
    hit.unitType !== "TABLE" ||
    compactTableHeaderSelectorsMatch(passage, query);
  const queryTokens = normalizedAnswerabilityTokens(query);
  const salientQueryTokens = queryTokens.filter(
    (token) => token.length >= 3 && !ANSWERABILITY_STOPWORDS.has(token),
  );
  const passageTokens = new Set(normalizedAnswerabilityTokens(passage));
  const overlapTokens = queryTokens.filter((token) => passageTokens.has(token));
  const salientOverlapTokens = salientQueryTokens.filter((token) =>
    passageTokens.has(token),
  );
  const queryCoverage =
    queryTokens.length === 0 ? 0 : overlapTokens.length / queryTokens.length;
  const salientCoverage =
    salientQueryTokens.length === 0
      ? 0
      : salientOverlapTokens.length / salientQueryTokens.length;
  const requiredAnswerCues = queryAnswerCues(query);
  const exactEntityPredicateClauseMatched =
    exactSourceEntityPredicateClauseMatches(
      query,
      passage,
      queryPredicateAnchors(query, requiredAnswerCues),
    );
  const structuredTableCondition =
    hit.unitType === "TABLE" && requiredAnswerCues.includes("CONDITION");
  const structuredTableQuantity =
    hit.unitType === "TABLE" && requiredAnswerCues.includes("QUANTITY");
  const tableSupportEligible =
    !structuredTableCondition || isSupportEligibleProposition(hit);
  const boundedSupport = boundedPredicateSupport(
    passage,
    query,
    requiredAnswerCues,
    structuredTableCondition
      ? undefined
      : hit.title?.trim() || hit.document.title?.trim() || undefined,
    structuredTableCondition,
    structuredTableQuantity,
  );
  const claimRelationDiagnostics = requiredAnswerCues.includes("YES_NO")
    ? atomicClaimRelationDiagnostics(hit, passage, query)
    : null;
  const claimRelationSupport =
    claimRelationDiagnostics?.supported === true &&
    requiredAnswerCues
      .filter((cue) => cue !== "YES_NO")
      .every((cue) => boundedSupport.matchedAnswerCues.includes(cue));
  const explicitDefinitionSupport =
    boundedSupport.matchedAnswerCues.includes("DEFINITION") &&
    definitionExcerptAnchorsMatch(passage, query);
  const definitionEvidenceEligible =
    !requiredAnswerCues.includes("DEFINITION") ||
    explicitDefinitionSupport ||
    definitionIdentityMatches(hit, passage, query);
  const conceptDefinitionSupport =
    !explicitDefinitionSupport &&
    definitionEvidenceEligible &&
    isIntroductoryConceptDefinition(hit, passage, query, requiredAnswerCues);
  const matchedAnswerCues = [
    ...new Set<PassageAnswerCue>([
      ...boundedSupport.matchedAnswerCues,
      ...(claimRelationSupport ? (["YES_NO"] as const) : []),
      ...(conceptDefinitionSupport ? (["DEFINITION"] as const) : []),
    ]),
  ];
  const answerCueCoverage =
    requiredAnswerCues.length === 0
      ? 1
      : matchedAnswerCues.length / requiredAnswerCues.length;
  const vectorRank = minVectorRank(hit);
  const requiredOverlap = Math.min(
    policy.minimumSalientOverlap,
    Math.max(1, salientQueryTokens.length),
  );
  const semanticTextSupport =
    requiredAnswerCues.length === 0 &&
    boundedSupport.supported &&
    boundedSupport.semanticAnchorOverlap.length >=
      Math.min(2, Math.max(1, queryPredicateAnchors(query, []).length));
  const strongTextSupport =
    passage.length > 0 &&
    boundedSupport.supported &&
    ((salientQueryTokens.length > 0 &&
      salientOverlapTokens.length >= requiredOverlap &&
      salientCoverage >= policy.minimumSalientCoverage) ||
      semanticTextSupport);
  const cueSemanticSupport =
    passage.length > 0 &&
    requiredAnswerCues.length > 0 &&
    boundedSupport.supported &&
    boundedSupport.semanticAnchorOverlap.length > 0;

  // A yes/no answer must still be about everything the question names: an
  // acronym, or a word with a capital inside the sentence.
  // The bounded evidence or its title may identify an entity; neighboring
  // document sections cannot supply an absent entity.
  const queryNames = requiredAnswerCues.includes("YES_NO")
    ? [
        ...(query.match(/\b[A-Z][A-Z0-9]{1,}\b/gu) ?? []),
        ...(query === query.toLocaleUpperCase("en-US")
          ? []
          : (query.match(/(?<=[\p{L}\p{N},]\s)\p{Lu}\p{Ll}[\p{L}\p{N}]*/gu) ??
            [])),
      ].flatMap(normalizedAnswerabilityTokens)
    : [];
  const evidenceScopeTokens = new Set(
    normalizedAnswerabilityTokens(
      `${hit.title?.trim() || hit.document.title?.trim() || ""} ${passage}`,
    ),
  );
  const namesMatched = queryNames.every((token) =>
    evidenceScopeTokens.has(token.toLocaleLowerCase("en-US")),
  );
  const yesNoRelationEligible =
    (!requiredAnswerCues.includes("YES_NO") ||
      boundedSupport.relationRoleMatched ||
      claimRelationSupport) &&
    claimRelationDiagnostics?.explicitlyInverseOnly !== true &&
    claimRelationDiagnostics?.unassertedCrossClauseRelation !== true;
  const figuresMatched = hasFiguresOf(
    query,
    `${hit.title?.trim() || hit.document.title?.trim() || ""} ${passage}`,
  );
  const hasWords = [...passageTokens].some(
    (token) => !ANSWERABILITY_STOPWORDS.has(token),
  );
  let reason: PassageSupportReason;
  // Reference markup may leave punctuation behind. Titles can scope real
  // assertions, but cannot turn a bare period or list marker into evidence.
  if (!hasWords) {
    reason = "NO_CONCRETE_PASSAGE";
  } else if (!explicitYearsMatched || !figuresMatched) {
    reason = "PASSAGE_SUPPORT_NOT_DEMONSTRATED";
  } else if (!explicitFullCalendarDateBindingsMatch(query, passage)) {
    // A requested full day cannot inherit a different day in the same year.
    // This necessary original-passage binding is not semantic attribution.
    reason = "PASSAGE_SUPPORT_NOT_DEMONSTRATED";
  } else if (!explicitSourceEntityIdentifiersMatch(query, passage)) {
    // Never use a different numbered entity's value as the requested one.
    reason = "PASSAGE_SUPPORT_NOT_DEMONSTRATED";
  } else if (!exactEntityPredicateClauseMatched) {
    // The target's unrelated mention in another clause cannot supply
    // another numbered entity's predicate or measured value.
    reason = "PASSAGE_SUPPORT_NOT_DEMONSTRATED";
  } else if (!compactHeaderSelectorsMatched) {
    reason = "PASSAGE_SUPPORT_NOT_DEMONSTRATED";
  } else if (!tableSupportEligible) {
    reason = "PASSAGE_SUPPORT_NOT_DEMONSTRATED";
  } else if (!definitionEvidenceEligible) {
    reason = "ANSWER_CUE_MISMATCH";
  } else if (
    !yesNoRelationEligible &&
    requiredAnswerCues.length > matchedAnswerCues.length
  ) {
    reason = "ANSWER_CUE_MISMATCH";
  } else if (!namesMatched || !yesNoRelationEligible) {
    reason = "PASSAGE_SUPPORT_NOT_DEMONSTRATED";
  } else if (strongTextSupport) {
    reason = "PASSAGE_TEXT_SUPPORT";
  } else if (cueSemanticSupport) {
    reason = "PASSAGE_CUE_SUPPORT";
  } else if (claimRelationSupport) {
    reason = "CLAIM_RELATION_SUPPORT";
  } else if (conceptDefinitionSupport) {
    reason = "CONCEPT_DEFINITION_SUPPORT";
  } else if (
    requiredAnswerCues.length > 0 &&
    matchedAnswerCues.length < requiredAnswerCues.length
  ) {
    reason = "ANSWER_CUE_MISMATCH";
  } else {
    reason = "PASSAGE_SUPPORT_NOT_DEMONSTRATED";
  }

  const exactFactsMatched =
    hasWords &&
    explicitYearsMatched &&
    figuresMatched &&
    explicitFullCalendarDateBindingsMatch(query, passage) &&
    explicitSourceEntityIdentifiersMatch(query, passage) &&
    exactEntityPredicateClauseMatched &&
    compactHeaderSelectorsMatched &&
    tableSupportEligible &&
    !requiredAnswerCues.includes("YES_NO") &&
    (!requiredAnswerCues.includes("QUANTITY") ||
      quantitativeEvidenceMatches(passage, query)) &&
    (!requiredAnswerCues.includes("DATE_YEAR") ||
      dateYearEvidenceMatches(passage, query));

  return {
    supported:
      reason === "PASSAGE_TEXT_SUPPORT" ||
      reason === "PASSAGE_CUE_SUPPORT" ||
      reason === "CLAIM_RELATION_SUPPORT" ||
      reason === "CONCEPT_DEFINITION_SUPPORT",
    reason,
    passageSource,
    passageCharacters: passage.length,
    excerptCharacters: excerpt.length,
    supportSurfaceExtendsExcerpt: false,
    queryTokens,
    overlapTokens,
    queryCoverage,
    salientQueryTokens,
    salientOverlapTokens,
    salientCoverage,
    requiredAnswerCues,
    matchedAnswerCues,
    answerCueCoverage,
    vectorRank,
    claimRelationDiagnostics,
    boundedAnchorCoverage: boundedSupport.anchorCoverage,
    boundedRelationRoleMatched: boundedSupport.relationRoleMatched,
    exactFactsMatched,
  };
}
