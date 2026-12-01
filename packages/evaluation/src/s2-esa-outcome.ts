/**
 * ESA WP-03: evaluation-only outcome accounting.
 *
 * A typed outcome describes an observed disposition, NOT its truth. Authority
 * must come from upstream SOURCE/ACL checks; this module cannot grant it.
 * Private reason codes MUST NOT be returned to the HTTP client: they could
 * reveal whether a protected source exists. The public route remains unchanged.
 */
export const ESA_OUTCOMES = [
  "ANSWERED",
  "REFUTED",
  "ABSTAINED_MODEL",
  "ABSTAINED_NO_CANDIDATES",
  "CLARIFY",
  "WITHHELD_INCOMPLETE",
  "WITHHELD_CAPACITY",
  "DENIED",
  "PROVIDER_FAILURE",
  "STRUCTURE_REJECTED",
  "SOURCE_CHANGED",
] as const;

export type EsaOutcome = (typeof ESA_OUTCOMES)[number];

export type EsaPrivateReason =
  | "AUTH_SPACE"
  | "AUTH_SOURCE_READ"
  | "AUTH_VAULT_SCOPE"
  | "AUTH_PACKET"
  | "NO_CANDIDATES"
  | "TOKEN_BUDGET"
  | "PROVIDER_TIMEOUT"
  | "PROVIDER_5XX"
  | "PROVIDER_LOAD"
  | "MODEL_SCHEMA"
  | "MODEL_ABSTAINED"
  | "CLAUSE_INCOMPLETE"
  | "CLAUSE_NEEDS_CLARIFICATION"
  | "EVIDENCE_UNVERIFIED"
  | "SOURCE_REVOKED"
  | "COMPLETE_CITED_PROPOSAL";

export interface EsaOutcomeObservation {
  /** Only a trusted caller may set this after real authorization checks. */
  readonly access: "AUTHORIZED" | "DENIED";
  readonly accessFailure?:
    "AUTH_SPACE" | "AUTH_SOURCE_READ" | "AUTH_VAULT_SCOPE" | "AUTH_PACKET";
  readonly sourceChanged: boolean;
  /** Candidate count AFTER applying authorized scope, never global index hits. */
  readonly scopedCandidateCount: number | null;
  readonly capacity: "NOT_EVALUATED" | "FITS" | "EXCEEDED";
  readonly provider:
    "NOT_CALLED" | "SUCCEEDED" | "TIMEOUT" | "HTTP_5XX" | "LOAD_FAILURE";
  readonly structure: "NOT_EVALUATED" | "VALID" | "REJECTED";
  /** A clause is considered supported only by the trusted separate verifier. */
  readonly clauses: readonly {
    readonly decision:
      "ANSWER" | "REFUTATION" | "ABSTAIN" | "CLARIFY" | "INCOMPLETE";
    readonly evidenceVerified: boolean;
  }[];
}

export interface EsaClassifiedOutcome {
  readonly outcome: EsaOutcome;
  /** Sensitive: only private lab traces; never serialize this to public HTTP. */
  readonly privateReason: EsaPrivateReason;
  readonly productionAdmission: false;
  readonly releaseGateAccepted: false;
  readonly semanticGoldIndependentlyAdjudicated: false;
}

const invalid = (): never => {
  throw new Error("ESA_OUTCOME_OBSERVATION_INVALID");
};
const classified = (
  outcome: EsaOutcome,
  privateReason: EsaPrivateReason,
): EsaClassifiedOutcome => ({
  outcome,
  privateReason,
  productionAdmission: false,
  releaseGateAccepted: false,
  semanticGoldIndependentlyAdjudicated: false,
});

const validClauseDecisions = new Set([
  "ANSWER",
  "REFUTATION",
  "ABSTAIN",
  "CLARIFY",
  "INCOMPLETE",
]);

/**
 * Priority: authorization before any source-existence-dependent outcome;
 * revocation before model success; no model answer may repair an invalid
 * scope, unsupported clause or partial compound answer.
 */
export function classifyEsaOutcome(
  observation: EsaOutcomeObservation,
): EsaClassifiedOutcome {
  const x = observation;
  if (
    !x ||
    (x.access !== "DENIED" && x.access !== "AUTHORIZED") ||
    typeof x.sourceChanged !== "boolean" ||
    !["NOT_EVALUATED", "FITS", "EXCEEDED"].includes(x.capacity) ||
    ![
      "NOT_CALLED",
      "SUCCEEDED",
      "TIMEOUT",
      "HTTP_5XX",
      "LOAD_FAILURE",
    ].includes(x.provider) ||
    !["NOT_EVALUATED", "VALID", "REJECTED"].includes(x.structure) ||
    !Array.isArray(x.clauses) ||
    x.clauses.length > 4 ||
    x.clauses.some(
      (clause) =>
        !clause ||
        !validClauseDecisions.has(clause.decision) ||
        typeof clause.evidenceVerified !== "boolean",
    )
  )
    invalid();
  if (x.access === "DENIED") {
    const accessFailure = x.accessFailure;
    if (
      !accessFailure ||
      ![
        "AUTH_SPACE",
        "AUTH_SOURCE_READ",
        "AUTH_VAULT_SCOPE",
        "AUTH_PACKET",
      ].includes(accessFailure)
    )
      invalid();
    // Do not inspect or branch on source/candidate data for denied actors.
    return classified("DENIED", accessFailure!);
  }
  if (x.accessFailure) invalid();
  if (x.sourceChanged) return classified("SOURCE_CHANGED", "SOURCE_REVOKED");
  if (
    !Number.isSafeInteger(x.scopedCandidateCount) ||
    x.scopedCandidateCount! < 0 ||
    x.scopedCandidateCount! > 64
  )
    invalid();
  if (x.scopedCandidateCount === 0) {
    if (
      x.provider !== "NOT_CALLED" ||
      x.clauses.length !== 0 ||
      x.structure !== "NOT_EVALUATED"
    )
      invalid();
    return classified("ABSTAINED_NO_CANDIDATES", "NO_CANDIDATES");
  }
  if (x.capacity === "EXCEEDED") {
    if (
      x.provider !== "NOT_CALLED" ||
      x.clauses.length !== 0 ||
      x.structure !== "NOT_EVALUATED"
    )
      invalid();
    return classified("WITHHELD_CAPACITY", "TOKEN_BUDGET");
  }
  if (x.provider === "TIMEOUT")
    return classified("PROVIDER_FAILURE", "PROVIDER_TIMEOUT");
  if (x.provider === "HTTP_5XX")
    return classified("PROVIDER_FAILURE", "PROVIDER_5XX");
  if (x.provider === "LOAD_FAILURE")
    return classified("PROVIDER_FAILURE", "PROVIDER_LOAD");
  if (x.provider !== "SUCCEEDED" || x.capacity !== "FITS") invalid();
  if (x.structure === "REJECTED")
    return classified("STRUCTURE_REJECTED", "MODEL_SCHEMA");
  if (x.structure !== "VALID" || x.clauses.length === 0) invalid();
  if (x.clauses.every((clause) => clause.decision === "ABSTAIN"))
    return classified("ABSTAINED_MODEL", "MODEL_ABSTAINED");
  if (x.clauses.some((clause) => clause.decision === "CLARIFY"))
    return classified("CLARIFY", "CLAUSE_NEEDS_CLARIFICATION");
  if (
    x.clauses.some(
      (clause) =>
        clause.decision === "INCOMPLETE" || clause.decision === "ABSTAIN",
    )
  )
    return classified("WITHHELD_INCOMPLETE", "CLAUSE_INCOMPLETE");
  if (x.clauses.some((clause) => !clause.evidenceVerified))
    return classified("WITHHELD_INCOMPLETE", "EVIDENCE_UNVERIFIED");
  if (x.clauses.every((clause) => clause.decision === "REFUTATION"))
    return classified("REFUTED", "COMPLETE_CITED_PROPOSAL");
  return classified("ANSWERED", "COMPLETE_CITED_PROPOSAL");
}

export interface EsaPrivateOutcomeSample {
  /** Hash only; no question, actor, vault, source, model prose or private reason. */
  readonly caseSha256: string;
  readonly outcome: EsaOutcome;
  readonly modelInvoked: boolean;
  readonly modelAbstained: boolean;
  readonly structureRejected: boolean;
  /** Human-independent semantic correctness is a separate annotation. */
  readonly independentlyAdjudicated: boolean;
  readonly adjudicatedCorrect: boolean | null;
}

const HEX64 = /^[0-9a-f]{64}$/u;
const known = new Set<string>(ESA_OUTCOMES);
export function summarizeEsaOutcomes(
  samples: readonly EsaPrivateOutcomeSample[],
) {
  if (samples.length < 1 || samples.length > 5000)
    throw new Error("ESA_OUTCOME_SAMPLE_COUNT_INVALID");
  const counts = Object.fromEntries(
    ESA_OUTCOMES.map((outcome) => [outcome, 0]),
  ) as Record<EsaOutcome, number>;
  const seen = new Set<string>();
  let modelInvokedCount = 0;
  let modelAbstentionCount = 0;
  let structureRejectedCount = 0;
  let independentlyAdjudicatedCount = 0;
  let adjudicatedCorrectCount = 0;
  let unadjudicatedAnswersOrRefutations = 0;
  for (const s of samples) {
    if (
      !s ||
      !HEX64.test(s.caseSha256) ||
      seen.has(s.caseSha256) ||
      !known.has(s.outcome) ||
      typeof s.modelInvoked !== "boolean" ||
      typeof s.modelAbstained !== "boolean" ||
      typeof s.structureRejected !== "boolean" ||
      typeof s.independentlyAdjudicated !== "boolean" ||
      (s.adjudicatedCorrect !== null &&
        typeof s.adjudicatedCorrect !== "boolean") ||
      (s.adjudicatedCorrect !== null && !s.independentlyAdjudicated) ||
      (s.independentlyAdjudicated && s.adjudicatedCorrect === null) ||
      (s.modelAbstained && !s.modelInvoked) ||
      s.modelAbstained !== (s.outcome === "ABSTAINED_MODEL") ||
      (["DENIED", "ABSTAINED_NO_CANDIDATES", "WITHHELD_CAPACITY"].includes(
        s.outcome,
      ) &&
        s.modelInvoked) ||
      (["ANSWERED", "REFUTED", "ABSTAINED_MODEL"].includes(s.outcome) &&
        !s.modelInvoked) ||
      (s.structureRejected && !s.modelInvoked) ||
      (s.structureRejected && s.outcome !== "STRUCTURE_REJECTED") ||
      (s.outcome === "STRUCTURE_REJECTED" && !s.structureRejected)
    )
      throw new Error("ESA_OUTCOME_SAMPLE_INVALID");
    seen.add(s.caseSha256);
    counts[s.outcome] += 1;
    if (s.modelInvoked) modelInvokedCount++;
    if (s.modelAbstained) modelAbstentionCount++;
    if (s.structureRejected) structureRejectedCount++;
    if (s.independentlyAdjudicated) {
      independentlyAdjudicatedCount++;
      if (s.adjudicatedCorrect) adjudicatedCorrectCount++;
    }
    if (
      (s.outcome === "ANSWERED" || s.outcome === "REFUTED") &&
      !s.independentlyAdjudicated
    )
      unadjudicatedAnswersOrRefutations++;
  }
  const total = ESA_OUTCOMES.reduce((sum, name) => sum + counts[name], 0);
  if (total !== samples.length)
    throw new Error("ESA_OUTCOME_DENOMINATOR_MISMATCH");
  return {
    schemaVersion: "akp.s2.esa.outcome-accounting.v1" as const,
    status: "DEVELOPMENT_ONLY_NOT_RELEASE_ACCEPTANCE" as const,
    sampleCount: samples.length,
    classifiedCount: total,
    outcomes: counts,
    modelInvokedCount,
    modelAbstentionCount,
    structureRejectedCount,
    independentlyAdjudicatedCount,
    adjudicatedCorrectCount,
    unadjudicatedAnswersOrRefutations,
    independentSemanticGoldVerified: false as const,
    productionAdmission: false as const,
    releaseGateAccepted: false as const,
  };
}
