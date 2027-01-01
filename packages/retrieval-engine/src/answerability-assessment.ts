import type {
  ModelRoleSetting,
  ReaderRankingMode,
  SearchHit,
  VaultRetrievalSettings,
} from "@akp/contracts";
import {
  GivenPhrasings,
  retrievalAnswerabilityCandidateKey,
  type QueryTransformerPort,
  type QueryConditionedEvidenceVerifierMode,
  type QueryConditionedEvidenceVerifier,
  type LayeredEvidenceAdmissionEvaluator,
  type BoundedCrossEncoderPort,
  type RetrievalAnswerabilityAssessment,
  type Tokenizer,
  type PassageReader,
  type RetrievalAnswerabilityContext,
  assessRetrievalAnswerabilityWithVerifier,
  assessRetrievalAnswerabilityWithLayeredAdmission,
  assessRetrievalAnswerability,
  type QueryCorrectorPort,
} from "@akp/retrieval";
import {
  recordProviderActivation,
  type ProviderCapability,
} from "@akp/observability";
import {
  rankByReaderVerdicts,
  READER_RANKING_UNAVAILABLE_WARNING,
  type ReaderRankingResult,
} from "./reader-ranking.js";
import { telemetry } from "./telemetry.js";
import type {
  AdmissionMode,
  AdmissionObservation,
} from "./admission-observation.js";

export function partitionSearchHitsByAnswerability(
  hits: readonly SearchHit[],
  supportedCandidateKeys: readonly string[],
): {
  hits: SearchHit[];
  exploratoryHits: SearchHit[];
  retrievalOutcome: "SUPPORTED" | "EXPLORATORY_ONLY" | "NO_CANDIDATES";
} {
  const supportedKeys = new Set(supportedCandidateKeys);
  const supportedHits = hits.filter((hit) =>
    supportedKeys.has(retrievalAnswerabilityCandidateKey(hit)),
  );
  const exploratoryHits = hits.filter(
    (hit) => !supportedKeys.has(retrievalAnswerabilityCandidateKey(hit)),
  );
  return {
    hits: supportedHits,
    exploratoryHits,
    retrievalOutcome:
      supportedHits.length > 0
        ? "SUPPORTED"
        : exploratoryHits.length > 0
          ? "EXPLORATORY_ONLY"
          : "NO_CANDIDATES",
  };
}
export const EVIDENCE_VERIFIER_DEGRADED_WARNING =
  "EVIDENCE_VERIFIER_DEGRADED:VERIFIER_ERROR";
export function evidenceVerifierDegradationWarnings(
  answerability: Pick<RetrievalAnswerabilityAssessment, "candidateSignals">,
): string[] {
  return answerability.candidateSignals.some(
    (signal) => signal.queryConditionedEvidence?.decision === "VERIFIER_ERROR",
  )
    ? [EVIDENCE_VERIFIER_DEGRADED_WARNING]
    : [];
}
export function recordAnswerabilityDiagnostics(
  answerability: RetrievalAnswerabilityAssessment,
  surface: "search" | "context",
): void {
  for (const signal of answerability.candidateSignals) {
    const primaryContribution = [...signal.contributions].sort(
      (left, right) => left.rank - right.rank,
    )[0];
    const attributes = {
      surface,
      outcome: signal.passageSupport.supported ? "SUPPORTED" : "REJECTED",
      reason: signal.passageSupport.reason,
      channel: primaryContribution?.channel ?? "none",
      passage_source: signal.passageSupport.passageSource,
    };
    telemetry.counter("retrieval_answerability_candidate", 1, attributes);
    telemetry.histogram(
      "retrieval_answerability_candidate_rank",
      signal.candidateRank,
      attributes,
    );
    telemetry.histogram(
      "retrieval_answerability_candidate_score",
      primaryContribution?.rawScore ?? signal.finalScore,
      attributes,
    );
    telemetry.histogram(
      "retrieval_answerability_passage_salient_coverage",
      signal.textualSupport.salientCoverage,
      attributes,
    );
    telemetry.histogram(
      "retrieval_answerability_passage_cue_coverage",
      signal.passageSupport.answerCueCoverage,
      attributes,
    );
    telemetry.histogram(
      "retrieval_answerability_passage_characters",
      signal.passageSupport.passageCharacters,
      attributes,
    );
  }
}
export type QueryTransformMode = "ALWAYS" | "ON_WEAK_RETRIEVAL";

export interface RetrievalRuntimeDependencies {
  /** Opt-in, redacted evaluation hook. Never an admission authority. */
  admissionObservationSink?: (record: AdmissionObservation) => void;
  /** Active model/agent tokenizer when the runtime provides one. */
  contextTokenizer?: Tokenizer;
  /** Optional experimental query transformer, normally controlled by feature flag. */
  queryTransformer?: QueryTransformerPort;
  /** The model a space chose for the words of a search nobody understood. */
  resolveQueryCorrector?: (
    spaceId: string,
  ) => Promise<QueryCorrectorPort | undefined>;
  /** The translator a space chose, or undefined when it chose none. */
  resolveQueryTransformer?: (
    spaceId: string,
  ) => Promise<QueryTransformerPort | undefined>;
  /**
   * When Search applies the query transformer: on every query (ALWAYS), or
   * only as a corrective pass after the original query admitted nothing
   * (ON_WEAK_RETRIEVAL).
   */
  queryTransformMode?: QueryTransformMode;
  /** Optional local relevance reranker; only authorized passages are passed in. */
  crossEncoderReranker?: BoundedCrossEncoderPort;
  crossEncoderRerankMaxCandidates?: number;
  /**
   * Optional query-conditioned verifier. It is never derived implicitly from
   * an LLM provider; promotion requires explicit dependency wiring.
   */
  evidenceVerifier?: QueryConditionedEvidenceVerifier;
  /** Reads the best placed passages: it orders them and holds back. */
  passageReader?: PassageReader;
  /** Whether it also confirms the passage where it reads the answer. */
  passageReaderConfirms?: boolean;
  /** Injected verifiers default to SHADOW so evaluation cannot silently gate. */
  evidenceVerifierMode?: QueryConditionedEvidenceVerifierMode;
  evidenceVerifierMaxCandidates?: number;
  /**
   * Required by LAYERED mode, where it is the only admission authority:
   * deterministic passage heuristics are diagnostics and never admit.
   */
  evidenceAdmissionPipeline?: LayeredEvidenceAdmissionEvaluator;
  /** Query-level abstention; meaningful only in LAYERED mode. */
  evidenceAdmissionMinDistinctDocuments?: number;
  evidenceAdmissionAbstainOnConflict?: boolean;
  /**
   * Deployment default for Reader-informed ranking (OFF unless configured);
   * a knowledge base's `reader.rankingMode` overrides it per request.
   */
  readerRankingMode?: ReaderRankingMode;
  /**
   * Resolves the Reader one request runs with: the space's EVIDENCE_READER
   * model, also where the deployment has no Reader of its own, and the
   * knowledge base's read-passage budget. Absent when one was injected.
   */
  resolveRequestReader?: (input: {
    spaceId: string;
    reader: VaultRetrievalSettings["reader"];
    /** An unsaved Reader model under test, in place of the space's choice. */
    readerRole?: ModelRoleSetting;
  }) => Promise<RequestReaderOverrides>;
}

/** What a request-specific Reader replaces in the deployment dependencies. */
export type RequestReaderOverrides = Partial<
  Pick<
    RetrievalRuntimeDependencies,
    "evidenceVerifier" | "evidenceAdmissionPipeline" | "evidenceVerifierMode"
  >
>;

/**
 * The dependencies one Search or Context request runs with: the space's
 * Reader choice and the knowledge base's Reader and query-transform settings
 * over the deployment's. Both surfaces call this, so one question is admitted and
 * ranked the same way on each.
 */
export async function retrievalDependenciesForRequest(
  dependencies: RetrievalRuntimeDependencies,
  input: {
    spaceId: string;
    settings: VaultRetrievalSettings;
    readerRole?: ModelRoleSetting | undefined;
    /** The question in other words, by whoever asks. */
    alsoAs?: readonly string[] | undefined;
  },
): Promise<RetrievalRuntimeDependencies> {
  const reader = input.settings.reader;
  const overrides = dependencies.resolveRequestReader
    ? await dependencies.resolveRequestReader({
        spaceId: input.spaceId,
        reader,
        ...(input.readerRole ? { readerRole: input.readerRole } : {}),
      })
    : {};
  const rankingMode = reader?.rankingMode ?? dependencies.readerRankingMode;
  const transform = input.settings.queryTransform;
  const { queryTransformer: deployed, ...withoutTransformer } = dependencies;
  const said = input.alsoAs?.length
    ? new GivenPhrasings(input.alsoAs)
    : undefined;
  const queryTransformer =
    said ??
    (transform === "OFF"
      ? undefined
      : ((await dependencies.resolveQueryTransformer?.(input.spaceId)) ??
        deployed));
  return {
    ...withoutTransformer,
    ...(queryTransformer ? { queryTransformer } : {}),
    ...(said
      ? { queryTransformMode: "ALWAYS" as const }
      : transform && transform !== "OFF"
        ? { queryTransformMode: transform }
        : {}),
    ...overrides,
    ...(rankingMode ? { readerRankingMode: rankingMode } : {}),
  };
}

/**
 * Reader-informed ranking of an assessed candidate pool. It applies only
 * where Reader verdicts carry admission authority (LAYERED, or an enforcing
 * verifier); a shadow verifier never changes the order.
 */
export function applyReaderRanking(
  dependencies: RetrievalRuntimeDependencies,
  pool: readonly SearchHit[],
  assessment: Pick<RetrievalAnswerabilityAssessment, "candidateSignals">,
): ReaderRankingResult {
  const mode = dependencies.readerRankingMode ?? "OFF";
  if (mode === "OFF" || pool.length === 0)
    return { hits: [...pool], warnings: [], moved: 0 };
  const admission = admissionModeOf(dependencies);
  if (admission !== "LAYERED" && admission !== "VERIFIER_ENFORCE")
    return {
      hits: [...pool],
      warnings: [READER_RANKING_UNAVAILABLE_WARNING],
      moved: 0,
    };
  return rankByReaderVerdicts(pool, assessment, mode);
}
export function admissionModeOf(
  dependencies: RetrievalRuntimeDependencies,
): AdmissionMode {
  if (dependencies.evidenceVerifierMode === "LAYERED") return "LAYERED";
  if (!dependencies.evidenceVerifier) return "DETERMINISTIC";
  return dependencies.evidenceVerifierMode === "ENFORCE"
    ? "VERIFIER_ENFORCE"
    : "VERIFIER_SHADOW";
}
/**
 * Counter labels for an evidence verifier. The Reader is its own provider
 * class; the label drops the model, revision and threshold in the id.
 */
export function evidenceVerifierActivation(verifierId: string): {
  capability: ProviderCapability;
  provider: string;
} {
  if (verifierId.startsWith("reader:"))
    return { capability: "reader", provider: "openai-compatible-reader" };
  return {
    capability: "nli-qa",
    provider: verifierId.split(/[:@]/u, 1)[0] ?? verifierId,
  };
}

/**
 * What another document replaced is found, so that a question about that
 * edition can be answered, and never confirmed as what holds: whichever way
 * confirms passes through here.
 */
function onlyInForce(
  assessment: RetrievalAnswerabilityAssessment,
  pool: readonly SearchHit[],
): RetrievalAnswerabilityAssessment {
  const replaced = new Set(
    pool
      .filter(({ lifecycle }) => lifecycle === "SUPERSEDED")
      .map(retrievalAnswerabilityCandidateKey),
  );
  const supportedCandidateKeys = assessment.supportedCandidateKeys.filter(
    (key) => !replaced.has(key),
  );
  return supportedCandidateKeys.length ===
    assessment.supportedCandidateKeys.length
    ? assessment
    : {
        ...assessment,
        supportedCandidateKeys,
        ...(supportedCandidateKeys.length
          ? {}
          : { supported: false, reason: "SUPPORT_NOT_DEMONSTRATED" as const }),
      };
}

export async function assessCandidateAnswerability(
  dependencies: RetrievalRuntimeDependencies,
  pool: readonly SearchHit[],
  query: string,
  context: RetrievalAnswerabilityContext,
): Promise<RetrievalAnswerabilityAssessment> {
  return onlyInForce(
    await assessWithTelemetry(dependencies, pool, query, context),
    pool,
  );
}

/**
 * Applies the configured admission authority and counts the optional
 * verifier's activation: SELECTED per assessed pool, FAILED when any
 * candidate's verification errored.
 */
async function assessWithTelemetry(
  dependencies: RetrievalRuntimeDependencies,
  pool: readonly SearchHit[],
  query: string,
  context: RetrievalAnswerabilityContext,
): Promise<RetrievalAnswerabilityAssessment> {
  const verifier = dependencies.evidenceVerifier;
  if (!verifier || pool.length === 0)
    return assessWithAdmissionAuthority(dependencies, pool, query, context);
  const activation = evidenceVerifierActivation(verifier.id);
  recordProviderActivation(
    activation.capability,
    activation.provider,
    "SELECTED",
  );
  let assessment: RetrievalAnswerabilityAssessment;
  try {
    assessment = await assessWithAdmissionAuthority(
      dependencies,
      pool,
      query,
      context,
    );
  } catch (error) {
    recordProviderActivation(
      activation.capability,
      activation.provider,
      "FAILED",
    );
    throw error;
  }
  if (
    assessment.candidateSignals.some(
      (signal) =>
        signal.queryConditionedEvidence?.decision === "VERIFIER_ERROR",
    )
  )
    recordProviderActivation(
      activation.capability,
      activation.provider,
      "FAILED",
    );
  return assessment;
}

/**
 * Applies the configured admission authority to one request's candidate pool:
 * LAYERED admits only through the layered pipeline, a verifier keeps its
 * SHADOW/ENFORCE policy over the deterministic gate, and otherwise the
 * deterministic gate decides alone.
 */
async function assessWithAdmissionAuthority(
  dependencies: RetrievalRuntimeDependencies,
  pool: readonly SearchHit[],
  query: string,
  context: RetrievalAnswerabilityContext,
): Promise<RetrievalAnswerabilityAssessment> {
  const maxCandidates =
    dependencies.evidenceVerifierMaxCandidates === undefined
      ? {}
      : { maxCandidates: dependencies.evidenceVerifierMaxCandidates };
  if (dependencies.evidenceVerifierMode === "LAYERED") {
    return assessRetrievalAnswerabilityWithLayeredAdmission(
      pool,
      query,
      dependencies.evidenceAdmissionPipeline!,
      {
        ...maxCandidates,
        ...(dependencies.evidenceAdmissionMinDistinctDocuments === undefined
          ? {}
          : {
              minimumDistinctDocuments:
                dependencies.evidenceAdmissionMinDistinctDocuments,
            }),
        ...(dependencies.evidenceAdmissionAbstainOnConflict === undefined
          ? {}
          : {
              abstainOnSourceConflict:
                dependencies.evidenceAdmissionAbstainOnConflict,
            }),
      },
      {},
      context,
    );
  }
  return dependencies.evidenceVerifier
    ? assessRetrievalAnswerabilityWithVerifier(
        pool,
        query,
        dependencies.evidenceVerifier,
        {
          mode: dependencies.evidenceVerifierMode ?? "SHADOW",
          ...maxCandidates,
        },
        {},
        context,
      )
    : assessRetrievalAnswerability(pool, query, {}, context);
}
