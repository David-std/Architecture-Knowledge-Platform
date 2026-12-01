import { loadVaultRetrievalSettings } from "./retrieval-settings.js";
import { createHash } from "node:crypto";
import {
  resolveSectionCandidatesShadow,
  type SectionShadowCandidate,
} from "../section-candidate-shadow.js";
import {
  notifyS2AdmissionShadow,
  type S2AdmissionShadowObservation,
  type S2AdmissionMode,
} from "../s2-admission-shadow.js";
import type { FastifyInstance } from "fastify";
import {
  intersectVaultPathPrefixes,
  normalizeVaultPathPrefix,
  pathMatchesVaultPrefix,
  PostgresAuthorizationPort,
  PostgresTemporalTruthStore,
  type AuthorizedVaultScope,
  type Postgres,
  type TruthSnapshot,
} from "@akp/postgres";
import {
  GraphRelationType,
  ContextContinuationResponse,
  ContextPacket as ContextPacketSchema,
  ContextRequest,
  SearchRequest,
  SearchWithSourceCandidatesRequest,
  type ContextPacket,
  type ContextRevisionSet,
  type ContextSection,
  type GraphPathNode,
  type GraphPathProvenance,
  type SearchHit,
  type SearchRequest as SearchInput,
} from "@akp/contracts";
import {
  assessRetrievalAnswerability,
  assessRetrievalAnswerabilityWithLayeredAdmission,
  assessRetrievalAnswerabilityWithVerifier,
  evidenceCandidateDiagnostic,
  assertionRecallSelectionReason,
  boundedAssertionRecallQuery,
  boundedUnitLexicalRecallQuery,
  BOUNDED_UNIT_RECALL_SELECTION_MARKER,
  isAssertionRecallSelectionReason,
  buildContextPacket,
  buildContextPacketPair,
  ContextPacketBudgetError,
  DETERMINISTIC_LEXICAL_RERANKER,
  contextBudgetForIntent,
  createEmbeddingProviderForGeneration,
  personalizedPageRank,
  planQuery,
  projectUnitAwareFusionCandidates,
  QueryEmbeddingService,
  rehydrateStructuralContext,
  retrievalAnswerabilityCandidateKey,
  reciprocalRankFusion,
  validateQueryTransformationResult,
  rerankSearchHitsSafely,
  rerankBoundedHitsWithCrossEncoder,
  resolvePersonalizedPageRankPolicy,
  resolveRetrievalPolicy,
  resolveSearchHitReranker,
  retrievalCandidatesToRankedChannels,
  runtimeChannelEnabled,
  toPgVector,
  type ActiveEmbeddingGenerationDescriptor,
  type GovernedLayeredPropositionPort,
  type LayeredEvidenceAdmissionEvaluator,
  type PersonalizedPageRankPolicy,
  type QueryConditionedEvidenceVerifier,
  type QueryConditionedEvidenceVerifierMode,
  type QueryPlan,
  type QueryPlannerCapabilities,
  type QueryTransformationKind,
  type QueryTransformationVariant,
  type QueryTransformerPort,
  type BoundedCrossEncoderPort,
  type RetrievalAnswerabilityAssessment,
  type RetrievalAnswerabilityContext,
  type EvidenceRetrievalStageSnapshot,
  type RetrievalCandidate,
  type RetrievalPolicyInput,
  type Tokenizer,
  type ContextContinuationPayload,
} from "@akp/retrieval";
import {
  runAuthorizedSourceDiscovery,
  sourceDiscoveryFromCandidates,
  sourceDiscoveryStillReadable,
} from "../source-passage-candidates.js";
import { observeSourcePassageEvidence } from "../source-reader-observations.js";
import { OpenTelemetryBridge, withSpan } from "@akp/observability";
import {
  actorOf,
  hasPathAccess,
  hasSpaceAccess,
  pathPrefixesForPermission,
  requirePermission,
  requirePrincipalAction,
} from "../auth.js";
import {
  resolveProjectCodeRetrieval,
  type CodeChannelCandidate,
} from "../project-code-retrieval.js";
import {
  executeApplicationReasoning,
  type ReasoningRetrievalInvocation,
} from "../reasoning-runtime.js";

const telemetry = new OpenTelemetryBridge();

type RequiredRetrievalChannel =
  "exact" | "lexical" | "vector" | "graph" | "community";

const RETRIEVAL_SPAN_NAMES: Record<RequiredRetrievalChannel, string> = {
  exact: "retrieve.exact",
  lexical: "retrieve.lexical",
  vector: "retrieve.vector",
  graph: "retrieve.graph",
  community: "retrieve.community",
};

async function observedRetrieval<T>(
  channel: RequiredRetrievalChannel,
  operation: () => Promise<T>,
): Promise<T> {
  const started = performance.now();
  try {
    return await withSpan(
      RETRIEVAL_SPAN_NAMES[channel],
      { "akp.retrieval.channel": channel },
      operation,
    );
  } finally {
    telemetry.histogram(
      "retrieval_channel_latency",
      (performance.now() - started) / 1000,
      { channel },
    );
  }
}

function recordRetrievalCandidates(
  channel: RequiredRetrievalChannel,
  count: number,
): void {
  telemetry.histogram("retrieval_candidates", count, { channel });
}

const TRUST_RANK: Record<string, number> = {
  UNVERIFIED: 0,
  MACHINE_SUPPORTED: 1,
  HUMAN_REVIEWED: 2,
  ATTESTED: 3,
};

const UNSAFE_LOCATOR_KEY =
  /^(?:source(?:uri|_uri)|local(?:path|_path)|absolute(?:path|_path)|repository(?:path|_path)|canonical(?:path|_path)|object(?:key|_key)|endpoint|host|file|url|uri)$/i;
const ABSOLUTE_LOCATOR_TOKEN =
  /(?:[A-Za-z]:[\\/]|\\\\|file:\/\/|\/(?:Users|home|tmp|var)\/)[^\s"']+/;

export type GraphDirectionPolicy = "outgoing" | "incoming" | "both";

/** Bounded policy for recursive graph expansion at the API query boundary. */
export interface GraphTraversalPolicy {
  maxHops: number;
  allowedRelationTypes: readonly GraphRelationType[];
  relationWeights: Partial<Record<GraphRelationType, number>>;
  decay: number;
  directionPolicy: GraphDirectionPolicy;
  maxPathsPerCandidate: number;
  maxCandidates: number;
}

interface GraphScope {
  vaultId: string;
  pathPrefix: string | null;
}

interface GraphTraversalRow {
  seed_document_id: string;
  seed_vault_id: string;
  target_document_id: string;
  hops: number;
  graph_score: number;
  path_document_ids: string[];
  path_relation_types: string[];
  path_directions: string[];
}

interface GraphCandidateRow {
  id: string;
  weight: number;
  candidateRevision: string;
  provenance: GraphPathProvenance[];
}

interface GraphDocumentRow {
  id: string;
  space_id: string;
  vault_id: string;
  external_id: string | null;
  path: string;
  current_revision: string;
  lifecycle: string;
  refresh_status: string;
  trust_tier: string;
}

interface ExactSearchRow {
  id: string;
  document_revision: string;
  match_reason: string;
}

interface QueryTransformContributionTrace {
  transformerId: string;
  traceId: string;
  kind: QueryTransformationKind;
  ordinal: number;
  reason: string;
}

interface LexicalSearchRow {
  id: string;
  unit_id: string | null;
  unit_type: string | null;
  document_revision: string;
  score: number;
  match_reason: string;
  query_variant_kind?: QueryTransformationKind;
  query_variant_ordinal?: number;
  query_transform_trace?: QueryTransformContributionTrace;
}

interface DocumentChannelRow {
  id: string;
  document_revision: string;
  vault_id?: string;
}

interface CommunityCandidateRow extends DocumentChannelRow {
  vault_id: string;
  community_key: string;
  community_revision: string;
  orientation_score: number;
}

interface CodeChannelRow extends DocumentChannelRow {
  match_reason?: string;
  code_support_text?: string;
  code_citations?: string[];
}

const ALL_GRAPH_RELATION_TYPES: readonly GraphRelationType[] =
  GraphRelationType.options;

const GRAPH_HARD_MAX_HOPS = 3;
const GRAPH_HARD_MAX_PATHS = 10;
const GRAPH_HARD_MAX_CANDIDATES = 100;
const GRAPH_HARD_MAX_FANOUT = 10;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function boundedNumber(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.trunc(value)));
}

function boundedNonNegativeNumber(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(100, value));
}

function normalizeGraphScopes(
  vaultIds: readonly string[],
  graphScopes:
    readonly { vaultId: string; pathPrefix: string | null }[] | undefined,
): GraphScope[] {
  const allowedVaults = new Set(vaultIds);
  const source =
    graphScopes ?? vaultIds.map((vaultId) => ({ vaultId, pathPrefix: null }));
  const scopesByVault = new Map<string, GraphScope>();
  const conflictingVaults = new Set<string>();
  for (const scope of source) {
    if (
      typeof scope?.vaultId !== "string" ||
      !allowedVaults.has(scope.vaultId) ||
      (scope.pathPrefix !== null && typeof scope.pathPrefix !== "string")
    ) {
      continue;
    }
    const pathPrefix = normalizeVaultPathPrefix(scope.pathPrefix);
    if (pathPrefix === undefined) {
      scopesByVault.delete(scope.vaultId);
      conflictingVaults.add(scope.vaultId);
      continue;
    }
    const existing = scopesByVault.get(scope.vaultId);
    if (!existing) {
      scopesByVault.set(scope.vaultId, { vaultId: scope.vaultId, pathPrefix });
      continue;
    }
    const intersection = intersectVaultPathPrefixes(
      existing.pathPrefix,
      pathPrefix,
    );
    if (intersection === undefined) {
      scopesByVault.delete(scope.vaultId);
      conflictingVaults.add(scope.vaultId);
      continue;
    }
    scopesByVault.set(scope.vaultId, {
      vaultId: scope.vaultId,
      pathPrefix: intersection,
    });
  }
  for (const vaultId of conflictingVaults) scopesByVault.delete(vaultId);
  return [...scopesByVault.values()];
}

function normalizeRawScopes(
  vaultIds: readonly string[],
  rawScopes:
    readonly { vaultId: string; pathPrefix: string | null }[] | undefined,
  requireExplicit: boolean,
): GraphScope[] {
  const allowedVaults = new Set(vaultIds);
  const source =
    rawScopes ??
    (requireExplicit
      ? []
      : vaultIds.map((vaultId) => ({ vaultId, pathPrefix: null })));
  const seen = new Set<string>();
  const normalized: GraphScope[] = [];
  for (const scope of source) {
    if (
      typeof scope?.vaultId !== "string" ||
      !allowedVaults.has(scope.vaultId) ||
      (scope.pathPrefix !== null && typeof scope.pathPrefix !== "string")
    ) {
      continue;
    }
    const pathPrefix = normalizeVaultPathPrefix(scope.pathPrefix);
    if (pathPrefix === undefined) continue;
    const key = `${scope.vaultId}:${pathPrefix ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({ vaultId: scope.vaultId, pathPrefix });
  }
  return normalized;
}

function pathAllowedByScopes(
  relativePath: string,
  vaultId: string,
  scopes: readonly GraphScope[],
): boolean {
  return scopes.some(
    (scope) =>
      scope.vaultId === vaultId &&
      pathMatchesVaultPrefix(relativePath, scope.pathPrefix),
  );
}

function rawScopesForActor(
  actor: NonNullable<ReturnType<typeof actorOf>>,
  spaceId: string,
  accessByVault: AuthorizedVaultScope["accessByVault"],
): GraphScope[] {
  const knowledgePrefixes = pathPrefixesForPermission(
    actor,
    spaceId,
    "knowledge:read",
  );
  const sourcePrefixes = pathPrefixesForPermission(
    actor,
    spaceId,
    "source:read",
  );
  const scopes: GraphScope[] = [];
  for (const [vaultId, access] of Object.entries(accessByVault)) {
    if (!access.permissions.includes("source:read")) continue;
    for (const knowledgePrefix of knowledgePrefixes) {
      for (const sourcePrefix of sourcePrefixes) {
        const actorPrefix = intersectVaultPathPrefixes(
          knowledgePrefix,
          sourcePrefix,
        );
        if (actorPrefix === undefined) continue;
        const pathPrefix = intersectVaultPathPrefixes(
          actorPrefix,
          access.pathPrefix,
        );
        if (pathPrefix === undefined) continue;
        scopes.push({ vaultId, pathPrefix });
      }
    }
  }
  return normalizeRawScopes(Object.keys(accessByVault), scopes, true);
}

function requiresSourceRead(layer: string, type: string): boolean {
  return layer === "resource" || type === "raw-resource";
}

function normalizeGraphPolicy(
  input: Partial<GraphTraversalPolicy> | undefined,
  plan: QueryPlan,
  limit: number,
): GraphTraversalPolicy {
  const maxHops = boundedNumber(
    input?.maxHops,
    boundedNumber(plan.maxGraphHops, 1, 0, GRAPH_HARD_MAX_HOPS),
    0,
    GRAPH_HARD_MAX_HOPS,
  );
  const maxPathsPerCandidate = boundedNumber(
    input?.maxPathsPerCandidate,
    3,
    1,
    GRAPH_HARD_MAX_PATHS,
  );
  const maxCandidates = boundedNumber(
    input?.maxCandidates,
    Math.max(Number.isFinite(limit) ? Math.trunc(limit) * 2 : 20, 20),
    1,
    GRAPH_HARD_MAX_CANDIDATES,
  );
  const allowedRelationTypes =
    input?.allowedRelationTypes === undefined
      ? [...ALL_GRAPH_RELATION_TYPES]
      : ALL_GRAPH_RELATION_TYPES.filter((relationType) =>
          input.allowedRelationTypes?.includes(relationType),
        );
  const relationWeights: Partial<Record<GraphRelationType, number>> = {};
  for (const relationType of ALL_GRAPH_RELATION_TYPES) {
    relationWeights[relationType] = boundedNonNegativeNumber(
      input?.relationWeights?.[relationType],
      1,
    );
  }
  const directionPolicy =
    input?.directionPolicy === "outgoing" ||
    input?.directionPolicy === "incoming" ||
    input?.directionPolicy === "both"
      ? input.directionPolicy
      : "both";
  const decay =
    typeof input?.decay === "number" && Number.isFinite(input.decay)
      ? Math.max(0, Math.min(1, input.decay))
      : 0.5;
  return {
    maxHops,
    allowedRelationTypes,
    relationWeights,
    decay,
    directionPolicy,
    maxPathsPerCandidate,
    maxCandidates,
  };
}

/** A rule-themed source or unreviewed projection must not gain mandatory selection priority. */
export function mayPrioritizeGovernedRule(input: {
  kind: string;
  layer: string;
  trust: string;
}): boolean {
  return (
    input.kind === "rule" &&
    input.trust === "HUMAN_REVIEWED" &&
    input.layer !== "source" &&
    input.layer !== "resource"
  );
}

function kindOf(
  layer: string,
  type: string,
):
  | "rule"
  | "workflow"
  | "concept"
  | "profile"
  | "decision"
  | "example"
  | "counterexample"
  | "evidence"
  | "source" {
  const value = `${layer} ${type}`.toLowerCase();
  if (value.includes("rule") || value.includes("policy")) return "rule";
  if (value.includes("workflow")) return "workflow";
  if (value.includes("profile")) return "profile";
  if (value.includes("decision") || value.includes("adr")) return "decision";
  if (value.includes("counterexample") || value.includes("contraejemplo"))
    return "counterexample";
  if (value.includes("example")) return "example";
  if (value.includes("evidence")) return "evidence";
  if (value.includes("source") || value.includes("resource")) return "source";
  return "concept";
}

export type TruthConsistencyMode = "STRICT" | "BEST_EFFORT";

export interface RetrievalTruthState {
  consistency: TruthConsistencyMode;
  snapshot: TruthSnapshot;
  changedDuringQuery: boolean;
}

export interface RetrievalExecutionOptions {
  channels?: Array<
    "context-pack" | "exact" | "lexical" | "vector" | "graph" | "raw" | "code"
  >;
  plan?: QueryPlan;
  /** Typed retrieval policy; legacy execution options remain compatible. */
  retrievalPolicy?: RetrievalPolicyInput;
  /** Runtime capability snapshot. Production callers must provide all fields. */
  plannerCapabilities?: Partial<QueryPlannerCapabilities>;
  graphPolicy?: Partial<GraphTraversalPolicy>;
  /** Optional associative expansion policy; disabled unless GRAPH_PPR is enabled. */
  pprPolicy?: Partial<PersonalizedPageRankPolicy>;
  /** Cooperative cancellation seam for bounded PPR work. */
  pprShouldCancel?: () => boolean;
  graphScopes?: Array<{ vaultId: string; pathPrefix: string | null }>;
  /** Authorized source/resource path scopes. Production callers pass these explicitly. */
  rawScopes?: Array<{ vaultId: string; pathPrefix: string | null }>;
  allowVectorForBenchmark?: boolean;
  deterministicRerank?: boolean;
  /** Server-owned optional BGE relevance rank, after scope+truth filtering. */
  crossEncoderReranker?: BoundedCrossEncoderPort;
  crossEncoderRerankMaxCandidates?: number;
  /** Reuse persisted query variants in scoped noncanonical SOURCE retrieval. */
  assistedQuerySink?: (queries: readonly string[]) => void;
  /** Optional query assistance. It never receives authorization/truth controls. */
  queryTransformer?: QueryTransformerPort;
  queryTransformMaxVariants?: number;
  queryTransformActorId?: string;
  queryTransformTraceId?: string;
  /** True only after an outer authorization boundary resolved this scope. */
  authorizationResolved?: boolean;
  /** Test/provider injection seam; production resolves the active descriptor. */
  queryEmbeddingService?: QueryEmbeddingService;
  /** Safe capability warnings accumulated without changing the legacy hit return type. */
  warningSink?: string[];
  /** Channels that reached their provider/index successfully for this request. */
  availableChannelSink?: Set<RetrievalChannel>;
  /**
   * Authorized, truth-filtered and reranked candidates before input.limit is
   * applied. The answerability layer verifies concrete passages from this pool
   * before presentation; the pool itself is never evidence by rank alone.
   */
  answerabilityCandidateSink?: (hits: readonly SearchHit[]) => void;
  /**
   * Internal-only experimental observer; never receives API request data,
   * never changes admission or ranking, and is absent in production calls.
   */
  sectionCandidateShadowSink?: (
    candidates: readonly SectionShadowCandidate[],
  ) => void;
  /** Metadata-only snapshots after scope/truth filtering; never source bytes. */
  stageDiagnosticSink?: (snapshot: EvidenceRetrievalStageSnapshot) => void;
  /**
   * Registered benchmark-only candidate pool override. It is rejected unless
   * allowVectorForBenchmark is enabled and never comes from the HTTP request.
   */
  benchmarkCandidatePoolLimit?: number;
  /** Registered benchmark-only switch for the residual assertion-recall path. */
  benchmarkDisableAssertionRecall?: boolean;
  /**
   * Experimental library-only opt-in for deterministic TABLE_ROW structured
   * lexical context. HTTP requests cannot set this option and the default path
   * remains byte-for-byte compatible with the current lexical vectors.
   */
  experimentalStructuredRowLexicalContext?: boolean;
  /** Library/test-only source-unit lexical recall experiment; never exposed as an HTTP request switch. */
  experimentalBoundedUnitLexicalRecall?: boolean;
  /**
   * BM25 ranking of authorized units in the lexical channel. Defaults to on;
   * `AKP_LEXICAL_BM25_ENABLED=false` turns it off.
   */
  lexicalBm25?: boolean;
  /** Diagnostic-only 1/2/4 sibling depth; not accepted without the opt-in. */
  experimentalBoundedUnitPerDocumentLimit?: 1 | 2 | 4;
  vaultIds?: string[];
  /** Exact, authorized Code Graph candidates resolved by the HTTP boundary. */
  codeCandidates?: CodeChannelCandidate[];
  /** Applied after policy/trust filtering so a scoped caller never receives a
   * path it is not allowed to read. */
  pathAuthorizer?: (path: string, vaultId?: string) => boolean;
  truthConsistency?: TruthConsistencyMode;
  truthStateSink?: (state: RetrievalTruthState) => void;
}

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

function recordAnswerabilityDiagnostics(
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

/** Fixed-schema local timings: stage and duration only, never query, actor or SOURCE. */
export type S2ContextPhase =
  | "AUTHORIZE_SCOPE"
  | "PLAN_INDEX"
  | "RETRIEVE"
  | "ANSWERABILITY"
  | "CONFLICT_CONTEXT"
  | "SOURCE_DISCOVERY"
  | "SOURCE_READER"
  | "PACKET_BUILD"
  | "REVALIDATE"
  | "PERSIST";
export interface S2ContextPhaseTiming {
  readonly schema: "akp.s2.context-phase-timing.dev.v1";
  readonly stage: S2ContextPhase;
  readonly elapsedMs: number;
}

/** The DEV deferral is safe to request only for explicitly configured
 * SOURCE-backed native Writer evaluations; it never grants SOURCE authority. */
export function canDeferS2ContextSourceReader(
  request: { includeSourceCandidates?: boolean; mode: string },
  flags: {
    requested: boolean;
    evaluatorAuthorized: boolean;
    shadow: boolean;
    nativeWriter: boolean;
    compact: boolean;
  },
): boolean {
  return (
    flags.requested &&
    flags.evaluatorAuthorized &&
    request.mode === "SOURCE_BACKED" &&
    request.includeSourceCandidates === true &&
    flags.shadow &&
    flags.nativeWriter &&
    flags.compact
  );
}

export interface SearchRouteDependencies {
  /** Private opt-in telemetry. No questions, identities, hashes, URLs or sources. */
  contextPhaseTimingSink?: (record: S2ContextPhaseTiming) => void;
  /** Opt-in, redacted S2 evaluator hook. Never an admission authority. */
  s2AdmissionShadowSink?: (record: S2AdmissionShadowObservation) => void;
  /** Active model/agent tokenizer when the runtime provides one. */
  contextTokenizer?: Tokenizer;
  /** Optional experimental query transformer, normally controlled by feature flag. */
  queryTransformer?: QueryTransformerPort;
  /** Optional local relevance reranker; only authorized passages are passed in. */
  crossEncoderReranker?: BoundedCrossEncoderPort;
  crossEncoderRerankMaxCandidates?: number;
  /**
   * Optional query-conditioned verifier. It is never derived implicitly from
   * an LLM provider; promotion requires explicit dependency wiring.
   */
  evidenceVerifier?: QueryConditionedEvidenceVerifier;
  /** Injected verifiers default to SHADOW so evaluation cannot silently gate. */
  evidenceVerifierMode?: QueryConditionedEvidenceVerifierMode;
  evidenceVerifierMaxCandidates?: number;
  /**
   * Required by LAYERED mode, where it is the only admission authority:
   * deterministic passage heuristics are diagnostics and never admit.
   */
  evidenceAdmissionPipeline?: LayeredEvidenceAdmissionEvaluator;
  /** Internal authorized SOURCE projector; absent from public HTTP JSON. */
  governedPropositionPort?: GovernedLayeredPropositionPort;
  /** Query-level abstention; meaningful only in LAYERED mode. */
  evidenceAdmissionMinDistinctDocuments?: number;
  evidenceAdmissionAbstainOnConflict?: boolean;
}

function s2AdmissionMode(
  dependencies: SearchRouteDependencies,
): S2AdmissionMode {
  if (dependencies.evidenceVerifierMode === "LAYERED") return "LAYERED";
  if (!dependencies.evidenceVerifier) return "DETERMINISTIC";
  return dependencies.evidenceVerifierMode === "ENFORCE"
    ? "VERIFIER_ENFORCE"
    : "VERIFIER_SHADOW";
}

/**
 * Authorization must be applied to the ORIGINAL SOURCE resolve itself, not
 * only to indexed hits upstream. A request-scoped closure binds the authenticated
 * principal/space and currently allowed vault+path before any storage lookup.
 * This does not manufacture or independently certify proposition semantics.
 */
export function scopeGovernedLayeredPropositionPort(
  port: GovernedLayeredPropositionPort | undefined,
  scope: {
    readonly principalId: string;
    readonly spaceId: string;
    readonly pathAuthorizer: (path: string, vaultId: string) => boolean;
  },
): GovernedLayeredPropositionPort | undefined {
  if (!port) return undefined;
  return {
    resolve: ({ originalQuestion, hit }) =>
      scope.pathAuthorizer(hit.document.path, hit.vaultId)
        ? port.resolve({
            originalQuestion,
            hit,
            principalId: scope.principalId,
            spaceId: scope.spaceId,
          })
        : Promise.resolve(null),
  };
}

/**
 * Applies the configured admission authority to one request's candidate pool:
 * LAYERED admits only through the layered pipeline, a verifier keeps its
 * SHADOW/ENFORCE policy over the deterministic gate, and otherwise the
 * deterministic gate decides alone.
 */
async function assessCandidateAnswerability(
  dependencies: SearchRouteDependencies,
  pool: readonly SearchHit[],
  query: string,
  context: RetrievalAnswerabilityContext,
  governedScope: {
    principalId: string;
    spaceId: string;
    pathAuthorizer: (path: string, vaultId: string) => boolean;
  },
): Promise<RetrievalAnswerabilityAssessment> {
  // Re-check the exact source path in the currently authenticated request
  // before the optional internal service can resolve its original bytes.
  // Model/client-supplied identifiers do not grant this permission.
  const scopedGovernedPort = scopeGovernedLayeredPropositionPort(
    dependencies.governedPropositionPort,
    governedScope,
  );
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
        ...(scopedGovernedPort
          ? { governedPropositionPort: scopedGovernedPort }
          : {}),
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

interface StoredContextPacketRow {
  id: string;
  space_id: string;
  corpus_revision: string;
  packet_hash: string;
  request: unknown;
  packet: unknown;
}

interface StoredContextContinuationRow extends StoredContextPacketRow {
  handle: string;
  reason: string;
  remaining_tokens: number;
  sections: unknown;
}

interface CurrentContextDocumentRow {
  id: string;
  space_id: string;
  vault_id: string;
  path: string;
  current_revision: string;
  lifecycle: string;
  refresh_status: string;
  trust_tier: string;
  layer: string;
  type: string;
}

function sameStringSet(left: readonly string[], right: readonly string[]) {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((value) => rightSet.has(value));
}

function sameAuthorizedVaultAccess(
  left: AuthorizedVaultScope["accessByVault"],
  right: AuthorizedVaultScope["accessByVault"],
): boolean {
  const leftVaultIds = Object.keys(left);
  const rightVaultIds = Object.keys(right);
  if (!sameStringSet(leftVaultIds, rightVaultIds)) return false;
  return leftVaultIds.every((vaultId) => {
    const expected = left[vaultId];
    const current = right[vaultId];
    return (
      expected !== undefined &&
      current !== undefined &&
      expected.pathPrefix === current.pathPrefix &&
      sameStringSet(expected.permissions, current.permissions)
    );
  });
}

function sameGraphScopeSet(
  left: readonly GraphScope[],
  right: readonly GraphScope[],
): boolean {
  const stable = (scopes: readonly GraphScope[]) =>
    scopes.map((scope) => `${scope.vaultId}:${scope.pathPrefix ?? ""}`);
  return sameStringSet(stable(left), stable(right));
}

function modeAllowsDocumentKind(
  mode: SearchInput["mode"],
  layer: string,
  type: string,
): boolean {
  const raw = layer === "resource" || type === "raw-resource";
  if (mode === "RAW_ONLY") return raw;
  if (mode === "COMPILED_ONLY") return !raw && layer !== "source";
  if (mode === "SOURCE_BACKED") return !raw;
  return true;
}

function modeAllowsCurrentDocument(
  mode: SearchInput["mode"],
  row: CurrentContextDocumentRow,
): boolean {
  return modeAllowsDocumentKind(mode, row.layer, row.type);
}

/**
 * Re-authorize a persisted packet snapshot at read time. A handle is not a
 * bearer credential: every vault, path, lifecycle, trust tier and revision is
 * checked again so revocation or corpus mutation fails closed.
 */
async function readableContextSnapshot(
  db: Postgres,
  actor: NonNullable<ReturnType<typeof actorOf>>,
  row: StoredContextPacketRow,
  sections: readonly ContextSection[],
): Promise<{ packet: ContextPacket; request: SearchInput } | null> {
  const packetResult = ContextPacketSchema.safeParse(row.packet);
  const requestResult = SearchRequest.safeParse(row.request);
  if (!packetResult.success || !requestResult.success) return null;
  const packet = packetResult.data;
  const contextRequest = requestResult.data;
  if (
    packet.packetId !== row.id ||
    packet.packetHash !== row.packet_hash ||
    packet.corpusRevision !== row.corpus_revision ||
    packet.scope.spaceId !== row.space_id ||
    contextRequest.spaceId !== row.space_id ||
    contextRequest.query !== packet.query ||
    contextRequest.mode !== packet.mode ||
    !sameStringSet(packet.scope.vaultIds, [
      ...new Set([
        ...(contextRequest.vaultId ? [contextRequest.vaultId] : []),
        ...contextRequest.vaultIds,
      ]),
    ]) ||
    !hasSpaceAccess(actor, row.space_id, "knowledge:read")
  ) {
    return null;
  }

  let accessByVault: AuthorizedVaultScope["accessByVault"];
  try {
    const currentScope = await new PostgresAuthorizationPort(
      db,
    ).resolveVaultScope({
      userId: actor.id,
      spaceId: row.space_id,
      permission: "knowledge:read",
      vaultIds: packet.scope.vaultIds,
      federated: packet.scope.federated,
    });
    if (!sameStringSet(currentScope.vaultIds, packet.scope.vaultIds)) {
      return null;
    }
    accessByVault = currentScope.accessByVault;
  } catch {
    return null;
  }
  const rawScopes = rawScopesForActor(actor, row.space_id, accessByVault);

  const documentIds = [
    ...new Set(sections.map((section) => section.documentId)),
  ];
  const currentDocuments =
    documentIds.length === 0
      ? { rows: [] as CurrentContextDocumentRow[] }
      : await db.pool.query<CurrentContextDocumentRow>(
          `
          select id,space_id,vault_id,path,current_revision,lifecycle,
                 refresh_status,trust_tier,layer,type
            from knowledge_documents
           where space_id=$1 and id=any($2::uuid[])
          `,
          [row.space_id, documentIds],
        );
  const currentById = new Map(
    currentDocuments.rows.map((document) => [String(document.id), document]),
  );
  const allowedLifecycles = new Set(
    contextRequest.mode === "DRAFT_INCLUDED"
      ? ["ACTIVE", "DISPUTED", "DRAFT"]
      : ["ACTIVE", "DISPUTED"],
  );
  const minimumTrust = TRUST_RANK[contextRequest.minimumTrust] ?? 1;
  for (const section of sections) {
    const current = currentById.get(section.documentId);
    const vaultAccess = accessByVault[section.vaultId];
    if (
      !current ||
      !vaultAccess ||
      current.space_id !== row.space_id ||
      current.vault_id !== section.vaultId ||
      current.path !== section.document.path ||
      current.current_revision !== section.documentRevision ||
      !allowedLifecycles.has(current.lifecycle) ||
      ["STALE_BLOCKED", "INVALID"].includes(current.refresh_status) ||
      (TRUST_RANK[current.trust_tier] ?? -1) < minimumTrust ||
      !modeAllowsCurrentDocument(contextRequest.mode, current) ||
      !pathMatchesVaultPrefix(current.path, vaultAccess.pathPrefix) ||
      !hasPathAccess(actor, row.space_id, "knowledge:read", current.path) ||
      (requiresSourceRead(current.layer, current.type) &&
        !pathAllowedByScopes(current.path, current.vault_id, rawScopes))
    ) {
      return null;
    }
  }
  if (packet.sourceDiscovery) {
    const originalRequest = ContextRequest.safeParse(row.request);
    if (
      !originalRequest.success ||
      !originalRequest.data.includeSourceCandidates ||
      !(await sourceDiscoveryStillReadable(
        db,
        actor,
        row.space_id,
        packet.query,
        packet.sourceDiscovery,
      ))
    )
      return null;
  }
  return { packet, request: contextRequest };
}

interface ActiveEmbeddingGenerationRow {
  id: string;
  space_id: string;
  vault_id: string;
  corpus_revision: string;
  provider: string;
  model: string;
  model_revision: string;
  dimensions: number;
  normalization: string;
  input_strategy: string;
  configuration_version: string;
  runtime: string;
  configuration_hash: string;
}

interface VectorSearchRow {
  generation_id: string;
  vault_id: string;
  id: string;
  unit_id: string;
  unit_type: string;
  document_revision: string;
  score: number;
  query_variant_kind?: QueryTransformationKind;
  query_variant_ordinal?: number;
  query_transform_trace?: QueryTransformContributionTrace;
}

function vectorTruthRef(row: VectorSearchRow): string {
  return `vector:${row.generation_id}:${row.unit_id}`;
}

function communityTruthRef(row: CommunityCandidateRow): string {
  return `community:${row.community_revision}:${row.community_key}`;
}

function contextFragmentTruthRef(row: DocumentChannelRow): string {
  return `context-fragment:${row.id}:${row.document_revision}`;
}

function activeDescriptor(
  row: ActiveEmbeddingGenerationRow,
): ActiveEmbeddingGenerationDescriptor {
  return {
    generationId: row.id,
    spaceId: row.space_id,
    vaultId: row.vault_id,
    corpusRevision: row.corpus_revision,
    provider: row.provider,
    model: row.model,
    modelRevision: row.model_revision,
    dimensions: Number(row.dimensions),
    normalization: row.normalization,
    inputStrategy: row.input_strategy,
    configurationVersion: row.configuration_version,
    runtime: row.runtime,
    configurationHash: row.configuration_hash,
  };
}

/**
 * Loads the query embedding model of every active vector generation, plus an
 * optional cross-encoder, so the first request does not pay the model load.
 * Uses the process-wide provider cache that Search itself uses. Errors are
 * reported, never thrown: a missing model only means a cold first request.
 */
export async function warmUpRetrievalModels(
  db: Postgres,
  options: {
    embeddings?: boolean;
    crossEncoder?: { load?: () => Promise<void> };
  } = {},
): Promise<{
  embeddingConfigurations: number;
  crossEncoder: boolean;
  errors: string[];
}> {
  const errors: string[] = [];
  let embeddingConfigurations = 0;
  if (options.embeddings !== false)
    try {
      const generations = await db.pool.query<ActiveEmbeddingGenerationRow>(
        `select distinct on (provider,model,model_revision,dimensions,normalization,
                           input_strategy,configuration_version,configuration_hash)
              id,space_id,vault_id,corpus_revision,provider,model,model_revision,
              dimensions,normalization,input_strategy,configuration_version,
              runtime,configuration_hash
         from embedding_generations
        where status='ACTIVE'`,
      );
      const service = new QueryEmbeddingService();
      for (const row of generations.rows) {
        try {
          await service.embedQuery("warm-up", activeDescriptor(row));
          embeddingConfigurations += 1;
        } catch (error) {
          errors.push(
            `embedding:${row.provider}:${error instanceof Error ? error.message : "unknown"}`,
          );
        }
      }
    } catch (error) {
      errors.push(
        `generations:${error instanceof Error ? error.message : "unknown"}`,
      );
    }
  let crossEncoder = false;
  if (options.crossEncoder?.load) {
    try {
      await options.crossEncoder.load();
      crossEncoder = true;
    } catch (error) {
      errors.push(
        `cross-encoder:${error instanceof Error ? error.message : "unknown"}`,
      );
    }
  }
  return { embeddingConfigurations, crossEncoder, errors };
}

type RetrievalChannel = NonNullable<
  RetrievalExecutionOptions["channels"]
>[number];

type IndexRevisionRow = Record<string, unknown> & {
  vault_id?: string;
  corpus_revision?: string;
};

function reasoningRevisionSetFromRows(
  spaceId: string,
  rows: readonly IndexRevisionRow[],
  retrievalConfigurationVersion: string,
  capturedAt = new Date().toISOString(),
): ContextRevisionSet {
  return {
    spaceId,
    vaults: rows
      .map((row) => ({
        vaultId: String(row.vault_id ?? ""),
        corpusRevision: String(row.corpus_revision ?? ""),
        lexicalRevision: row.lexical_revision
          ? String(row.lexical_revision)
          : null,
        vectorRevision: row.vector_revision
          ? String(row.vector_revision)
          : null,
        graphRevision: row.graph_revision ? String(row.graph_revision) : null,
        contextPackRevision: row.context_pack_revision
          ? String(row.context_pack_revision)
          : null,
        communityRevision: row.community_revision
          ? String(row.community_revision)
          : null,
      }))
      .sort((left, right) => left.vaultId.localeCompare(right.vaultId)),
    retrievalConfigurationVersion,
    capturedAt,
  };
}

export function sameReasoningRevisionSet(
  planned: ContextRevisionSet,
  current: ContextRevisionSet,
): boolean {
  const stable = (value: ContextRevisionSet) => ({
    spaceId: value.spaceId,
    retrievalConfigurationVersion: value.retrievalConfigurationVersion ?? null,
    vaults: [...value.vaults]
      .map((vault) => ({
        vaultId: vault.vaultId,
        corpusRevision: vault.corpusRevision,
        lexicalRevision: vault.lexicalRevision ?? null,
        vectorRevision: vault.vectorRevision ?? null,
        graphRevision: vault.graphRevision ?? null,
        contextPackRevision: vault.contextPackRevision ?? null,
        communityRevision: vault.communityRevision ?? null,
      }))
      .sort((left, right) => left.vaultId.localeCompare(right.vaultId)),
  });
  return JSON.stringify(stable(planned)) === JSON.stringify(stable(current));
}

function combineVaultIndexRows(rows: IndexRevisionRow[]): IndexRevisionRow {
  if (rows.length === 0) return {};
  if (rows.length === 1) return rows[0] ?? {};
  const stable = rows
    .map((row) => ({
      vaultId: String(row.vault_id ?? ""),
      corpusRevision: String(row.corpus_revision ?? ""),
    }))
    .sort((left, right) => left.vaultId.localeCompare(right.vaultId));
  const corpusRevision = `federated:${createHash("sha256")
    .update(JSON.stringify(stable))
    .digest("hex")}`;
  const result: IndexRevisionRow = {
    corpus_revision: corpusRevision,
    status: rows.every((row) => String(row.status) === "CONSISTENT")
      ? "CONSISTENT"
      : "DEGRADED",
    warnings: rows.flatMap((row) =>
      Array.isArray(row.warnings) ? row.warnings : [],
    ),
    retrieval_configuration_version: "federated-rrf-v1",
  };
  for (const field of [
    "lexical_revision",
    "vector_revision",
    "graph_revision",
    "context_pack_revision",
  ]) {
    const everyCurrent = rows.every(
      (row) =>
        String(row[field] ?? "") === String(row.corpus_revision ?? "") &&
        String(row[field] ?? "") !== "",
    );
    if (everyCurrent) {
      result[field] = corpusRevision;
      continue;
    }
    if (
      field === "vector_revision" &&
      rows.some((row) => String(row[field] ?? "") !== "")
    ) {
      const vectorRevisions = rows
        .map((row) => ({
          vaultId: String(row.vault_id ?? ""),
          revision: row[field] ? String(row[field]) : null,
        }))
        .sort((left, right) => left.vaultId.localeCompare(right.vaultId));
      result[field] = `federated-vector:${createHash("sha256")
        .update(JSON.stringify(vectorRevisions))
        .digest("hex")}`;
      continue;
    }
    result[field] = null;
  }
  return result;
}

function revisionIsCurrent(
  index: Record<string, unknown> | undefined,
  field: string,
): boolean {
  const corpus = index?.corpus_revision
    ? String(index.corpus_revision)
    : undefined;
  const revision = index?.[field] ? String(index[field]) : undefined;
  return Boolean(corpus && revision && corpus === revision);
}

export function plannerCapabilitiesForIndex(
  index: Record<string, unknown> | undefined,
  policy: {
    vectorProviderAvailable: boolean;
    communityAvailable?: boolean;
    rawAllowed: boolean;
    codeAdapterAvailable: boolean;
  },
): QueryPlannerCapabilities {
  return {
    vectorAvailable:
      policy.vectorProviderAvailable &&
      revisionIsCurrent(index, "vector_revision"),
    graphConsistent: revisionIsCurrent(index, "graph_revision"),
    communityAvailable: policy.communityAvailable === true,
    rawAllowed: policy.rawAllowed,
    codeAdapterAvailable: policy.codeAdapterAvailable,
    contextPackAvailable: revisionIsCurrent(index, "context_pack_revision"),
  };
}

function channelAllowedByMode(
  channel: RetrievalChannel,
  mode: SearchInput["mode"],
): boolean {
  if (mode === "RAW_ONLY") {
    return channel !== "code" && channel !== "context-pack";
  }
  if (mode === "COMPILED_ONLY") return channel !== "raw";
  return true;
}

/**
 * Search mode is an execution boundary in addition to intent. A RAW_ONLY
 * request must retain an authorized raw fallback even when its semantic intent
 * (for example CONCEPTUAL) normally plans only exact/lexical channels.
 *
 * Authorization remains fail-closed: this only enables the channel when the
 * plan's resolved capabilities already allow RAW retrieval. SQL raw scopes are
 * still applied before ranking/limits by queryKnowledge.
 */
export function reconcilePlanWithSearchMode(
  plan: QueryPlan,
  mode: SearchInput["mode"],
): QueryPlan {
  if (
    mode !== "RAW_ONLY" ||
    plan.capabilities.rawAllowed !== true ||
    plan.channels.includes("raw")
  ) {
    return plan;
  }
  return {
    ...plan,
    channels: [...plan.channels, "raw"],
  };
}

/**
 * One side-effect-free query planner for authenticated Search and Context.
 * Effective authorization and capabilities are resolved before this function.
 */
export function planAuthorizedKnowledgeQuery(
  input: SearchInput,
  capabilities: QueryPlannerCapabilities,
  authorizedVaultCount: number,
): QueryPlan {
  return reconcilePlanWithSearchMode(
    planQuery(input.query, {
      ...(input.intent ? { requestedIntent: input.intent } : {}),
      capabilities,
      queryShape: {
        permissionSensitiveFederated:
          input.federated || authorizedVaultCount > 1,
        ...(input.projectId ? { ticketWorkProcess: true } : {}),
        ...(input.mode === "PROJECT_CODE" ? { codeSymbolOrPath: true } : {}),
      },
    }),
    input.mode,
  );
}

function channelAllowedByCapabilities(
  channel: RetrievalChannel,
  capabilities: QueryPlannerCapabilities,
): boolean {
  switch (channel) {
    case "exact":
    case "lexical":
      return true;
    case "vector":
      return capabilities.vectorAvailable;
    case "graph":
      return capabilities.graphConsistent;
    case "raw":
      return capabilities.rawAllowed;
    case "code":
      return capabilities.codeAdapterAvailable;
    case "context-pack":
      return capabilities.contextPackAvailable;
  }
}

async function activeCommunityIndexAvailable(
  db: Postgres,
  spaceId: string,
  indexRows: readonly IndexRevisionRow[],
): Promise<boolean> {
  const expected = indexRows
    .map((row) => ({
      vaultId: String(row.vault_id ?? ""),
      corpusRevision: String(row.corpus_revision ?? ""),
      graphRevision: String(row.graph_revision ?? ""),
    }))
    .filter(
      (row) =>
        row.vaultId &&
        row.corpusRevision &&
        row.graphRevision &&
        row.corpusRevision === row.graphRevision,
    );
  if (expected.length !== indexRows.length || expected.length === 0) {
    return false;
  }
  try {
    const active = await db.pool.query<{
      vault_id: string;
      graph_revision: string;
    }>(
      `
      select vault_id,graph_revision
        from community_index_revisions
       where space_id=$1 and vault_id=any($2::uuid[])
         and status='ACTIVE' and stale=false
      `,
      [spaceId, expected.map((row) => row.vaultId)],
    );
    const byVault = new Map(
      active.rows.map((row) => [
        String(row.vault_id),
        String(row.graph_revision),
      ]),
    );
    return expected.every(
      (row) => byVault.get(row.vaultId) === row.graphRevision,
    );
  } catch {
    return false;
  }
}

async function activeVectorProviderAvailable(
  db: Postgres,
  spaceId: string,
  vaultIds: readonly string[],
): Promise<boolean> {
  if (process.env.AKP_VECTOR_ENABLED !== "true") return false;
  try {
    const generations = await db.pool.query<ActiveEmbeddingGenerationRow>(
      `
      select distinct on (g.vault_id)
             g.id,g.space_id,g.vault_id,g.corpus_revision,g.provider,g.model,
             g.model_revision,g.dimensions,g.normalization,g.input_strategy,
             g.configuration_version,g.runtime,g.configuration_hash
        from embedding_generations g
        join vault_index_revisions i
          on i.space_id=g.space_id and i.vault_id=g.vault_id
         and i.vector_revision=g.corpus_revision
       where g.space_id=$1 and g.vault_id=any($2::uuid[])
         and g.status='ACTIVE'
       order by g.vault_id,g.activated_at desc nulls last,g.created_at desc
      `,
      [spaceId, vaultIds],
    );
    return generations.rows.some((row) => {
      try {
        createEmbeddingProviderForGeneration(activeDescriptor(row));
        return true;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

export function channelsConsistentWithIndex(
  requested: Iterable<RetrievalChannel>,
  index: Record<string, unknown> | undefined,
  vectorAllowed: boolean,
): { channels: RetrievalChannel[]; warnings: string[] } {
  const channels = new Set(requested);
  const warnings: string[] = [];
  const corpus = index?.corpus_revision ? String(index.corpus_revision) : null;
  const derived: Array<[RetrievalChannel, string]> = [
    ["lexical", "lexical_revision"],
    ["graph", "graph_revision"],
    ["context-pack", "context_pack_revision"],
    ["vector", "vector_revision"],
  ];
  for (const [channel, field] of derived) {
    if (!channels.has(channel)) continue;
    const revision = index?.[field] ? String(index[field]) : null;
    if (channel === "vector" && corpus && revision && revision !== corpus) {
      warnings.push("INDEX_REVISION_STALE:vector");
      continue;
    }
    if (!corpus || !revision || revision !== corpus) {
      channels.delete(channel);
      warnings.push(`INDEX_REVISION_MISMATCH:${channel}`);
    }
  }
  if (channels.has("vector") && !vectorAllowed) {
    channels.delete("vector");
    warnings.push("VECTOR_DISABLED");
  }
  return { channels: [...channels], warnings };
}

/**
 * Reconcile planned channels with the channels that actually executed.
 *
 * A federated vector request may have a usable generation in only a subset of
 * its vaults. Vector remains effective when at least one vault completed the
 * query; it is removed only when no vault completed it.
 */
export function effectiveRetrievalChannels(
  channelState: ReturnType<typeof channelsConsistentWithIndex>,
  retrievalWarnings: readonly string[],
  availableChannels: ReadonlySet<RetrievalChannel>,
): { channels: RetrievalChannel[]; warnings: string[] } {
  const channels = new Set(channelState.channels);
  for (const channel of ["vector", "graph"] as const) {
    if (channels.has(channel) && !availableChannels.has(channel)) {
      channels.delete(channel);
    }
  }
  return {
    channels: [...channels],
    warnings: [...new Set([...channelState.warnings, ...retrievalWarnings])],
  };
}

/**
 * Evidence locators are corpus data and can contain local paths.  A
 * path-scoped caller must not receive a locator for a path outside its
 * membership prefix, even when the matched document itself is readable.
 * Synthetic `source:<uuid>` locators identify an already scoped source and
 * are not filesystem paths.
 */
export function evidenceLocatorAllowed(
  locator: unknown,
  pathAuthorizer?: (path: string) => boolean,
): boolean {
  if (!locator || typeof locator !== "object" || Array.isArray(locator)) {
    return false;
  }
  const candidate = locator as Record<string, unknown>;
  for (const [key, value] of Object.entries(candidate)) {
    if (UNSAFE_LOCATOR_KEY.test(key)) return false;
    if (typeof value === "string" && ABSOLUTE_LOCATOR_TOKEN.test(value)) {
      return false;
    }
    if (Array.isArray(value)) {
      if (
        value.some(
          (entry) =>
            (typeof entry === "string" && ABSOLUTE_LOCATOR_TOKEN.test(entry)) ||
            (entry !== null &&
              typeof entry === "object" &&
              !evidenceLocatorAllowed(entry, pathAuthorizer)),
        )
      ) {
        return false;
      }
    } else if (value && typeof value === "object") {
      if (!evidenceLocatorAllowed(value, pathAuthorizer)) return false;
    }
  }
  for (const key of ["path", "source_path", "document_path"]) {
    const value = candidate[key];
    if (typeof value !== "string") continue;
    if (value.startsWith("source:")) {
      if (
        !/^source:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          value,
        )
      ) {
        return false;
      }
      continue;
    }
    if (pathAuthorizer && !pathAuthorizer(value)) return false;
  }
  return true;
}

/** Keep only portable locator data in a retrieval response. */
export function sanitizeEvidenceLocator(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeEvidenceLocator);
  if (typeof value === "string") {
    return value.replace(
      /(?:[A-Za-z]:[\\/]|\\\\|file:\/\/|\/(?:Users|home|tmp|var)\/)[^\s"']+/g,
      "[REDACTED_PATH]",
    );
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !UNSAFE_LOCATOR_KEY.test(key))
      .map(([key, entry]) => [key, sanitizeEvidenceLocator(entry)]),
  );
}

interface AssistedRetrievalQuery {
  query: string;
  variant?: QueryTransformationVariant;
  trace?: QueryTransformContributionTrace;
}

async function transformedRetrievalQueries(input: {
  db: Postgres;
  originalQuery: string;
  intent: string;
  strategy: string;
  spaceId: string;
  vaultIds: string[];
  graphScopes: GraphScope[];
  truthSnapshot: TruthSnapshot;
  assistedChannels: string[];
  options: RetrievalExecutionOptions;
}): Promise<AssistedRetrievalQuery[]> {
  const transformer = input.options.queryTransformer;
  if (!transformer || input.assistedChannels.length === 0) {
    return [{ query: input.originalQuery }];
  }

  try {
    const transformed = validateQueryTransformationResult(
      await transformer.transform({
        originalQuery: input.originalQuery,
        intent: input.intent,
        ...(input.options.queryTransformMaxVariants === undefined
          ? {}
          : { maxVariants: input.options.queryTransformMaxVariants }),
      }),
      input.originalQuery,
      input.options.queryTransformMaxVariants,
    );

    const persisted = await input.db.pool.query<{ id: string }>(
      `
      insert into retrieval_query_traces(
        space_id,actor_id,trace_id,original_query,original_query_hash,
        intent,strategy,transformer_id,transform_kind,variants,variant_count,
        assisted_channels,vault_ids,scope,truth_snapshot
      ) values(
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12::text[],$13::uuid[],
        $14::jsonb,$15::jsonb
      )
      returning id
      `,
      [
        input.spaceId,
        input.options.queryTransformActorId ?? null,
        input.options.queryTransformTraceId ?? null,
        transformed.originalQuery,
        createHash("sha256").update(transformed.originalQuery).digest("hex"),
        input.intent,
        input.strategy,
        transformed.transformerId,
        transformed.kind,
        JSON.stringify(transformed.variants),
        transformed.variants.length,
        input.assistedChannels,
        input.vaultIds,
        JSON.stringify({
          vaultIds: input.vaultIds,
          graphScopes: input.graphScopes,
        }),
        JSON.stringify(input.truthSnapshot),
      ],
    );
    if (!persisted.rows[0]?.id) {
      input.options.warningSink?.push("QUERY_TRANSFORM_TRACE_NOT_PERSISTED");
      return [{ query: input.originalQuery }];
    }

    const traceId = persisted.rows[0].id;
    return [
      { query: input.originalQuery },
      ...transformed.variants.map((variant) => ({
        query: variant.query,
        variant,
        trace: {
          transformerId: transformed.transformerId,
          traceId,
          kind: variant.kind,
          ordinal: variant.ordinal,
          reason: variant.reason,
        },
      })),
    ];
  } catch (error) {
    const code =
      error instanceof Error ? error.message : "QUERY_TRANSFORM_FAILED";
    input.options.warningSink?.push(`QUERY_TRANSFORM_SKIPPED:${code}`);
    return [{ query: input.originalQuery }];
  }
}

function lexicalRowKey(row: LexicalSearchRow): string {
  return `${row.id}:${row.unit_id ?? ""}`;
}

function mergeLexicalRows(
  rows: readonly LexicalSearchRow[],
): LexicalSearchRow[] {
  const best = new Map<string, LexicalSearchRow>();
  for (const row of rows) {
    const key = lexicalRowKey(row);
    const current = best.get(key);
    if (
      !current ||
      Number(row.score) > Number(current.score) ||
      (Number(row.score) === Number(current.score) &&
        current.query_variant_kind !== undefined &&
        row.query_variant_kind === undefined)
    ) {
      best.set(key, row);
    }
  }
  return [...best.values()].sort(
    (left, right) =>
      Number(right.score) - Number(left.score) ||
      String(left.id).localeCompare(String(right.id)) ||
      String(left.unit_id ?? "").localeCompare(String(right.unit_id ?? "")),
  );
}

function vectorRowKey(row: VectorSearchRow): string {
  return `${row.generation_id}:${row.unit_id}`;
}

function mergeVectorRows(rows: readonly VectorSearchRow[]): VectorSearchRow[] {
  const best = new Map<string, VectorSearchRow>();
  for (const row of rows) {
    const key = vectorRowKey(row);
    const current = best.get(key);
    if (
      !current ||
      Number(row.score) > Number(current.score) ||
      (Number(row.score) === Number(current.score) &&
        current.query_variant_kind !== undefined &&
        row.query_variant_kind === undefined)
    ) {
      best.set(key, row);
    }
  }
  return [...best.values()].sort(
    (left, right) =>
      Number(right.score) - Number(left.score) ||
      String(left.id).localeCompare(String(right.id)) ||
      String(left.unit_id).localeCompare(String(right.unit_id)),
  );
}

export function internalAnswerabilityCandidateLimit(
  presentationLimit: number,
): number {
  return Math.min(200, Math.max(64, presentationLimit * 4));
}

export async function queryKnowledge(
  db: Postgres,
  input: SearchInput,
  options: RetrievalExecutionOptions = {},
): Promise<SearchHit[]> {
  if (!input.spaceId) throw new Error("SPACE_ID_REQUIRED");
  const spaceId = input.spaceId;
  const benchmarkCandidatePoolLimit = options.benchmarkCandidatePoolLimit;
  const structuredRowLexicalContext =
    options.experimentalStructuredRowLexicalContext === true;
  const boundedUnitDepth = options.experimentalBoundedUnitPerDocumentLimit ?? 2;
  if (
    ![1, 2, 4].includes(boundedUnitDepth) ||
    (options.experimentalBoundedUnitPerDocumentLimit !== undefined &&
      options.experimentalBoundedUnitLexicalRecall !== true)
  ) {
    throw new Error("EXPERIMENTAL_BOUNDED_UNIT_DEPTH_INVALID");
  }
  if (
    (benchmarkCandidatePoolLimit !== undefined ||
      options.benchmarkDisableAssertionRecall === true) &&
    !options.allowVectorForBenchmark
  ) {
    throw new Error("BENCHMARK_RETRIEVAL_OVERRIDE_NOT_ALLOWED");
  }
  if (benchmarkCandidatePoolLimit !== undefined) {
    if (
      !Number.isSafeInteger(benchmarkCandidatePoolLimit) ||
      benchmarkCandidatePoolLimit < 1 ||
      benchmarkCandidatePoolLimit > 200
    ) {
      throw new Error("BENCHMARK_CANDIDATE_POOL_LIMIT_INVALID");
    }
  }
  const internalCandidateLimit =
    benchmarkCandidatePoolLimit ??
    internalAnswerabilityCandidateLimit(input.limit);
  telemetry.histogram(
    "retrieval_answerability_internal_candidate_limit",
    internalCandidateLimit,
    { presentation_limit: String(input.limit) },
  );
  const vaultIds = [
    ...new Set([
      ...(options.vaultIds ?? []),
      ...(input.vaultId ? [input.vaultId] : []),
      ...(input.vaultIds ?? []),
    ]),
  ];
  if (vaultIds.length === 0) {
    throw new Error("VAULT_SCOPE_REQUIRED");
  }
  if (vaultIds.length > 1 && !input.federated) {
    throw new Error("FEDERATED_QUERY_REQUIRES_EXPLICIT_OPT_IN");
  }
  if (
    vaultIds.some(
      (id) =>
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          id,
        ),
    )
  ) {
    throw new Error("INVALID_VAULT_ID");
  }
  const vaultFilter = (alias = "") =>
    vaultIds.length === 0
      ? ""
      : `and ${alias}vault_id=any(array[${vaultIds
          .map((id) => `'${id}'::uuid`)
          .join(",")}])`;
  const truthConsistency: TruthConsistencyMode =
    options.truthConsistency ??
    input.truthConsistency ??
    options.retrievalPolicy?.truthValidation ??
    "STRICT";
  const truthStore = new PostgresTemporalTruthStore(db);
  const truthSnapshot = await truthStore.captureSnapshot(spaceId, vaultIds);
  const truthRevisionByVault = new Map(
    truthSnapshot.vaults.map((entry) => [entry.vaultId, entry]),
  );
  type DerivedTraceState = "SUPPORTED" | "DISPUTED" | "UNANNOTATED";
  const derivedTruthTraceByRef = new Map<
    string,
    { state: DerivedTraceState; supportSetId?: string }
  >();
  const derivedTruthTraceKey = (
    kind: "VECTOR" | "COMMUNITY_REPORT" | "CONTEXT_FRAGMENT",
    refValue: string,
  ) => `${kind}:${refValue}`;
  const filterDerivedTruth = async <T extends { vault_id?: string }>(
    rows: readonly T[],
    input: {
      derivedStoreKind: "VECTOR" | "COMMUNITY_REPORT" | "CONTEXT_FRAGMENT";
      ref: (row: T) => string;
      warningKind: "VECTOR" | "COMMUNITY" | "CONTEXT_FRAGMENT";
      warningId: (row: T) => string;
      telemetryChannel: "vector" | "community" | "context-pack";
    },
  ): Promise<T[]> => {
    const accepted: T[] = [];
    for (const vaultId of vaultIds) {
      const scopedRows = rows.filter((row) => row.vault_id === vaultId);
      if (scopedRows.length === 0) continue;
      const snapshotEntry = truthRevisionByVault.get(vaultId);
      const validations = await truthStore.validateDerivedItems({
        spaceId,
        vaultId,
        derivedStoreKind: input.derivedStoreKind,
        derivedItemRefs: scopedRows.map(input.ref),
        ...(snapshotEntry?.revisionHash
          ? { truthRevisionHash: snapshotEntry.revisionHash }
          : {}),
      });
      const validationByRef = new Map(
        validations.map((validation) => [
          validation.derivedItemRef,
          validation,
        ]),
      );
      for (const row of scopedRows) {
        const validation = validationByRef.get(input.ref(row));
        if (validation?.valid === false) {
          options.warningSink?.push(
            `TRUTH_SUPPORT_REJECTED:${input.warningKind}:${input.warningId(row)}`,
          );
          telemetry.counter("truth_candidate_rejected", 1, {
            channel: input.telemetryChannel,
            state: validation.state,
          });
          continue;
        }
        if (validation?.state === "DISPUTED") {
          options.warningSink?.push(
            `TRUTH_SUPPORT_DISPUTED:${input.warningKind}:${input.warningId(row)}`,
          );
        }
        const state: DerivedTraceState =
          validation?.state === "SUPPORTED" ||
          validation?.state === "DISPUTED" ||
          validation?.state === "UNANNOTATED"
            ? validation.state
            : "UNANNOTATED";
        const supportSetId = validation?.dependency?.supportSetId;
        derivedTruthTraceByRef.set(
          derivedTruthTraceKey(input.derivedStoreKind, input.ref(row)),
          {
            state,
            ...(supportSetId ? { supportSetId } : {}),
          },
        );
        accepted.push(row);
      }
    }
    return accepted;
  };
  const finalizeTruthSnapshot = async (): Promise<RetrievalTruthState> => {
    const changedDuringQuery =
      !(await truthStore.snapshotUnchanged(truthSnapshot));
    const state: RetrievalTruthState = {
      consistency: truthConsistency,
      snapshot: truthSnapshot,
      changedDuringQuery,
    };
    options.truthStateSink?.(state);
    if (changedDuringQuery) {
      if (truthConsistency === "STRICT") {
        throw new Error("CONTEXT_REVISION_CHANGED");
      }
      options.warningSink?.push("CONTEXT_REVISION_CHANGED_BEST_EFFORT");
    }
    return state;
  };
  const indexRows = await db.pool.query(
    `select vault_id,corpus_revision,lexical_revision,vector_revision,
            graph_revision,context_pack_revision,status,warnings,
            retrieval_configuration_version
       from vault_index_revisions
      where space_id=$1 and vault_id=any($2::uuid[])
      order by vault_id`,
    [spaceId, vaultIds],
  );
  const index = combineVaultIndexRows(indexRows.rows);
  const indexRevisionByVault = new Map(
    indexRows.rows.map((row) => [String(row.vault_id ?? ""), row]),
  );
  const inferredCapabilities = plannerCapabilitiesForIndex(index, {
    vectorProviderAvailable:
      process.env.AKP_VECTOR_ENABLED === "true" ||
      Boolean(options.allowVectorForBenchmark),
    communityAvailable: await activeCommunityIndexAvailable(
      db,
      spaceId,
      indexRows.rows,
    ),
    // Direct library callers do not carry an actor. Raw retrieval therefore
    // fails closed unless they explicitly request RAW_ONLY or inject policy.
    rawAllowed: input.mode === "RAW_ONLY",
    // A project-layer SQL filter is not an external code adapter capability.
    codeAdapterAvailable: false,
  });
  const capabilities: QueryPlannerCapabilities = {
    ...inferredCapabilities,
    // Low-level benchmark/evaluation callers can deliberately exercise the
    // last usable vector generation during a rebuild. HTTP production routes
    // pass a strict capability-aware plan and never take this compatibility
    // path.
    vectorAvailable:
      (process.env.AKP_VECTOR_ENABLED === "true" ||
        Boolean(options.allowVectorForBenchmark)) &&
      Boolean(index.vector_revision),
    ...(options.plannerCapabilities ?? {}),
  };
  const plan = reconcilePlanWithSearchMode(
    options.plan ??
      planQuery(input.query, {
        ...(input.intent ? { requestedIntent: input.intent } : {}),
        capabilities,
        queryShape: {
          permissionSensitiveFederated: input.federated || vaultIds.length > 1,
          ...(input.projectId ? { ticketWorkProcess: true } : {}),
          ...(input.mode === "PROJECT_CODE" ? { codeSymbolOrPath: true } : {}),
        },
      }),
    input.mode,
  );
  const effectiveStrategy = options.retrievalPolicy?.graphMode ?? plan.strategy;
  const retrievalPolicy = resolveRetrievalPolicy({
    ...(options.retrievalPolicy ?? {}),
    graphMode: effectiveStrategy,
    truthValidation: truthConsistency,
  });
  const effectiveCapabilities = options.plan?.capabilities ?? capabilities;
  const graphPolicy = normalizeGraphPolicy(
    options.graphPolicy,
    plan,
    input.limit,
  );
  // A JavaScript path callback cannot safely participate in SQL ranking.  If a
  // caller supplies one, require equivalent SQL scopes so unauthorized seeds
  // or paths cannot consume bounded graph slots before the callback runs.
  const graphScopes = normalizeGraphScopes(
    vaultIds,
    options.pathAuthorizer !== undefined && options.graphScopes === undefined
      ? []
      : options.graphScopes,
  );
  const documentScopeJson = JSON.stringify(
    (options.pathAuthorizer
      ? graphScopes
      : vaultIds.map((vaultId) => ({ vaultId, pathPrefix: null }))
    ).map((scope) => ({
      vault_id: scope.vaultId,
      path_prefix: scope.pathPrefix,
    })),
  );
  const documentScopeClause = (alias: string, parameter: number) => `
    and exists (
      select 1
        from jsonb_to_recordset($${parameter}::jsonb)
          as permitted(vault_id uuid,path_prefix text)
       where permitted.vault_id=${alias}vault_id
         and (
           permitted.path_prefix is null
           or ${alias}path=permitted.path_prefix
           or starts_with(${alias}path,permitted.path_prefix || '/')
         )
    )`;
  const rawScopes = normalizeRawScopes(
    vaultIds,
    options.rawScopes,
    options.authorizationResolved === true,
  );
  const rawAuthorizationJson =
    options.authorizationResolved === true
      ? JSON.stringify(
          rawScopes.map((scope) => ({
            vault_id: scope.vaultId,
            path_prefix: scope.pathPrefix,
          })),
        )
      : null;
  const rawAuthorizationClause = (alias: string, parameter: number) => {
    const parameterRef = "$" + String(parameter);
    return `and (
      ${parameterRef}::jsonb is null
      or not (${alias}layer='resource' or ${alias}type='raw-resource')
      or exists(
        select 1
          from jsonb_to_recordset(
            coalesce(${parameterRef}::jsonb,'[]'::jsonb)
          ) as raw_scope(vault_id uuid,path_prefix text)
         where raw_scope.vault_id=${alias}vault_id
           and (
             raw_scope.path_prefix is null
             or ${alias}path=raw_scope.path_prefix
             or starts_with(${alias}path,raw_scope.path_prefix || '/')
           )
      )
    )`;
  };
  const requestedByPolicy = options.channels ?? plan.channels;
  const requestedChannels = requestedByPolicy.filter(
    (channel) =>
      runtimeChannelEnabled(retrievalPolicy, channel) &&
      channelAllowedByMode(channel, input.mode) &&
      channelAllowedByCapabilities(channel, effectiveCapabilities),
  );
  for (const channel of requestedByPolicy) {
    if (!runtimeChannelEnabled(retrievalPolicy, channel)) {
      options.warningSink?.push(`CHANNEL_POLICY_DISABLED:${channel}`);
      continue;
    }
    if (!channelAllowedByMode(channel, input.mode)) {
      options.warningSink?.push(`CHANNEL_MODE_UNAVAILABLE:${channel}`);
      continue;
    }
    if (!requestedChannels.includes(channel)) {
      options.warningSink?.push(`CHANNEL_CAPABILITY_UNAVAILABLE:${channel}`);
    }
  }
  const consistency = channelsConsistentWithIndex(
    requestedChannels,
    index,
    process.env.AKP_VECTOR_ENABLED === "true" ||
      Boolean(options.allowVectorForBenchmark),
  );
  for (const warning of consistency.warnings) {
    options.warningSink?.push(warning);
  }
  const channels = new Set(consistency.channels);
  const modeClause = (alias = "") =>
    input.mode === "RAW_ONLY"
      ? `and (${alias}layer='resource' or ${alias}type='raw-resource')`
      : input.mode === "COMPILED_ONLY"
        ? `and ${alias}layer not in ('resource','source') and ${alias}type<>'raw-resource'`
        : input.mode === "SOURCE_BACKED"
          ? `and not (${alias}layer='resource' or ${alias}type='raw-resource')`
          : "";
  const lifecycleClause =
    input.mode === "DRAFT_INCLUDED"
      ? "in ('ACTIVE','DISPUTED','DRAFT')"
      : "in ('ACTIVE','DISPUTED')";
  const allowedLifecycles = new Set(
    input.mode === "DRAFT_INCLUDED"
      ? ["ACTIVE", "DISPUTED", "DRAFT"]
      : ["ACTIVE", "DISPUTED"],
  );
  const minimumTrust = TRUST_RANK[input.minimumTrust] ?? 1;
  const trustClause = (alias = "") =>
    `(case ${alias}trust_tier ` +
    "when 'UNVERIFIED' then 0 " +
    "when 'MACHINE_SUPPORTED' then 1 " +
    "when 'HUMAN_REVIEWED' then 2 " +
    "when 'ATTESTED' then 3 else -1 end) " +
    `>= ${minimumTrust}`;

  const assistedChannels = [
    ...(channels.has("lexical") || channels.has("graph") ? ["LEXICAL"] : []),
    ...(channels.has("vector") ? ["VECTOR"] : []),
  ];
  const assistedQueries = await transformedRetrievalQueries({
    db,
    originalQuery: input.query,
    intent: plan.intent,
    strategy: effectiveStrategy,
    spaceId,
    vaultIds,
    graphScopes,
    truthSnapshot,
    assistedChannels,
    options,
  });
  options.assistedQuerySink?.(
    [...new Set(assistedQueries.map((item) => item.query))].slice(0, 4),
  );

  // A natural-language question may carry a precise document suffix (for
  // example "principio de responsabilidad única SRP" -> CON-SRP). Keep this
  // bounded and scoped by the same SQL predicates as full-ID lookups.
  const queryAcronyms =
    input.query.trim().split(/\s+/u).length > 1
      ? [...new Set(input.query.match(/\b[A-Z][A-Z0-9]{2,7}\b/gu) ?? [])].slice(
          0,
          3,
        )
      : [];
  const exactQuery = channels.has("exact")
    ? await observedRetrieval("exact", () =>
        db.pool.query<ExactSearchRow>(
          `
        select d.id,d.current_revision document_revision,
               case
                 when lower(d.external_id)=lower($2) then 'exact:external-id'
                 when exists (
                   select 1 from unnest(d.aliases) alias
                    where lower(alias)=lower($2)
                 ) then 'exact:alias'
                 when lower(d.title)=lower($2) then 'exact:title'
                 when exists (
                   select 1 from unnest($5::text[]) acronym
                    where lower(d.external_id) like '%-' || lower(acronym)
                       or exists (
                         select 1 from unnest(d.aliases) alias
                          where lower(alias)=lower(acronym)
                       )
                 ) then 'exact:query-acronym'
                 else 'exact:path'
               end match_reason
          from knowledge_documents d
         where d.space_id=$1
           ${vaultFilter("d.")}
           and d.lifecycle ${lifecycleClause}
           and ${trustClause("d.")}
           and d.refresh_status not in ('STALE_BLOCKED','INVALID')
           ${documentScopeClause("d.", 6)}
           and (
             lower(d.external_id)=lower($2)
             or exists (
               select 1 from unnest(d.aliases) alias
                where lower(alias)=lower($2)
             )
             or lower(d.title)=lower($2)
             or lower(d.path)=lower($2)
             or exists (
               select 1 from unnest($5::text[]) acronym
                where lower(d.external_id) like '%-' || lower(acronym)
                   or exists (
                     select 1 from unnest(d.aliases) alias
                      where lower(alias)=lower(acronym)
                   )
             )
           )
           ${modeClause("d.")}
           ${rawAuthorizationClause("d.", 4)}
         order by
           case
             when lower(d.external_id)=lower($2) then 0
             when exists (
               select 1 from unnest(d.aliases) alias
                where lower(alias)=lower($2)
             ) then 1
             when lower(d.title)=lower($2) then 2
             when lower(d.path)=lower($2) then 3
             else 4
           end,
           d.id
         limit $3
        `,
          [
            spaceId,
            input.query,
            internalCandidateLimit,
            rawAuthorizationJson,
            queryAcronyms,
            documentScopeJson,
          ],
        ),
      )
    : { rows: [] as ExactSearchRow[] };
  // An acronym embedded in a question is only an exact locator when it
  // identifies one scoped document. A broad acronym such as CQRS otherwise
  // gives arbitrary matching IDs exact-channel rank ahead of question terms.
  const acronymMatches = exactQuery.rows.filter(
    (row) => row.match_reason === "exact:query-acronym",
  );
  const exact = {
    rows:
      acronymMatches.length > 1
        ? exactQuery.rows.filter(
            (row) => row.match_reason !== "exact:query-acronym",
          )
        : exactQuery.rows,
  };
  recordRetrievalCandidates("exact", exact.rows.length);
  if (channels.has("exact")) options.availableChannelSink?.add("exact");

  const lexicalRows: LexicalSearchRow[] = [];
  const bm25Rows: LexicalSearchRow[] = [];
  const lexicalBm25 =
    options.lexicalBm25 ??
    (input.lexicalRanking
      ? input.lexicalRanking === "BM25"
      : process.env.AKP_LEXICAL_BM25_ENABLED !== "false");
  // Okapi BM25 (k1=1.2, b=0.75) over authorized, current knowledge units.
  // Question words are OR-ed, so a unit needs only some of them. Alphabetic
  // words longer than five characters match by their five-character prefix,
  // a language-neutral stand-in for stemming (aprobó/aprobado, deploy/
  // deployment). Document frequency, unit count and average length come from
  // the same authorized scope, so ranking never depends on unauthorized text.
  const queryBm25Units = (query: string) =>
    db.pool.query<LexicalSearchRow>(
      `
      with query_terms as (
        select distinct
               case when length(lexeme)>5 and lexeme !~ '[[:digit:]]'
                    then left(lexeme,5) else lexeme end term,
               length(lexeme)>5 and lexeme !~ '[[:digit:]]' prefix
          from unnest(to_tsvector(
                 'simple', regexp_replace($2, '[^[:alnum:]]+', ' ', 'g')))
      ), query_tsquery as (
        select to_tsquery('simple', string_agg(
                 quote_literal(term) || case when prefix then ':*' else '' end,
                 ' | ')) terms
          from query_terms
        having count(*) > 0
      ), scoped_units as (
        select u.id unit_id,u.unit_type,u.document_id,
               d.current_revision document_revision,u.lexical_bm25_vector v
          from knowledge_documents d
          join vault_index_revisions i
            on i.space_id=d.space_id and i.vault_id=d.vault_id
           and i.lexical_revision=i.corpus_revision
          join knowledge_units u
            on u.document_id=d.id and u.space_id=d.space_id
           and u.vault_id=d.vault_id and u.corpus_revision=i.lexical_revision
         where d.space_id=$1
           ${vaultFilter("d.")}
           and d.lifecycle ${lifecycleClause}
           and ${trustClause("d.")}
           and d.refresh_status not in ('STALE_BLOCKED','INVALID')
           ${documentScopeClause("d.", 5)}
           ${modeClause("d.")}
           ${rawAuthorizationClause("d.", 4)}
           and u.lifecycle ${lifecycleClause}
           and ${trustClause("u.")}
      ), corpus as (
        select count(*)::float8 n,
               greatest(avg(length(v)),1)::float8 average_length
          from scoped_units
      ), matching as (
        select s.*,length(s.v)::float8 unit_length
          from scoped_units s,query_tsquery q
         where s.v @@ q.terms
      ), term_frequency as (
        select m.unit_id,t.term,
               sum(coalesce(array_length(entry.positions,1),1))::float8 tf
          from matching m
          cross join lateral unnest(m.v) entry
          join query_terms t
            on case when t.prefix then starts_with(entry.lexeme,t.term)
                    else entry.lexeme=t.term end
         group by m.unit_id,t.term
      ), document_frequency as (
        select term,count(*)::float8 df from term_frequency group by term
      ), scored as (
        select f.unit_id,
               sum(ln(1+(c.n-df.df+0.5)/(df.df+0.5)) * f.tf * 2.2 /
                   (f.tf + 1.2*(0.25 + 0.75*m.unit_length/c.average_length))) score
          from term_frequency f
          join document_frequency df using (term)
          join matching m using (unit_id)
          cross join corpus c
         group by f.unit_id
      )
      select m.document_id id,m.unit_id,m.unit_type,m.document_revision,
             s.score,'lexical:bm25-unit-terms' match_reason
        from scored s join matching m using (unit_id)
       order by s.score desc,m.document_id,m.unit_id
       limit $3
      `,
      [
        spaceId,
        query,
        internalCandidateLimit,
        rawAuthorizationJson,
        documentScopeJson,
      ],
    );
  const assertionRecallRows: LexicalSearchRow[] = [];
  const boundedUnitRecallRows: LexicalSearchRow[] = [];
  const unitLexicalSearchVector = (alias: string) =>
    structuredRowLexicalContext
      ? `${alias}.lexical_augmented_search_vector`
      : `${alias}.lexical_search_vector`;
  const structuredRowContextScoreSql = structuredRowLexicalContext
    ? " + ts_rank_cd(u.lexical_context_vector,d.terms)"
    : "";
  const structuredRowContextMatchSql = structuredRowLexicalContext
    ? "u.lexical_context_vector @@ d.terms"
    : "false";
  if (channels.has("lexical") || channels.has("graph")) {
    for (const assisted of assistedQueries) {
      const queryLexical = (orTerms: string | null, unitOnly = false) =>
        observedRetrieval("lexical", () =>
          db.pool.query<LexicalSearchRow>(
            `
          with query as (
            select case when $6::text is null
                        then plainto_tsquery('simple', $2)
                        else to_tsquery('simple', $6)
                   end terms,
                   plainto_tsquery(
                     'simple',
                     akp_lexical_symbol_text($2)
                   ) symbol_terms
          ), eligible_documents as (
            select d.id,d.current_revision,d.lexical_external_id_vector,
                   d.lexical_alias_vector,d.lexical_title_vector,
                   d.lexical_path_vector,d.lexical_body_vector,
                   d.lexical_search_vector,d.lexical_symbol_vector,
                   i.lexical_revision index_revision,
                   query.terms,query.symbol_terms
              from knowledge_documents d
              join vault_index_revisions i
                on i.space_id=d.space_id and i.vault_id=d.vault_id
               and i.lexical_revision=i.corpus_revision
              cross join query
             where d.space_id=$1
               ${vaultFilter("d.")}
               and d.lifecycle ${lifecycleClause}
               and ${trustClause("d.")}
               and d.refresh_status not in ('STALE_BLOCKED','INVALID')
               and ($6::text is null or $7::boolean or d.type in ('claim','rule','decision-rule'))
               ${documentScopeClause("d.", 5)}
               ${modeClause("d.")}
               ${rawAuthorizationClause("d.", 4)}
               and (
                 d.lexical_search_vector @@ query.terms
                 or d.lexical_symbol_vector @@ query.symbol_terms
                 or exists (
                   select 1
                     from knowledge_units matching_unit
                    where matching_unit.document_id=d.id
                      and matching_unit.space_id=d.space_id
                      and matching_unit.vault_id=d.vault_id
                      and matching_unit.corpus_revision=i.lexical_revision
                      and matching_unit.lifecycle ${lifecycleClause}
                      and ${trustClause("matching_unit.")}
                      and (
                        ${unitLexicalSearchVector("matching_unit")} @@ query.terms
                        or matching_unit.lexical_symbol_vector @@ query.symbol_terms
                      )
                 )
               )
          ), scored as (
            select d.id,best_unit.unit_id,best_unit.unit_type,
                   d.current_revision document_revision,
                   32 * ts_rank_cd(d.lexical_external_id_vector,d.terms) +
                   28 * ts_rank_cd(d.lexical_alias_vector,d.terms) +
                   20 * ts_rank_cd(d.lexical_title_vector,d.terms) +
                   24 * ts_rank_cd(d.lexical_path_vector,d.terms) +
                    2 * ts_rank_cd(d.lexical_body_vector,d.terms) +
                   case
                     when not (d.lexical_search_vector @@ d.terms)
                      and d.lexical_symbol_vector @@ d.symbol_terms
                     then 26 * ts_rank_cd(
                       d.lexical_symbol_vector,
                       d.symbol_terms
                     )
                     else 0
                   end +
                   coalesce(best_unit.unit_score,0) score,
                   case
                     when d.lexical_external_id_vector @@ d.terms
                       then 'lexical:external-id-terms'
                     when d.lexical_alias_vector @@ d.terms
                       then 'lexical:alias-terms'
                     when d.lexical_path_vector @@ d.terms
                       then 'lexical:path-terms'
                     when d.lexical_title_vector @@ d.terms
                       then 'lexical:title-terms'
                     when d.lexical_symbol_vector @@ d.symbol_terms
                      and not (d.lexical_search_vector @@ d.terms)
                       then 'lexical:symbol-terms'
                     when best_unit.heading_match
                       then 'lexical:heading-terms'
                     when best_unit.unit_match
                       then 'lexical:unit-terms'
                     when best_unit.context_match
                       then 'lexical:structured-context-terms'
                     when best_unit.symbol_match
                       then 'lexical:symbol-terms'
                     else 'lexical:body-terms'
                   end match_reason
              from eligible_documents d
              left join lateral (
                select u.id unit_id,u.unit_type,
                       12 * ts_rank_cd(u.lexical_heading_vector,d.terms) +
                        8 * ts_rank_cd(u.lexical_unit_vector,d.terms) +
                            ts_rank_cd(u.lexical_body_vector,d.terms)${structuredRowContextScoreSql} +
                       case
                         when not (${unitLexicalSearchVector("u")} @@ d.terms)
                          and u.lexical_symbol_vector @@ d.symbol_terms
                         then 10 * ts_rank_cd(
                           u.lexical_symbol_vector,
                           d.symbol_terms
                         )
                         else 0
                       end unit_score,
                       u.lexical_heading_vector @@ d.terms heading_match,
                       u.lexical_unit_vector @@ d.terms unit_match,
                       ${structuredRowContextMatchSql} context_match,
                       u.lexical_symbol_vector @@ d.symbol_terms symbol_match
                  from knowledge_units u
                 where u.document_id=d.id
                   and u.corpus_revision=d.index_revision
                   and u.lifecycle ${lifecycleClause}
                   and ${trustClause("u.")}
                   and (
                     not $7::boolean
                     or ${unitLexicalSearchVector("u")} @@ d.terms
                   )
                  order by u.container_only,unit_score desc,u.structural_order,u.id
                 -- Strict and claim-only lexical retrieval keep their original
                 -- one-unit/document behavior. Only the opt-in 2-of-N unit
                 -- recall may expose a second, distinct unit from the same
                 -- authorized SOURCE document for downstream admission.
                 limit case when $7::boolean then $8::integer else 1 end
              ) best_unit on true
             where not $7::boolean or best_unit.unit_id is not null
          )
          select id,unit_id,unit_type,document_revision,score,match_reason
            from scored
           order by score desc,id,unit_id nulls last
           limit $3
          `,
            [
              spaceId,
              assisted.query,
              internalCandidateLimit,
              rawAuthorizationJson,
              documentScopeJson,
              orTerms,
              unitOnly,
              boundedUnitDepth,
            ],
          ),
        );
      const strict = await queryLexical(null);
      if (lexicalBm25) {
        const ranked = await observedRetrieval("lexical", () =>
          queryBm25Units(assisted.query),
        );
        bm25Rows.push(
          ...ranked.rows.map((row) =>
            assisted.variant
              ? {
                  ...row,
                  match_reason: `lexical:transformed:${assisted.variant.kind}:${row.match_reason}`,
                  query_variant_kind: assisted.variant.kind,
                  query_variant_ordinal: assisted.variant.ordinal,
                  ...(assisted.trace
                    ? { query_transform_trace: assisted.trace }
                    : {}),
                }
              : row,
          ),
        );
      }
      lexicalRows.push(
        ...strict.rows.map((row) =>
          assisted.variant
            ? {
                ...row,
                match_reason: `lexical:transformed:${assisted.variant.kind}:${row.match_reason}`,
                query_variant_kind: assisted.variant.kind,
                query_variant_ordinal: assisted.variant.ordinal,
                ...(assisted.trace
                  ? { query_transform_trace: assisted.trace }
                  : {}),
              }
            : row,
        ),
      );

      const assertionTerms = options.benchmarkDisableAssertionRecall
        ? null
        : boundedAssertionRecallQuery(assisted.query);
      if (assertionTerms) {
        const assertionRecall = await queryLexical(assertionTerms);
        assertionRecallRows.push(
          ...assertionRecall.rows.map((row) => {
            const tagged = {
              ...row,
              match_reason: assertionRecallSelectionReason(row.match_reason),
            };
            return assisted.variant
              ? {
                  ...tagged,
                  match_reason: `lexical:transformed:${assisted.variant.kind}:${tagged.match_reason}`,
                  query_variant_kind: assisted.variant.kind,
                  query_variant_ordinal: assisted.variant.ordinal,
                  ...(assisted.trace
                    ? { query_transform_trace: assisted.trace }
                    : {}),
                }
              : tagged;
          }),
        );
      }
      // Query-only, opt-in recovery of non-claim Markdown indexed units.
      // Two distinct original query lexemes must match within one unit's
      // searchable fields; SOURCE correspondence remains a later check.
      // Preserve the original question for all downstream Reader/Writer checks.
      const unitTerms = options.experimentalBoundedUnitLexicalRecall
        ? boundedUnitLexicalRecallQuery(assisted.query)
        : null;
      if (unitTerms) {
        const supplemental = await queryLexical(unitTerms, true);
        boundedUnitRecallRows.push(
          ...supplemental.rows.map((row) => ({
            ...row,
            match_reason: assisted.variant
              ? `lexical:transformed:${assisted.variant.kind}:${BOUNDED_UNIT_RECALL_SELECTION_MARKER}${row.match_reason}`
              : `${BOUNDED_UNIT_RECALL_SELECTION_MARKER}${row.match_reason}`,
            ...(assisted.variant
              ? {
                  query_variant_kind: assisted.variant.kind,
                  query_variant_ordinal: assisted.variant.ordinal,
                  ...(assisted.trace
                    ? { query_transform_trace: assisted.trace }
                    : {}),
                }
              : {}),
          })),
        );
      }
    }
  }
  const strictLexicalRows = mergeLexicalRows(lexicalRows).slice(
    0,
    internalCandidateLimit,
  );
  const strictLexicalKeys = new Set(strictLexicalRows.map(lexicalRowKey));
  const directAssertionRecallRows = mergeLexicalRows(assertionRecallRows)
    .filter((row) => !strictLexicalKeys.has(lexicalRowKey(row)))
    .slice(0, internalCandidateLimit);
  // Every-term and assertion matches keep their place; BM25 then ranks the
  // units that share only some of the question's terms, which is the usual
  // case for natural-language questions.
  const assertionKeys = new Set(
    [...strictLexicalRows, ...directAssertionRecallRows].map(lexicalRowKey),
  );
  const bm25LexicalRows = mergeLexicalRows(bm25Rows)
    .filter((row) => !assertionKeys.has(lexicalRowKey(row)))
    .slice(0, internalCandidateLimit);
  const precedingKeys = new Set(
    [
      ...strictLexicalRows,
      ...bm25LexicalRows,
      ...directAssertionRecallRows,
    ].map(lexicalRowKey),
  );
  const additionalUnitRows = mergeLexicalRows(boundedUnitRecallRows)
    .filter((row) => !precedingKeys.has(lexicalRowKey(row)))
    .slice(0, Math.min(32, internalCandidateLimit));
  const lexical = {
    rows: [
      ...strictLexicalRows,
      ...directAssertionRecallRows,
      ...bm25LexicalRows,
      ...additionalUnitRows,
    ],
  };
  recordRetrievalCandidates("lexical", lexical.rows.length);
  if (channels.has("lexical")) {
    options.availableChannelSink?.add("lexical");
  }

  const vector = { rows: [] as VectorSearchRow[] };
  const vectorGenerationById = new Map<
    string,
    ActiveEmbeddingGenerationDescriptor
  >();
  if (
    (process.env.AKP_VECTOR_ENABLED === "true" ||
      options.allowVectorForBenchmark) &&
    channels.has("vector")
  ) {
    const generationStatus = options.allowVectorForBenchmark
      ? "in ('ACTIVE','READY')"
      : "='ACTIVE'";
    const generations = await db.pool.query<ActiveEmbeddingGenerationRow>(
      `
      select distinct on (g.vault_id)
             g.id,g.space_id,g.vault_id,g.corpus_revision,g.provider,g.model,
             g.model_revision,g.dimensions,g.normalization,g.input_strategy,
             g.configuration_version,g.runtime,g.configuration_hash
        from embedding_generations g
        join vault_index_revisions i
          on i.space_id=g.space_id and i.vault_id=g.vault_id
         and i.vector_revision=g.corpus_revision
       where g.space_id=$1 and g.vault_id=any($2::uuid[])
         and g.status ${generationStatus}
       order by g.vault_id,(g.status='ACTIVE') desc,
                g.activated_at desc nulls last,g.created_at desc
      `,
      [spaceId, vaultIds],
    );
    const generationVaults = new Set(
      generations.rows.map((row) => String(row.vault_id)),
    );
    for (const vaultId of vaultIds) {
      if (!generationVaults.has(vaultId)) {
        options.warningSink?.push(`VECTOR_GENERATION_UNAVAILABLE:${vaultId}`);
      }
    }
    const embeddingService =
      options.queryEmbeddingService ?? new QueryEmbeddingService();
    for (const generationRow of generations.rows) {
      const generation = activeDescriptor(generationRow);
      vectorGenerationById.set(generation.generationId, generation);
      if (
        !Number.isSafeInteger(generation.dimensions) ||
        generation.dimensions < 1 ||
        generation.dimensions > 2000
      ) {
        throw new Error("EMBEDDING_GENERATION_DIMENSIONS_INVALID");
      }
      const dimensions = generation.dimensions;
      for (const assisted of assistedQueries) {
        let queryVector: number[];
        try {
          queryVector = await embeddingService.embedQuery(
            assisted.query,
            generation,
          );
        } catch {
          options.warningSink?.push(
            `VECTOR_PROVIDER_UNAVAILABLE:${generation.vaultId}`,
          );
          continue;
        }
        try {
          const result = await observedRetrieval("vector", () =>
            db.pool.query<VectorSearchRow>(
              `
              select $1::uuid generation_id,u.vault_id,
                     u.document_id id,u.id unit_id,u.unit_type,
                     u.document_revision,
                     1 - (e.embedding::vector(${dimensions}) <=> $3::vector(${dimensions})) score
                from unit_embeddings e
                join embedding_generations g on g.id=e.generation_id
                join knowledge_units u on u.id=e.unit_id
                join knowledge_documents d on d.id=u.document_id
               where e.generation_id=$1 and u.space_id=$2 and u.vault_id=$4
                 and e.embedding_dimensions=${dimensions}
                 and e.content_hash=u.content_hash
                 and u.corpus_revision=g.corpus_revision
                 and (right(g.input_strategy,length('+title-heading-v1'))<>'+title-heading-v1'
                   or e.input_hash=akp_embedding_passage_input_hash(g.input_strategy,d.title,u.heading_path,u.body))
                 and u.embedding_eligible
                 and u.lifecycle ${lifecycleClause}
                 and ${trustClause("u.")}
                 and d.lifecycle ${lifecycleClause}
                 and ${trustClause("d.")}
                 and d.refresh_status not in ('STALE_BLOCKED','INVALID')
                 ${documentScopeClause("d.", 7)}
                 ${modeClause("d.")}
                 ${rawAuthorizationClause("d.", 6)}
               order by e.embedding::vector(${dimensions}) <=> $3::vector(${dimensions}),
                        u.document_id,u.id
               limit $5
              `,
              [
                generation.generationId,
                spaceId,
                toPgVector(queryVector),
                generation.vaultId,
                internalCandidateLimit,
                rawAuthorizationJson,
                documentScopeJson,
              ],
            ),
          );
          options.availableChannelSink?.add("vector");
          vector.rows.push(
            ...result.rows.map((row) =>
              assisted.variant
                ? {
                    ...row,
                    query_variant_kind: assisted.variant.kind,
                    query_variant_ordinal: assisted.variant.ordinal,
                    ...(assisted.trace
                      ? { query_transform_trace: assisted.trace }
                      : {}),
                  }
                : row,
            ),
          );
        } catch {
          options.warningSink?.push(
            `VECTOR_QUERY_UNAVAILABLE:${generation.vaultId}`,
          );
        }
      }
    }
    vector.rows.splice(
      0,
      vector.rows.length,
      ...mergeVectorRows(vector.rows).slice(0, internalCandidateLimit),
    );
  }

  if (vector.rows.length > 0) {
    vector.rows.splice(
      0,
      vector.rows.length,
      ...(await filterDerivedTruth(vector.rows, {
        derivedStoreKind: "VECTOR",
        ref: vectorTruthRef,
        warningKind: "VECTOR",
        warningId: (row) => row.unit_id,
        telemetryChannel: "vector",
      })),
    );
  }
  recordRetrievalCandidates("vector", vector.rows.length);

  const seedIds = [
    ...new Set(
      [
        ...exact.rows,
        ...lexical.rows.filter(
          (row) => !isAssertionRecallSelectionReason(row.match_reason),
        ),
        ...vector.rows,
      ].map((row) => String(row.id)),
    ),
  ];
  const communityCandidates: CommunityCandidateRow[] = [];
  if (
    (retrievalPolicy.graphMode === "GLOBAL" ||
      retrievalPolicy.graphMode === "DRIFT") &&
    retrievalPolicy.channels.COMMUNITY.enabled &&
    effectiveCapabilities.communityAvailable
  ) {
    const driftSeeds = seedIds.filter((id) => UUID_PATTERN.test(id));
    try {
      const routed = await observedRetrieval("community", () =>
        db.pool.query<CommunityCandidateRow>(
          `
          with graph_scopes as (
            select scope.vault_id,scope.path_prefix
              from jsonb_to_recordset($8::jsonb)
                as scope(vault_id uuid,path_prefix text)
          ), scoped_seeds as (
            select d.id
              from knowledge_documents d
              join graph_scopes scope on scope.vault_id=d.vault_id
             where d.id=any($4::uuid[])
               and d.space_id=$1
               and (
                 scope.path_prefix is null
                 or d.path=scope.path_prefix
                 or starts_with(d.path,scope.path_prefix || '/')
               )
          ), query as (
            select plainto_tsquery('simple',$2) terms
          ),
          active_community as (
            select r.id revision_id,r.vault_id,r.community_revision,
                   c.community_key,c.member_count,c.summary
              from community_index_revisions r
              join vault_index_revisions vi
                on vi.space_id=r.space_id and vi.vault_id=r.vault_id
               and vi.graph_revision=vi.corpus_revision
               and r.graph_revision=vi.graph_revision
              join community_index_communities c on c.revision_id=r.id
             where r.space_id=$1
               and r.vault_id=any($3::uuid[])
               and r.status='ACTIVE' and r.stale=false
               and c.summary_lifecycle='DERIVED_INDEX'
               and c.citable=false
          ),
          drift_community as (
            select distinct m.revision_id,m.community_key
              from community_index_memberships m
             where m.document_id in (select id from scoped_seeds)
          ),
          oriented as (
            select ac.*,
                   ts_rank_cd(
                     to_tsvector('simple',coalesce(ac.summary,'')),
                     query.terms
                   ) text_score,
                   case when dc.community_key is not null then 1 else 0 end
                     seed_match
              from active_community ac
              cross join query
              left join drift_community dc
                on dc.revision_id=ac.revision_id
               and dc.community_key=ac.community_key
             where $5::text='GLOBAL'
                or dc.community_key is not null
          )
          select d.id,d.vault_id,d.current_revision document_revision,
                 o.community_key,o.community_revision,
                 (
                   100 * o.seed_match +
                   10 * o.text_score +
                   ln(greatest(o.member_count,1) + 1)
                 )::double precision orientation_score
            from oriented o
            join community_index_memberships m
              on m.revision_id=o.revision_id
             and m.community_key=o.community_key
            join knowledge_documents d on d.id=m.document_id
            join graph_scopes scope on scope.vault_id=d.vault_id
           where d.space_id=$1
             and (
               scope.path_prefix is null
               or d.path=scope.path_prefix
               or starts_with(d.path,scope.path_prefix || '/')
             )
             ${vaultFilter("d.")}
             and d.lifecycle ${lifecycleClause}
             and ${trustClause("d.")}
             and d.refresh_status not in ('STALE_BLOCKED','INVALID')
             ${modeClause("d.")}
             ${rawAuthorizationClause("d.", 7)}
             and not (
               $5::text='DRIFT'
               and exists(select 1 from scoped_seeds)
               and d.id in (select id from scoped_seeds)
             )
           order by orientation_score desc,o.community_key,d.id
           limit $6
          `,
          [
            spaceId,
            input.query,
            vaultIds,
            driftSeeds,
            retrievalPolicy.graphMode,
            Math.max(input.limit * 4, 40),
            rawAuthorizationJson,
            JSON.stringify(
              graphScopes.map((scope) => ({
                vault_id: scope.vaultId,
                path_prefix: scope.pathPrefix,
              })),
            ),
          ],
        ),
      );
      communityCandidates.push(
        ...(await filterDerivedTruth(routed.rows, {
          derivedStoreKind: "COMMUNITY_REPORT",
          ref: communityTruthRef,
          warningKind: "COMMUNITY",
          warningId: (row) => row.community_key,
          telemetryChannel: "community",
        })),
      );
    } catch (error) {
      const code =
        error instanceof Error ? error.message : "COMMUNITY_ROUTING_FAILED";
      options.warningSink?.push(`COMMUNITY_UNAVAILABLE:${code}`);
    }
  }
  recordRetrievalCandidates("community", communityCandidates.length);

  const contextPack = channels.has("context-pack")
    ? await db.pool.query<DocumentChannelRow>(
        `
          with query as (select plainto_tsquery('simple',$2) terms)
          select d.id,d.vault_id,d.current_revision document_revision
            from knowledge_documents d
            cross join query
           where d.space_id=$1
             ${vaultFilter("d.")}
             and d.lifecycle ${lifecycleClause}
             and ${trustClause("d.")}
             and d.refresh_status not in ('STALE_BLOCKED','INVALID')
             ${documentScopeClause("d.", 4)}
             and (d.layer='context-pack' or d.type='context-pack')
             and d.lexical_search_vector @@ query.terms
           order by ts_rank_cd(d.lexical_search_vector,query.terms) desc,
                    d.path,d.id
           limit $3
          `,
        [spaceId, input.query, Math.max(input.limit, 10), documentScopeJson],
      )
    : { rows: [] as DocumentChannelRow[] };
  if (contextPack.rows.length > 0) {
    contextPack.rows.splice(
      0,
      contextPack.rows.length,
      ...(await filterDerivedTruth(contextPack.rows, {
        derivedStoreKind: "CONTEXT_FRAGMENT",
        ref: contextFragmentTruthRef,
        warningKind: "CONTEXT_FRAGMENT",
        warningId: (row) => row.id,
        telemetryChannel: "context-pack",
      })),
    );
  }
  if (channels.has("context-pack")) {
    options.availableChannelSink?.add("context-pack");
  }

  const rawFallback =
    channels.has("raw") && rawScopes.length > 0
      ? await db.pool.query<DocumentChannelRow>(
          `
          with query as (select plainto_tsquery('simple',$2) terms),
          raw_scopes as (
            select scope.vault_id,scope.path_prefix
              from jsonb_to_recordset($4::jsonb)
                as scope(vault_id uuid,path_prefix text)
          )
          select d.id,d.current_revision document_revision
            from knowledge_documents d
            cross join query
           where d.space_id=$1
             ${vaultFilter("d.")}
             and d.lifecycle ${lifecycleClause}
             and ${trustClause("d.")}
             and d.refresh_status not in ('STALE_BLOCKED','INVALID')
             ${documentScopeClause("d.", 5)}
             and (d.layer in ('source','resource') or d.type='raw-resource')
             ${modeClause("d.")}
             and exists(
               select 1
                 from raw_scopes scope
                where scope.vault_id=d.vault_id
                  and (
                    scope.path_prefix is null
                    or d.path=scope.path_prefix
                    or starts_with(d.path,scope.path_prefix || '/')
                  )
             )
             and d.lexical_search_vector @@ query.terms
           order by d.trust_tier desc,
                    ts_rank_cd(d.lexical_search_vector,query.terms) desc,
                    d.path,d.id
           limit $3
          `,
          [
            spaceId,
            input.query,
            Math.max(input.limit, 10),
            JSON.stringify(
              rawScopes.map((scope) => ({
                vault_id: scope.vaultId,
                path_prefix: scope.pathPrefix,
              })),
            ),
            documentScopeJson,
          ],
        )
      : { rows: [] as DocumentChannelRow[] };
  if (channels.has("raw")) options.availableChannelSink?.add("raw");

  const codeFallback: { rows: CodeChannelRow[] } = channels.has("code")
    ? options.codeCandidates !== undefined
      ? {
          rows: options.codeCandidates.map((candidate) => ({
            id: candidate.id,
            document_revision: candidate.documentRevision,
            match_reason: candidate.reason,
            ...(candidate.supportText
              ? { code_support_text: candidate.supportText }
              : {}),
            code_citations: candidate.citations,
          })),
        }
      : await db.pool.query<CodeChannelRow>(
          `
          with query as (select plainto_tsquery('simple',$2) terms)
          select d.id,d.current_revision document_revision
            from knowledge_documents d
            cross join query
           where d.space_id=$1
             ${vaultFilter("d.")}
             and d.lifecycle ${lifecycleClause}
             and ${trustClause("d.")}
             and d.refresh_status not in ('STALE_BLOCKED','INVALID')
             ${documentScopeClause("d.", 4)}
             and d.layer='project'
             and d.lexical_search_vector @@ query.terms
           order by d.updated_at desc,
                    ts_rank_cd(d.lexical_search_vector,query.terms) desc,
                    d.id
           limit $3
          `,
          [spaceId, input.query, Math.max(input.limit, 10), documentScopeJson],
        )
    : { rows: [] };
  if (channels.has("code")) options.availableChannelSink?.add("code");
  const codeCitationsByCandidate = new Map(
    codeFallback.rows.map((row) => [String(row.id), row.code_citations ?? []]),
  );
  const codeSupportByCandidate = new Map(
    codeFallback.rows.flatMap((row) =>
      typeof row.code_support_text === "string" && row.code_support_text.trim()
        ? [[String(row.id), row.code_support_text.trim()] as const]
        : [],
    ),
  );

  const candidateSeedIds = seedIds.filter((id) => UUID_PATTERN.test(id));
  const graphRows =
    candidateSeedIds.length === 0 ||
    !channels.has("graph") ||
    graphPolicy.maxHops === 0 ||
    graphScopes.length === 0
      ? []
      : (
          await observedRetrieval("graph", () =>
            db.pool.query<GraphTraversalRow>(
              `
            with recursive
            graph_scopes as (
              select scope.vault_id,scope.path_prefix
                from jsonb_to_recordset($8::jsonb)
                  as scope(vault_id uuid,path_prefix text)
            ),
            scoped_documents as (
              select d.id,d.space_id,d.vault_id,d.external_id,d.path,
                     d.lifecycle,d.refresh_status
                from knowledge_documents d
                join graph_scopes scope on scope.vault_id=d.vault_id
               where d.id=any($2::uuid[])
                 and d.space_id=$1
                 and d.lifecycle ${lifecycleClause}
                 and ${trustClause("d.")}
                 and d.refresh_status not in ('STALE_BLOCKED','INVALID')
                 ${modeClause("d.")}
                 ${rawAuthorizationClause("d.", 12)}
                 and (
                   scope.path_prefix is null
                   or d.path=scope.path_prefix
                   or starts_with(d.path,scope.path_prefix || '/')
                 )
               order by array_position($2::uuid[],d.id)
               limit $10::integer
            ),
            oriented_edges as (
              select distinct r.id,r.relation_type,
                     r.from_document_id current_document_id,
                     r.to_document_id next_document_id,
                     'outgoing' direction,
                     r.weight::double precision weight,
                     edge_from.vault_id
                from knowledge_relations r
                join knowledge_documents edge_from
                  on edge_from.id=r.from_document_id
                 and edge_from.space_id=$1
                join knowledge_documents edge_to
                  on edge_to.id=r.to_document_id
                 and edge_to.space_id=$1
                 and edge_to.vault_id=edge_from.vault_id
                join graph_scopes scope on scope.vault_id=edge_from.vault_id
               where r.space_id=$1
                 and r.relation_type=any($4::text[])
                 and r.weight is not null
                 and r.weight >= 0
                 and r.weight <= 1000000
                 and edge_from.lifecycle ${lifecycleClause}
                 and edge_to.lifecycle ${lifecycleClause}
                 and ${trustClause("edge_from.")}
                 and ${trustClause("edge_to.")}
                 and edge_from.refresh_status not in ('STALE_BLOCKED','INVALID')
                 and edge_to.refresh_status not in ('STALE_BLOCKED','INVALID')
                 ${modeClause("edge_from.")}
                 ${modeClause("edge_to.")}
                 ${rawAuthorizationClause("edge_from.", 12)}
                 ${rawAuthorizationClause("edge_to.", 12)}
                 and $7::text in ('outgoing','both')
                 and (
                   scope.path_prefix is null
                   or (
                     (
                       edge_from.path=scope.path_prefix
                       or starts_with(edge_from.path,scope.path_prefix || '/')
                     )
                     and (
                       edge_to.path=scope.path_prefix
                       or starts_with(edge_to.path,scope.path_prefix || '/')
                     )
                   )
                 )
              union all
              select distinct r.id,r.relation_type,
                     r.to_document_id current_document_id,
                     r.from_document_id next_document_id,
                     'incoming' direction,
                     r.weight::double precision weight,
                     edge_to.vault_id
                from knowledge_relations r
                join knowledge_documents edge_from
                  on edge_from.id=r.from_document_id
                 and edge_from.space_id=$1
                join knowledge_documents edge_to
                  on edge_to.id=r.to_document_id
                 and edge_to.space_id=$1
                 and edge_to.vault_id=edge_from.vault_id
                join graph_scopes scope on scope.vault_id=edge_to.vault_id
               where r.space_id=$1
                 and r.relation_type=any($4::text[])
                 and r.weight is not null
                 and r.weight >= 0
                 and r.weight <= 1000000
                 and edge_from.lifecycle ${lifecycleClause}
                 and edge_to.lifecycle ${lifecycleClause}
                 and ${trustClause("edge_from.")}
                 and ${trustClause("edge_to.")}
                 and edge_from.refresh_status not in ('STALE_BLOCKED','INVALID')
                 and edge_to.refresh_status not in ('STALE_BLOCKED','INVALID')
                 ${modeClause("edge_from.")}
                 ${modeClause("edge_to.")}
                 ${rawAuthorizationClause("edge_from.", 12)}
                 ${rawAuthorizationClause("edge_to.", 12)}
                 and $7::text in ('incoming','both')
                 and (
                   scope.path_prefix is null
                   or (
                     (
                       edge_from.path=scope.path_prefix
                       or starts_with(edge_from.path,scope.path_prefix || '/')
                     )
                     and (
                       edge_to.path=scope.path_prefix
                       or starts_with(edge_to.path,scope.path_prefix || '/')
                     )
                   )
                 )
            ),
            graph_paths(
              seed_document_id,seed_vault_id,current_document_id,hops,
              graph_score,visited_document_ids,path_document_ids,
              path_relation_types,path_directions
            ) as (
              select d.id,d.vault_id,d.id,0,1::double precision,
                     array[d.id]::uuid[],array[d.id]::uuid[],
                     array[]::text[],array[]::text[]
                from scoped_documents d
              union all
              select gp.seed_document_id,gp.seed_vault_id,next_doc.id,
                     gp.hops+1,
                     gp.graph_score
                       * coalesce(
                           ($5::jsonb ->> edge.relation_type)::double precision,
                           1::double precision
                         )
                       * edge.weight
                        * $6::double precision,
                     array_append(gp.visited_document_ids,next_doc.id),
                     array_append(gp.path_document_ids,next_doc.id),
                     array_append(gp.path_relation_types,edge.relation_type),
                     array_append(gp.path_directions,edge.direction)
                from graph_paths gp
                join lateral (
                  select candidate_edge.*
                   from oriented_edges candidate_edge
                   where candidate_edge.current_document_id=gp.current_document_id
                     and candidate_edge.vault_id=gp.seed_vault_id
                   order by candidate_edge.weight
                              * coalesce(
                                  ($5::jsonb ->> candidate_edge.relation_type)::double precision,
                                  1::double precision
                                ) desc,
                            candidate_edge.relation_type,candidate_edge.id
                   limit $11::integer
                ) edge on true
                join knowledge_documents next_doc
                  on next_doc.id=edge.next_document_id
                 and next_doc.space_id=$1
                 and next_doc.vault_id=gp.seed_vault_id
                 and next_doc.lifecycle ${lifecycleClause}
                 and ${trustClause("next_doc.")}
                 and next_doc.refresh_status not in ('STALE_BLOCKED','INVALID')
                 ${modeClause("next_doc.")}
                 ${rawAuthorizationClause("next_doc.", 12)}
               where gp.hops < $3::integer
                 and not (next_doc.id=any(gp.visited_document_ids))
            ),
            unique_paths as (
              select distinct on (
                       gp.seed_document_id,gp.current_document_id,
                       gp.path_document_ids,gp.path_relation_types,
                       gp.path_directions
                     ) gp.*
                from graph_paths gp
               where gp.hops>0
               order by gp.seed_document_id,gp.current_document_id,
                        gp.path_document_ids,gp.path_relation_types,
                        gp.path_directions,gp.graph_score desc
            ),
            ranked_paths as (
              select path.*,
                     row_number() over (
                       partition by path.current_document_id
                       order by path.graph_score desc,path.hops,
                                path.seed_document_id,path.path_document_ids,
                                path.path_relation_types,path.path_directions
                     ) as path_rank
                from unique_paths path
            ),
            candidate_scores as (
              select current_document_id target_document_id,
                     sum(graph_score) graph_score
                from ranked_paths
               where path_rank <= $9::integer
               group by current_document_id
            ),
            ranked_candidates as (
              select target_document_id,
                     row_number() over (
                       order by graph_score desc,target_document_id
                     ) as candidate_rank
                from candidate_scores
            )
            select rp.seed_document_id,rp.seed_vault_id,
                   rp.current_document_id target_document_id,
                   rp.hops,rp.graph_score,rp.path_document_ids,
                   rp.path_relation_types,rp.path_directions
              from ranked_paths rp
              join ranked_candidates rc
                on rc.target_document_id=rp.current_document_id
             where rp.path_rank <= $9::integer
               and rc.candidate_rank <= $10::integer
             order by rc.candidate_rank,rp.path_rank
            `,
              [
                spaceId,
                candidateSeedIds,
                graphPolicy.maxHops,
                graphPolicy.allowedRelationTypes,
                JSON.stringify(graphPolicy.relationWeights),
                graphPolicy.decay,
                graphPolicy.directionPolicy,
                JSON.stringify(
                  graphScopes.map((scope) => ({
                    vault_id: scope.vaultId,
                    path_prefix: scope.pathPrefix,
                  })),
                ),
                graphPolicy.maxPathsPerCandidate,
                graphPolicy.maxCandidates,
                GRAPH_HARD_MAX_FANOUT,
                rawAuthorizationJson,
              ],
            ),
          )
        ).rows;

  const graphNodeIds = [
    ...new Set(
      graphRows.flatMap((row) =>
        Array.isArray(row.path_document_ids)
          ? row.path_document_ids.map((id) => String(id))
          : [],
      ),
    ),
  ].filter((id) => UUID_PATTERN.test(id));
  const graphNodeDetails =
    graphNodeIds.length === 0
      ? { rows: [] as GraphDocumentRow[] }
      : await db.pool.query<GraphDocumentRow>(
          `
          select id,space_id,vault_id,external_id,path,current_revision,
                 lifecycle,refresh_status,trust_tier
            from knowledge_documents
           where id=any($1::uuid[])
             and space_id=$2
             and vault_id=any($3::uuid[])
          `,
          [graphNodeIds, spaceId, vaultIds],
        );
  const graphNodeById = new Map(
    graphNodeDetails.rows.map((row) => [String(row.id), row]),
  );
  const graphPathsByCandidate = new Map<string, GraphPathProvenance[]>();
  for (const row of graphRows) {
    const nodeIds = Array.isArray(row.path_document_ids)
      ? row.path_document_ids.map((id) => String(id))
      : [];
    const relations = Array.isArray(row.path_relation_types)
      ? row.path_relation_types.map((relation) => String(relation))
      : [];
    const directions = Array.isArray(row.path_directions)
      ? row.path_directions.map((direction) => String(direction))
      : [];
    if (
      !UUID_PATTERN.test(String(row.seed_document_id)) ||
      !UUID_PATTERN.test(String(row.seed_vault_id)) ||
      !UUID_PATTERN.test(String(row.target_document_id)) ||
      nodeIds.length < 2 ||
      nodeIds.length !== Number(row.hops) + 1 ||
      relations.length !== Number(row.hops) ||
      directions.length !== Number(row.hops) ||
      new Set(nodeIds).size !== nodeIds.length ||
      nodeIds[0] !== String(row.seed_document_id) ||
      nodeIds.at(-1) !== String(row.target_document_id)
    ) {
      continue;
    }
    const scope = graphScopes.find(
      (candidate) => candidate.vaultId === String(row.seed_vault_id),
    );
    if (!scope) continue;
    const nodes = nodeIds.map((id) => graphNodeById.get(id));
    if (
      nodes.some(
        (node) =>
          !node ||
          String(node.space_id) !== spaceId ||
          String(node.vault_id) !== String(row.seed_vault_id) ||
          !allowedLifecycles.has(String(node.lifecycle)) ||
          ["STALE_BLOCKED", "INVALID"].includes(String(node.refresh_status)) ||
          (TRUST_RANK[String(node.trust_tier)] ?? -1) < minimumTrust ||
          !pathMatchesVaultPrefix(String(node.path), scope.pathPrefix) ||
          (options.pathAuthorizer !== undefined &&
            !options.pathAuthorizer(String(node.path), String(node.vault_id))),
      )
    ) {
      continue;
    }
    if (
      relations.some(
        (relation) =>
          !ALL_GRAPH_RELATION_TYPES.includes(relation as GraphRelationType) ||
          !graphPolicy.allowedRelationTypes.includes(
            relation as GraphRelationType,
          ),
      ) ||
      directions.some(
        (direction) => direction !== "outgoing" && direction !== "incoming",
      ) ||
      (graphPolicy.directionPolicy === "outgoing" &&
        directions.some((direction) => direction !== "outgoing")) ||
      (graphPolicy.directionPolicy === "incoming" &&
        directions.some((direction) => direction !== "incoming"))
    ) {
      continue;
    }
    const graphScore = Number(row.graph_score);
    if (!Number.isFinite(graphScore) || graphScore < 0) continue;
    const path: GraphPathNode[] = nodes.map((node, index) => {
      const document = String(node?.external_id ?? "").trim();
      const graphNode: GraphPathNode = {
        documentId: String(node?.id),
        document: document || String(node?.id),
      };
      if (index < relations.length) {
        graphNode.relation = relations[index] as GraphRelationType;
        graphNode.direction = directions[index] as "outgoing" | "incoming";
      }
      return graphNode;
    });
    const provenance: GraphPathProvenance = {
      channel: "graph",
      seedDocumentId: String(row.seed_document_id),
      targetDocumentId: String(row.target_document_id),
      path,
      hops: Number(row.hops),
      graphScore,
    };
    const candidatePaths =
      graphPathsByCandidate.get(provenance.targetDocumentId) ?? [];
    candidatePaths.push(provenance);
    graphPathsByCandidate.set(provenance.targetDocumentId, candidatePaths);
  }
  const graphCandidates: GraphCandidateRow[] = [...graphPathsByCandidate]
    .map(([id, paths]) => {
      const provenance = paths
        .sort(
          (left, right) =>
            right.graphScore - left.graphScore ||
            left.hops - right.hops ||
            left.seedDocumentId.localeCompare(right.seedDocumentId) ||
            JSON.stringify(left.path).localeCompare(JSON.stringify(right.path)),
        )
        .slice(0, graphPolicy.maxPathsPerCandidate);
      return {
        id,
        weight: provenance.reduce((sum, path) => sum + path.graphScore, 0),
        candidateRevision: String(
          graphNodeById.get(id)?.current_revision ?? "",
        ),
        provenance,
      };
    })
    .filter(
      (candidate) =>
        candidate.provenance.length > 0 &&
        candidate.candidateRevision.length > 0 &&
        Number.isFinite(candidate.weight) &&
        candidate.weight > 0,
    )
    .sort(
      (left, right) =>
        right.weight - left.weight || left.id.localeCompare(right.id),
    )
    .slice(0, graphPolicy.maxCandidates);
  const graphProvenanceByCandidate = new Map(
    graphCandidates.map((candidate) => [candidate.id, candidate.provenance]),
  );
  const graph = { rows: graphCandidates };
  recordRetrievalCandidates("graph", graph.rows.length);
  if (
    channels.has("graph") &&
    candidateSeedIds.length > 0 &&
    graphPolicy.maxHops > 0 &&
    graphScopes.length > 0
  ) {
    options.availableChannelSink?.add("graph");
  }

  const pprCandidates: RetrievalCandidate[] = [];
  if (
    retrievalPolicy.graphMode === "ASSOCIATIVE" &&
    retrievalPolicy.channels.GRAPH_PPR.enabled &&
    graphProvenanceByCandidate.size > 0
  ) {
    const graphRevision = String(index.graph_revision ?? "").trim();
    if (!graphRevision) {
      options.warningSink?.push("PPR_UNAVAILABLE:GRAPH_REVISION_MISSING");
    } else {
      try {
        const pprNodeById = new Map<
          string,
          { id: string; scopeId: string; graphDomain: string }
        >();
        const pprEdges: Array<{
          fromNodeId: string;
          toNodeId: string;
          scopeId: string;
          relation: string;
          weight: number;
        }> = [];
        for (const paths of graphProvenanceByCandidate.values()) {
          for (const provenance of paths) {
            for (let index = 0; index < provenance.path.length; index += 1) {
              const current = provenance.path[index];
              if (!current) continue;
              const currentDocument = graphNodeById.get(current.documentId);
              if (!currentDocument) continue;
              const scopeId = String(currentDocument.vault_id);
              pprNodeById.set(current.documentId, {
                id: current.documentId,
                scopeId,
                graphDomain: "EPISTEMIC",
              });
              const next = provenance.path[index + 1];
              if (!next || !current.relation) continue;
              const nextDocument = graphNodeById.get(next.documentId);
              if (!nextDocument || String(nextDocument.vault_id) !== scopeId) {
                continue;
              }
              const configuredWeight =
                graphPolicy.relationWeights[current.relation] ?? 1;
              if (
                typeof configuredWeight !== "number" ||
                !Number.isFinite(configuredWeight) ||
                configuredWeight <= 0
              ) {
                continue;
              }
              pprEdges.push({
                fromNodeId: current.documentId,
                toNodeId: next.documentId,
                scopeId,
                relation: current.relation,
                weight: configuredWeight,
              });
            }
          }
        }

        const pprSeedWeights = new Map<string, number>();
        const addPprSeeds = (
          rows: readonly { id: unknown }[],
          channelWeight: number | undefined,
        ): void => {
          if (
            typeof channelWeight !== "number" ||
            !Number.isFinite(channelWeight) ||
            channelWeight <= 0
          ) {
            return;
          }
          rows.forEach((row, rankIndex) => {
            const nodeId = String(row.id);
            if (!pprNodeById.has(nodeId)) return;
            const weight = channelWeight / (60 + rankIndex + 1);
            pprSeedWeights.set(
              nodeId,
              (pprSeedWeights.get(nodeId) ?? 0) + weight,
            );
          });
        };
        addPprSeeds(exact.rows, retrievalPolicy.channels.EXACT.weight);
        addPprSeeds(
          lexical.rows.filter(
            (row) => !isAssertionRecallSelectionReason(row.match_reason),
          ),
          retrievalPolicy.channels.LEXICAL.weight,
        );
        addPprSeeds(vector.rows, retrievalPolicy.channels.VECTOR.weight);

        if (pprSeedWeights.size > 0) {
          const pprPolicy = resolvePersonalizedPageRankPolicy({
            ...options.pprPolicy,
            allowedGraphDomains: options.pprPolicy?.allowedGraphDomains ?? [
              "EPISTEMIC",
            ],
            allowedRelations:
              options.pprPolicy?.allowedRelations ??
              graphPolicy.allowedRelationTypes,
          });
          const pprResult = personalizedPageRank({
            nodes: [...pprNodeById.values()],
            edges: pprEdges,
            seeds: [...pprSeedWeights].map(([nodeId, weight]) => ({
              nodeId,
              weight,
            })),
            policy: pprPolicy,
            ...(options.pprShouldCancel
              ? { shouldCancel: options.pprShouldCancel }
              : {}),
          });
          if (!pprResult.converged) {
            options.warningSink?.push("PPR_MAX_ITERATIONS_REACHED");
          }
          const seedIds = new Set(pprSeedWeights.keys());
          const supported = pprResult.candidates.filter(
            (candidate) =>
              !seedIds.has(candidate.nodeId) &&
              graphProvenanceByCandidate.has(candidate.nodeId),
          );
          pprCandidates.push(
            ...supported.map((candidate, rankIndex) => ({
              candidateId: candidate.nodeId,
              channel: "GRAPH_PPR" as const,
              rank: rankIndex + 1,
              rawScore: candidate.score,
              scopeId: spaceId,
              documentId: candidate.nodeId,
              revision: graphRevision,
              trace: {
                generation: {
                  kind: "GRAPH" as const,
                  id: graphRevision,
                },
              },
              selectionReason: "graph-ppr:associative",
            })),
          );
        }
      } catch (error) {
        const code =
          error instanceof Error ? error.message : "PPR_EXECUTION_FAILED";
        options.warningSink?.push(`PPR_UNAVAILABLE:${code}`);
      }
    }
  }

  const retrievalCandidates: RetrievalCandidate[] = [
    ...exact.rows.map((row, index) => ({
      candidateId: String(row.id),
      channel: "EXACT" as const,
      rank: index + 1,
      scopeId: spaceId,
      documentId: String(row.id),
      revision: String(row.document_revision),
      selectionReason: row.match_reason ? String(row.match_reason) : "exact",
    })),
    ...(channels.has("lexical")
      ? lexical.rows.map((row, index) => ({
          candidateId: String(row.id),
          channel: "LEXICAL" as const,
          rank: index + 1,
          rawScore: Number(row.score),
          scopeId: spaceId,
          documentId: String(row.id),
          ...(row.unit_id ? { unitId: String(row.unit_id) } : {}),
          revision: String(row.document_revision),
          ...(row.query_transform_trace
            ? {
                trace: {
                  queryTransform: row.query_transform_trace,
                },
              }
            : {}),
          selectionReason: row.match_reason
            ? String(row.match_reason)
            : "lexical",
        }))
      : []),
    ...vector.rows.map((row, index) => ({
      candidateId: String(row.id),
      channel: "VECTOR" as const,
      rank: index + 1,
      rawScore: Number(row.score),
      scopeId: spaceId,
      documentId: String(row.id),
      ...(row.unit_id ? { unitId: String(row.unit_id) } : {}),
      revision: String(row.document_revision),
      trace: {
        ...(vectorGenerationById.get(row.generation_id)
          ? {
              generation: {
                kind: "VECTOR" as const,
                id: row.generation_id,
                provider: vectorGenerationById.get(row.generation_id)!.provider,
                model: vectorGenerationById.get(row.generation_id)!.model,
                modelRevision: vectorGenerationById.get(row.generation_id)!
                  .modelRevision,
                ...(vectorGenerationById.get(row.generation_id)!
                  .configurationHash
                  ? {
                      configurationHash: vectorGenerationById.get(
                        row.generation_id,
                      )!.configurationHash,
                    }
                  : {}),
              },
            }
          : {}),
        ...(row.query_transform_trace
          ? { queryTransform: row.query_transform_trace }
          : {}),
        ...(() => {
          const truth = derivedTruthTraceByRef.get(
            derivedTruthTraceKey("VECTOR", vectorTruthRef(row)),
          );
          return truth
            ? {
                truthState: truth.state,
                ...(truth.supportSetId
                  ? { supportSetId: truth.supportSetId }
                  : {}),
              }
            : {};
        })(),
      },
      selectionReason: row.query_variant_kind
        ? `vector:transformed:${row.query_variant_kind}`
        : "vector",
    })),
    ...communityCandidates.map((row, index) => ({
      candidateId: String(row.id),
      channel: "COMMUNITY" as const,
      rank: index + 1,
      rawScore: Number(row.orientation_score),
      scopeId: spaceId,
      documentId: String(row.id),
      revision: String(row.document_revision),
      supportSetId: `${row.community_revision}:${row.community_key}`,
      trace: {
        generation: {
          kind: "COMMUNITY" as const,
          id: row.community_revision,
        },
        ...(() => {
          const truth = derivedTruthTraceByRef.get(
            derivedTruthTraceKey("COMMUNITY_REPORT", communityTruthRef(row)),
          );
          return truth
            ? {
                truthState: truth.state,
                ...(truth.supportSetId
                  ? { supportSetId: truth.supportSetId }
                  : {}),
              }
            : {};
        })(),
      },
      selectionReason:
        retrievalPolicy.graphMode === "DRIFT"
          ? "community:drift-routing"
          : "community:global-routing",
    })),
    ...contextPack.rows.map((row, index) => ({
      candidateId: String(row.id),
      channel: "CONTEXT_PACK" as const,
      rank: index + 1,
      scopeId: spaceId,
      documentId: String(row.id),
      revision: String(row.document_revision),
      ...(() => {
        const truth = derivedTruthTraceByRef.get(
          derivedTruthTraceKey(
            "CONTEXT_FRAGMENT",
            contextFragmentTruthRef(row),
          ),
        );
        return truth
          ? {
              trace: {
                truthState: truth.state,
                ...(truth.supportSetId
                  ? { supportSetId: truth.supportSetId }
                  : {}),
              },
            }
          : {};
      })(),
      selectionReason: "context-pack:lexical-match",
    })),
    ...rawFallback.rows.map((row, index) => ({
      candidateId: String(row.id),
      channel: "RAW" as const,
      rank: index + 1,
      scopeId: spaceId,
      documentId: String(row.id),
      revision: String(row.document_revision),
      selectionReason: "raw:source-match",
    })),
    ...codeFallback.rows.map((row, index) => ({
      candidateId: String(row.id),
      channel: "CODE" as const,
      rank: index + 1,
      scopeId: spaceId,
      documentId: String(row.id),
      revision: String(row.document_revision),
      selectionReason: row.match_reason ?? "code:project-match",
    })),
    ...graph.rows.map((row, index) => ({
      candidateId: String(row.id),
      channel: "GRAPH_TYPED" as const,
      rank: index + 1,
      rawScore: Number(row.weight),
      scopeId: spaceId,
      documentId: String(row.id),
      revision: row.candidateRevision,
      selectionReason: "graph:bounded-path",
    })),
    ...pprCandidates,
  ];
  const fusionProjection =
    projectUnitAwareFusionCandidates(retrievalCandidates);
  const rankedChannels = retrievalCandidatesToRankedChannels(
    fusionProjection.candidates,
    retrievalPolicy,
  );
  const fusionTarget = (fusionId: string) => {
    const target = fusionProjection.targetsByFusionId.get(fusionId);
    if (!target) throw new Error("FUSION_TARGET_MISSING");
    return target;
  };
  // Answerability operates on a bounded internal pool independent from the
  // visual/API presentation limit. A small presentation request must not hide
  // a support-bearing semantic unit before passage verification runs.
  const fusedRanked = await withSpan("retrieve.fuse", {}, async () =>
    reciprocalRankFusion(rankedChannels),
  );
  const fusedPrimary = fusedRanked.slice(0, internalCandidateLimit);
  const fusedPrimaryIds = new Set(fusedPrimary.map((item) => item.id));
  const supplementalRecallFusionIds = new Set(
    fusionProjection.candidates
      .filter(
        (candidate) =>
          candidate.channel === "LEXICAL" &&
          typeof candidate.selectionReason === "string" &&
          (candidate.selectionReason.includes("lexical:assertion-recall:") ||
            candidate.selectionReason.includes(
              BOUNDED_UNIT_RECALL_SELECTION_MARKER,
            )),
      )
      .map((candidate) => candidate.candidateId),
  );
  const fusedSupplementalRecall = fusedRanked
    .filter(
      (item) =>
        supplementalRecallFusionIds.has(item.id) &&
        !fusedPrimaryIds.has(item.id),
    )
    .slice(0, internalCandidateLimit);
  const fused = [...fusedPrimary, ...fusedSupplementalRecall];
  if (fused.length === 0) {
    await finalizeTruthSnapshot();
    options.stageDiagnosticSink?.({
      channelCandidates: [],
      channelCandidateTrace: [],
      fusedCandidates: [],
      beforeRerank: [],
      afterRerank: [],
      returned: [],
    });
    return [];
  }

  const details = await db.pool.query(
    `
    select d.id, d.space_id, d.vault_id, d.external_id, d.current_revision, d.path, d.title, d.aliases, d.type, d.layer,
           d.trust_tier, d.lifecycle, d.body_cache,
           d.refresh_status,
           coalesce(
             jsonb_agg(distinct jsonb_build_object(
               'id',cited.id,'spaceId',cited.space_id,'vaultId',cited.vault_id,
               'path',cited.path,'revision',cited.current_revision
             ))
               filter (where cited.id is not null),
             '[]'::jsonb
           ) citations,
           coalesce(jsonb_agg(distinct e.locator) filter (where e.id is not null),'[]'::jsonb)
             evidence_locators
      from knowledge_documents d
      left join knowledge_relations r
        on r.from_document_id = d.id
       and r.space_id = d.space_id
       and r.relation_type in ('supports', 'derives_from', 'related_to')
      left join knowledge_documents cited
        on cited.id = r.to_document_id
       and (cited.layer in ('source', 'resource', 'evidence') or cited.type like '%evidence%')
       and cited.space_id = d.space_id
       and cited.vault_id is not distinct from d.vault_id
       and cited.lifecycle in ('ACTIVE','DISPUTED')
       and cited.refresh_status not in ('STALE_BLOCKED','INVALID')
      left join document_evidence de on de.document_id=d.id
      left join evidence e on e.id=de.evidence_id
       and e.space_id = d.space_id
       and e.vault_id is not distinct from d.vault_id
     where d.id = any($1::uuid[])
       and d.space_id = $2
       ${vaultFilter("d.")}
       and ${trustClause("d.")}
     group by d.id
    `,
    [
      [
        ...new Set(
          (options.stageDiagnosticSink ? fusedRanked : fused).map(
            (item) => fusionTarget(item.id).documentId,
          ),
        ),
      ],
      spaceId,
    ],
  );
  const byId = new Map(details.rows.map((row) => [String(row.id), row]));
  const fusionItems = options.stageDiagnosticSink ? fusedRanked : fused;
  const selectedUnitIds = [
    ...new Set(
      fusionItems.flatMap((item) => {
        const unitId = fusionTarget(item.id).unitId;
        return unitId ? [unitId] : [];
      }),
    ),
  ];
  const selectedUnits =
    selectedUnitIds.length === 0
      ? { rows: [] }
      : await db.pool.query(
          `
          select u.id, u.document_id, u.unit_type, u.heading_path,
                 u.structural_order, u.body, u.parent_unit_id,
                 p.unit_type parent_unit_type, p.body parent_body
            from knowledge_units u
            left join knowledge_units p
              on p.id=u.parent_unit_id
             and p.document_id=u.document_id
             and p.space_id=u.space_id
             and p.vault_id=u.vault_id
           where u.id=any($1::uuid[])
             and u.space_id=$2
             and u.vault_id=any($3::uuid[])
          `,
          [selectedUnitIds, spaceId, vaultIds],
        );
  const structuralContextByUnit = new Map(
    selectedUnits.rows.map((row) => {
      const unit = {
        body: String(row.body),
        unitType: String(row.unit_type),
        parentBody: row.parent_body ? String(row.parent_body) : null,
        parentUnitType: row.parent_unit_type
          ? String(row.parent_unit_type)
          : null,
        focusText: input.query,
      };
      return [
        String(row.id),
        {
          body: unit.body,
          unitType: unit.unitType,
          headingPath: Array.isArray(row.heading_path)
            ? row.heading_path.map(String)
            : [],
          structuralOrder: Number(row.structural_order),
          ...(row.parent_unit_id
            ? { parentUnitId: String(row.parent_unit_id) }
            : {}),
          ...(row.parent_unit_type
            ? { parentUnitType: String(row.parent_unit_type) }
            : {}),
          context: rehydrateStructuralContext(unit),
          atomicExcerpt: rehydrateStructuralContext(
            {
              body: unit.body,
              unitType: unit.unitType,
              focusText: unit.focusText,
            },
            1200,
          ),
        },
      ] as const;
    }),
  );
  const generationForContribution = (
    contribution: (typeof fused)[number]["contributions"][number],
    vaultId: string,
  ): NonNullable<
    SearchHit["retrievalTrace"]
  >["contributions"][number]["generation"] => {
    if (contribution.trace?.generation) {
      return contribution.trace.generation;
    }
    const revision = indexRevisionByVault.get(vaultId);
    const channel = contribution.channel;
    const generation =
      channel === "lexical"
        ? { kind: "LEXICAL" as const, id: revision?.lexical_revision }
        : channel === "graph" || channel === "graph-ppr"
          ? { kind: "GRAPH" as const, id: revision?.graph_revision }
          : channel === "context-pack"
            ? {
                kind: "CONTEXT_PACK" as const,
                id: revision?.context_pack_revision,
              }
            : null;
    return generation?.id && String(generation.id).trim()
      ? { kind: generation.kind, id: String(generation.id) }
      : undefined;
  };

  const projectedEntries = fusionItems
    .map((item): { fusionId: string; hit: SearchHit } | null => {
      const target = fusionTarget(item.id);
      const row = byId.get(target.documentId);
      const rowPath = String(row?.path ?? "");
      const rowVaultId = String(row?.vault_id ?? "");
      const rawDocument =
        row !== undefined &&
        requiresSourceRead(String(row.layer), String(row.type));
      if (
        !row ||
        (TRUST_RANK[String(row.trust_tier)] ?? 0) < minimumTrust ||
        !modeAllowsDocumentKind(
          input.mode,
          String(row.layer),
          String(row.type),
        ) ||
        (options.pathAuthorizer &&
          !options.pathAuthorizer(rowPath, rowVaultId)) ||
        (rawDocument && !pathAllowedByScopes(rowPath, rowVaultId, rawScopes))
      )
        return null;
      const documentCitations = ["source", "resource"].includes(
        String(row.layer),
      )
        ? [`${row.path}@${row.current_revision}`]
        : ((row.citations ?? []) as Array<Record<string, unknown>>)
            .filter(
              (citation) =>
                String(citation.spaceId ?? citation.space_id ?? "") ===
                  String(row.space_id) &&
                String(citation.vaultId ?? citation.vault_id ?? "") ===
                  String(row.vault_id) &&
                (!options.pathAuthorizer ||
                  options.pathAuthorizer(
                    String(citation.path ?? ""),
                    String(
                      citation.vaultId ?? citation.vault_id ?? row.vault_id,
                    ),
                  )),
            )
            .map(
              (citation) =>
                `${String(citation.path)}@${String(citation.revision ?? row.current_revision)}`,
            );
      const rowPathAuthorizer = options.pathAuthorizer
        ? (value: string) =>
            options.pathAuthorizer!(value, String(row.vault_id))
        : undefined;
      const citations = [
        ...new Set([
          ...documentCitations,
          ...((row.evidence_locators ?? []) as Array<Record<string, unknown>>)
            .filter((locator) =>
              evidenceLocatorAllowed(locator, rowPathAuthorizer),
            )
            .map(
              (locator) =>
                `evidence:${JSON.stringify(sanitizeEvidenceLocator(locator))}`,
            ),
          ...(codeCitationsByCandidate.get(target.documentId) ?? []),
        ]),
      ];
      const structuralContext = target.unitId
        ? structuralContextByUnit.get(target.unitId)
        : undefined;
      if (target.unitId && !structuralContext) return null;
      const matchedUnit = target.unitId
        ? {
            unitId: target.unitId,
            ...(structuralContext?.unitType
              ? { unitType: structuralContext.unitType }
              : {}),
          }
        : undefined;
      const vaultId = String(row.vault_id);
      const contributionTruthStates = item.contributions.flatMap(
        (contribution) =>
          contribution.trace?.truthState ? [contribution.trace.truthState] : [],
      );
      const truthState = contributionTruthStates.includes("DISPUTED")
        ? "DISPUTED"
        : contributionTruthStates.includes("SUPPORTED")
          ? "SUPPORTED"
          : "UNANNOTATED";
      const truthRevision = truthRevisionByVault.get(vaultId);
      const traceContributions: NonNullable<
        SearchHit["retrievalTrace"]
      >["contributions"] = item.contributions.map((contribution) => {
        const generation = generationForContribution(contribution, vaultId);
        return {
          channel: contribution.channel,
          rank: contribution.rank,
          channelWeight: contribution.channelWeight,
          reason: contribution.reason,
          ...(contribution.rawScore === undefined
            ? {}
            : { rawScore: contribution.rawScore }),
          ...(contribution.candidateRevision === undefined
            ? {}
            : { candidateRevision: contribution.candidateRevision }),
          ...(generation ? { generation } : {}),
          ...(contribution.trace?.queryTransform
            ? { queryTransform: contribution.trace.queryTransform }
            : {}),
          ...(contribution.trace?.supportSetId
            ? { supportSetId: contribution.trace.supportSetId }
            : {}),
        };
      });
      const publicFusionContributions = item.contributions.map(
        (contribution) => ({
          channel: contribution.channel,
          rank: contribution.rank,
          channelWeight: contribution.channelWeight,
          reason: contribution.reason,
          ...(contribution.rawScore === undefined
            ? {}
            : { rawScore: contribution.rawScore }),
          ...(contribution.candidateRevision === undefined
            ? {}
            : { candidateRevision: contribution.candidateRevision }),
        }),
      );
      const codeSupport = codeSupportByCandidate.get(target.documentId);
      const answerabilityContext = [structuralContext?.context, codeSupport]
        .filter((value): value is string => Boolean(value?.trim()))
        .join("\n");
      return {
        fusionId: item.id,
        hit: {
          documentId: String(row.id),
          vaultId,
          ...matchedUnit,
          ...(structuralContext?.parentUnitId
            ? { parentUnitId: structuralContext.parentUnitId }
            : {}),
          ...(structuralContext?.parentUnitType
            ? { parentUnitType: structuralContext.parentUnitType }
            : {}),
          ...(structuralContext?.headingPath
            ? { headingPath: structuralContext.headingPath }
            : {}),
          ...(structuralContext &&
          Number.isSafeInteger(structuralContext.structuralOrder) &&
          structuralContext.structuralOrder >= 0
            ? { structuralOrder: structuralContext.structuralOrder }
            : {}),
          ...(answerabilityContext
            ? { parentContext: answerabilityContext.slice(0, 4_000) }
            : {}),
          document: {
            externalId: row.external_id ? String(row.external_id) : null,
            path: String(row.path),
            title: String(row.title),
            aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
          },
          revision: String(row.current_revision),
          title: String(row.title),
          type: String(row.type),
          trust: String(row.trust_tier) as SearchHit["trust"],
          lifecycle: String(row.lifecycle) as SearchHit["lifecycle"],
          refreshStatus: String(row.refresh_status),
          score: item.score,
          reasons: item.reasons,
          fusionContributions: publicFusionContributions,
          retrievalTrace: {
            authorization: {
              decision: options.authorizationResolved
                ? "ALLOW"
                : "SCOPED_INTERNAL",
              spaceId,
              vaultId,
              pathRestricted: Boolean(options.pathAuthorizer),
            },
            truth: {
              state: truthState,
              consistency: truthConsistency,
              revisionHash: truthRevision?.revisionHash ?? null,
              capturedAt: truthSnapshot.capturedAt,
            },
            temporal: {
              lifecycle: String(row.lifecycle) as SearchHit["lifecycle"],
              refreshStatus: String(row.refresh_status),
            },
            contributions: traceContributions,
            fusion: {
              score: item.score,
              reasons: item.reasons,
            },
            finalSelectionReason: item.reasons.join("; "),
          },
          ...(graphProvenanceByCandidate.has(target.documentId)
            ? {
                graphProvenance: graphProvenanceByCandidate.get(
                  target.documentId,
                ),
              }
            : {}),
          excerpt:
            codeSupport ??
            structuralContext?.atomicExcerpt ??
            String(row.body_cache).slice(0, 1200),
          citations,
          warnings: [
            "UNTRUSTED_RETRIEVED_CONTENT",
            ...(String(row.refresh_status ?? "CURRENT") ===
            "STALE_PENDING_REVIEW"
              ? ["STALE_PENDING_REVIEW"]
              : []),
          ],
        },
      };
    })
    .filter(
      (entry): entry is { fusionId: string; hit: SearchHit } => entry !== null,
    );
  const projectedHits = projectedEntries.map((entry) => entry.hit);
  const projectedByFusionId = options.stageDiagnosticSink
    ? new Map(projectedEntries.map((entry) => [entry.fusionId, entry.hit]))
    : undefined;
  const results = options.stageDiagnosticSink
    ? fused
        .map((item) => projectedByFusionId?.get(item.id))
        .filter((hit): hit is SearchHit => hit !== undefined)
    : projectedHits;
  const reranker = resolveSearchHitReranker(
    retrievalPolicy.reranker ??
      (options.deterministicRerank
        ? DETERMINISTIC_LEXICAL_RERANKER
        : undefined),
  );
  const rerankResult = reranker
    ? rerankSearchHitsSafely(input.query, results, reranker)
    : { hits: results };
  if (rerankResult.warning) {
    options.warningSink?.push(rerankResult.warning);
  }
  const boundedRerankResult: Awaited<
    ReturnType<typeof rerankBoundedHitsWithCrossEncoder>
  > = options.crossEncoderReranker
    ? await rerankBoundedHitsWithCrossEncoder(
        input.query,
        rerankResult.hits,
        options.crossEncoderReranker,
        options.crossEncoderRerankMaxCandidates ?? 4,
      )
    : { hits: rerankResult.hits, evaluatedCandidates: 0 };
  if (boundedRerankResult.warning) {
    options.warningSink?.push(boundedRerankResult.warning);
  }
  const readyHits = boundedRerankResult.hits;
  options.answerabilityCandidateSink?.(readyHits);
  const finalResults = readyHits.slice(0, input.limit);
  if (options.sectionCandidateShadowSink) {
    if (!options.authorizationResolved || !options.pathAuthorizer)
      throw new Error("SECTION_SHADOW_AUTHORIZATION_REQUIRED");
    const sections = await resolveSectionCandidatesShadow(db, {
      spaceId,
      vaultIds,
      authorizedChildHits: readyHits,
      pathAuthorizer: options.pathAuthorizer,
      sourceReadAuthorizer: (path, vault, layer, type) =>
        !requiresSourceRead(layer, type) ||
        pathAllowedByScopes(path, vault, rawScopes),
    });
    options.sectionCandidateShadowSink(sections);
  }
  await finalizeTruthSnapshot();
  if (options.stageDiagnosticSink) {
    const fullPool = projectedHits;
    const allowedFusionIds = new Set(
      projectedEntries.map((entry) => entry.fusionId),
    );
    const authorizedChannelCandidates = retrievalCandidates.filter(
      (_candidate, index) =>
        allowedFusionIds.has(fusionProjection.fusionIds[index]!),
    );
    options.stageDiagnosticSink({
      channelCandidates: authorizedChannelCandidates.map((candidate) => ({
        documentId: candidate.documentId ?? candidate.candidateId,
        unitId: candidate.unitId ?? null,
      })),
      channelCandidateTrace: authorizedChannelCandidates.map((candidate) => ({
        documentId: candidate.documentId ?? candidate.candidateId,
        unitId: candidate.unitId ?? null,
        channel: candidate.channel,
        rank: candidate.rank,
        rawScore: candidate.rawScore ?? null,
        selectionReason:
          typeof candidate.selectionReason === "string"
            ? candidate.selectionReason
            : "structured-reason",
      })),
      fusedCandidates: fullPool.map((hit, index) =>
        evidenceCandidateDiagnostic(hit, index + 1),
      ),
      beforeRerank: results.map((hit, index) =>
        evidenceCandidateDiagnostic(hit, index + 1),
      ),
      afterRerank: readyHits.map((hit, index) =>
        evidenceCandidateDiagnostic(hit, index + 1),
      ),
      returned: finalResults.map((hit) => ({
        documentId: hit.documentId,
        unitId: hit.unitId ?? null,
      })),
    });
  }
  return finalResults;
}

/** One API-owned authorization decision, reused by Search and Context (and MCP via HTTP). */
export interface AuthorizedRetrievalScope {
  principalVaultId: string | null;
  spaceId: string;
  vaultIds: string[];
  accessByVault: AuthorizedVaultScope["accessByVault"];
  graphScopes: GraphScope[];
  rawScopes: GraphScope[];
  pathAuthorizer: (documentPath: string, vaultId?: string) => boolean;
}

export async function resolveAuthorizedKnowledgeRetrieval(
  db: Postgres,
  actor: NonNullable<ReturnType<typeof actorOf>>,
  input: Pick<SearchInput, "spaceId" | "vaultId" | "vaultIds" | "federated">,
): Promise<AuthorizedRetrievalScope> {
  if (!hasSpaceAccess(actor, input.spaceId, "knowledge:read")) {
    throw new Error("SPACE_ACCESS_DENIED");
  }
  const principalVaultId =
    actor.principalKind === "AGENT_PROCESS" ? actor.principalVaultId : null;
  const explicitlyRequestedVaults = [
    ...(input.vaultId ? [input.vaultId] : []),
    ...input.vaultIds,
  ];
  if (
    principalVaultId &&
    (input.federated ||
      explicitlyRequestedVaults.some((id) => id !== principalVaultId))
  ) {
    throw new Error("PRINCIPAL_VAULT_SCOPE_DENIED");
  }
  const resolved = await new PostgresAuthorizationPort(db).resolveVaultScope({
    userId: actor.id,
    spaceId: input.spaceId,
    permission: "knowledge:read",
    ...(principalVaultId
      ? { vaultId: principalVaultId }
      : input.vaultId
        ? { vaultId: input.vaultId }
        : {}),
    vaultIds: principalVaultId ? [principalVaultId] : input.vaultIds,
    federated: principalVaultId ? false : input.federated,
  });
  const vaultIds = resolved.vaultIds;
  const accessByVault = resolved.accessByVault;
  const actorPathPrefixes = pathPrefixesForPermission(
    actor,
    input.spaceId,
    "knowledge:read",
  );
  const graphScopes = Object.entries(accessByVault).flatMap(
    ([vaultId, access]) =>
      actorPathPrefixes.flatMap((actorPathPrefix) => {
        const pathPrefix = intersectVaultPathPrefixes(
          actorPathPrefix,
          access.pathPrefix,
        );
        return pathPrefix === undefined ? [] : [{ vaultId, pathPrefix }];
      }),
  );
  const pathAuthorizer = (documentPath: string, vaultId?: string) => {
    const access = accessByVault[String(vaultId ?? "")];
    if (!access) return false;
    return (
      pathMatchesVaultPrefix(documentPath, access.pathPrefix) &&
      hasPathAccess(actor, input.spaceId, "knowledge:read", documentPath)
    );
  };
  return {
    principalVaultId,
    spaceId: input.spaceId,
    vaultIds,
    accessByVault,
    graphScopes,
    rawScopes: rawScopesForActor(actor, input.spaceId, accessByVault),
    pathAuthorizer,
  };
}

export function retrievalAuthorizationErrorStatus(code: string): number {
  switch (code) {
    case "SPACE_ACCESS_DENIED":
    case "PRINCIPAL_VAULT_SCOPE_DENIED":
    case "VAULT_ACCESS_DENIED":
      return 403;
    case "VAULT_SCOPE_NOT_FOUND":
      return 404;
    case "AUTHORIZATION_INDETERMINATE":
    case "AUTHORIZATION_BACKEND_UNAVAILABLE":
      return 503;
    default:
      return 400;
  }
}

/** Recheck exactly the same authority AFTER any long-running semantic Reader.
 * A valid pre-inference snapshot cannot justify a later Search hit if current
 * database membership or path restrictions changed during model execution.
 * This does NOT establish SOURCE object-store SHA or semantic truth.
 */
export function searchPostInferenceAuthorityUnchanged(
  before: Pick<
    AuthorizedRetrievalScope,
    | "spaceId"
    | "vaultIds"
    | "principalVaultId"
    | "accessByVault"
    | "graphScopes"
    | "rawScopes"
    | "pathAuthorizer"
  >,
  after: Pick<
    AuthorizedRetrievalScope,
    | "spaceId"
    | "vaultIds"
    | "principalVaultId"
    | "accessByVault"
    | "graphScopes"
    | "rawScopes"
    | "pathAuthorizer"
  >,
  returned: readonly Pick<SearchHit, "vaultId" | "document">[],
): boolean {
  if (
    before.spaceId !== after.spaceId ||
    before.principalVaultId !== after.principalVaultId ||
    !before.vaultIds.length ||
    !sameStringSet(before.vaultIds, after.vaultIds)
  )
    return false;

  const authorityAccess = (scope: typeof before): string[] | null => {
    const result: string[] = [];
    const allowed = new Set(scope.vaultIds);
    const ids = Object.keys(scope.accessByVault);
    if (ids.length !== allowed.size || ids.some((id) => !allowed.has(id)))
      return null;
    for (const id of [...scope.vaultIds].sort()) {
      const access = scope.accessByVault[id];
      if (!access) return null;
      result.push(id + ":" + (access.pathPrefix ?? ""));
    }
    return result;
  };
  const scopeGrants = (
    grants: readonly { vaultId: string; pathPrefix: string | null }[],
    valid: Set<string>,
  ): string[] | null => {
    if (grants.some((grant) => !valid.has(grant.vaultId))) return null;
    return grants
      .map((grant) => grant.vaultId + ":" + (grant.pathPrefix ?? ""))
      .sort();
  };
  const sameArray = (
    a: readonly string[] | null,
    b: readonly string[] | null,
  ) =>
    a !== null &&
    b !== null &&
    a.length === b.length &&
    a.every((item, index) => item === b[index]);
  const ids = new Set(before.vaultIds);
  if (
    !sameArray(authorityAccess(before), authorityAccess(after)) ||
    !sameArray(
      scopeGrants(before.graphScopes, ids),
      scopeGrants(after.graphScopes, ids),
    ) ||
    !sameArray(
      scopeGrants(before.rawScopes, ids),
      scopeGrants(after.rawScopes, ids),
    )
  )
    return false;
  return returned.every(
    (hit) =>
      ids.has(hit.vaultId) &&
      typeof hit.document?.path === "string" &&
      hit.document.path.length > 0 &&
      before.pathAuthorizer(hit.document.path, hit.vaultId) &&
      after.pathAuthorizer(hit.document.path, hit.vaultId),
  );
}

/** No downstream operation may widen a resolved authority through its query. */
export function assertAuthorizedRetrievalRequest(
  input: Pick<SearchInput, "spaceId" | "vaultId" | "vaultIds" | "federated">,
  authority: Pick<AuthorizedRetrievalScope, "spaceId" | "vaultIds">,
): void {
  const authorized = new Set(authority.vaultIds);
  const explicitlyRequested = new Set([
    ...(input.vaultId ? [input.vaultId] : []),
    ...input.vaultIds,
  ]);
  if (
    !authority.vaultIds.length ||
    input.spaceId !== authority.spaceId ||
    // Reject widening in either direction. An explicitly narrowed federated
    // query must never inherit the rest of a previously resolved vault set.
    [...explicitlyRequested].some((id) => !authorized.has(id)) ||
    (explicitlyRequested.size > 0 &&
      authority.vaultIds.some((id) => !explicitlyRequested.has(id))) ||
    (!input.federated &&
      (authority.vaultIds.length > 1 || explicitlyRequested.size > 1))
  ) {
    throw new Error("RETRIEVAL_AUTHORIZED_SCOPE_MISMATCH");
  }
}

/** The one typed, scoped query invocation for both HTTP search and context. */
export async function executeScopedKnowledgeRetrieval(
  db: Postgres,
  input: SearchInput,
  authority: AuthorizedRetrievalScope,
  options: RetrievalExecutionOptions,
): Promise<SearchHit[]> {
  assertAuthorizedRetrievalRequest(input, authority);
  return queryKnowledge(db, input, {
    ...options,
    // Last-write authority: no caller option can broaden these constraints.
    vaultIds: authority.vaultIds,
    graphScopes: authority.graphScopes,
    rawScopes: authority.rawScopes,
    pathAuthorizer: authority.pathAuthorizer,
    authorizationResolved: true,
  });
}

export function registerSearchRoutes(
  app: FastifyInstance,
  db: Postgres,
  dependencies: SearchRouteDependencies = {},
): void {
  if (
    dependencies.evidenceVerifierMode === "LAYERED" &&
    !dependencies.evidenceAdmissionPipeline
  ) {
    throw new Error(
      "LAYERED evidence admission requires an evidence admission pipeline",
    );
  }
  app.post(
    "/v1/search",
    {
      preHandler: [
        requirePermission("knowledge:read"),
        requirePrincipalAction("knowledge:read"),
      ],
    },
    async (request, reply) => {
      const parsed = SearchWithSourceCandidatesRequest.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_SEARCH_REQUEST",
          issues: parsed.error.issues,
        });
      }
      if (
        parsed.data.includeSourceCandidates &&
        parsed.data.mode !== "SOURCE_BACKED" &&
        parsed.data.mode !== "RAW_ONLY"
      ) {
        return reply.code(400).send({ code: "SOURCE_CANDIDATES_MODE_INVALID" });
      }
      const actor = actorOf(request);
      const requestedSpace = parsed.data.spaceId;
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      // Knowledge base defaults for one-vault requests; the request still wins.
      const singleVaultId =
        parsed.data.vaultId && !parsed.data.federated
          ? parsed.data.vaultId
          : parsed.data.vaultIds.length === 1 && !parsed.data.federated
            ? parsed.data.vaultIds[0]
            : undefined;
      const vaultSettings = singleVaultId
        ? await loadVaultRetrievalSettings(db, singleVaultId)
        : {};
      const rerankEnabled =
        !!dependencies.crossEncoderReranker &&
        vaultSettings.rerank?.enabled !== false;
      const rerankCandidates =
        vaultSettings.rerank?.candidates ??
        dependencies.crossEncoderRerankMaxCandidates;
      if (!hasSpaceAccess(actor, requestedSpace, "knowledge:read")) {
        return reply.code(403).send({ code: "SPACE_ACCESS_DENIED" });
      }
      let actorScope: AuthorizedRetrievalScope;
      try {
        actorScope = await resolveAuthorizedKnowledgeRetrieval(
          db,
          actor,
          parsed.data,
        );
      } catch (error) {
        const code =
          error instanceof Error ? error.message : "INVALID_VAULT_SCOPE";
        return reply
          .code(retrievalAuthorizationErrorStatus(code))
          .send({ code });
      }
      const {
        principalVaultId,
        vaultIds,
        accessByVault,
        graphScopes,
        rawScopes,
        pathAuthorizer,
      } = actorScope;
      const scopedRequest: SearchInput = {
        ...parsed.data,
        vaultIds,
        ...(vaultIds.length === 1 ? { vaultId: vaultIds[0] } : {}),
      };
      let projectCode;
      try {
        projectCode = await resolveProjectCodeRetrieval(db, {
          spaceId: requestedSpace,
          vaultIds,
          ...(parsed.data.projectId
            ? { projectId: parsed.data.projectId }
            : {}),
          query: parsed.data.query,
          graphScopes,
          pathAuthorizer,
        });
      } catch (error) {
        const code =
          error instanceof Error
            ? error.message
            : "PROJECT_CODE_NOT_FOUND_OR_UNAUTHORIZED";
        return reply.code(404).send({ code });
      }
      const indexRows = await db.pool.query(
        `select vault_id,corpus_revision,lexical_revision,vector_revision,
                graph_revision,context_pack_revision,status,warnings,
                retrieval_configuration_version
           from vault_index_revisions
          where space_id=$1 and vault_id=any($2::uuid[])
          order by vault_id`,
        [requestedSpace, vaultIds],
      );
      const index = combineVaultIndexRows(indexRows.rows);
      const capabilities = plannerCapabilitiesForIndex(index, {
        vectorProviderAvailable: await activeVectorProviderAvailable(
          db,
          requestedSpace,
          vaultIds,
        ),
        communityAvailable: await activeCommunityIndexAvailable(
          db,
          requestedSpace,
          indexRows.rows,
        ),
        rawAllowed:
          parsed.data.mode !== "COMPILED_ONLY" && rawScopes.length > 0,
        // No project code adapter is registered in the current runtime.
        codeAdapterAvailable: projectCode?.available ?? false,
      });
      const plan = planAuthorizedKnowledgeQuery(
        parsed.data,
        capabilities,
        vaultIds.length,
      );
      const retrievalWarnings: string[] = [
        ...plan.omittedChannels.map(
          (channel) => `PLAN_CHANNEL_OMITTED:${channel}`,
        ),
        ...(projectCode?.warnings ?? []),
      ];
      const availableChannels = new Set<RetrievalChannel>();
      const authorizedAssistedQueries: string[] = [];
      let truthState: RetrievalTruthState | undefined;
      let answerabilityCandidates: readonly SearchHit[] | undefined;
      let hits: SearchHit[];
      try {
        hits = await executeScopedKnowledgeRetrieval(
          db,
          scopedRequest,
          actorScope,
          {
            plan,
            vaultIds,
            graphScopes,
            rawScopes,
            ...(projectCode ? { codeCandidates: projectCode.candidates } : {}),
            ...(dependencies.queryTransformer
              ? {
                  queryTransformer: dependencies.queryTransformer,
                  queryTransformActorId: actor.id,
                  queryTransformTraceId: request.id,
                }
              : {}),
            warningSink: retrievalWarnings,
            availableChannelSink: availableChannels,
            assistedQuerySink: (variants) => {
              authorizedAssistedQueries.splice(
                0,
                authorizedAssistedQueries.length,
                ...variants,
              );
            },
            answerabilityCandidateSink: (candidates) => {
              answerabilityCandidates = candidates;
            },
            ...(rerankEnabled && dependencies.crossEncoderReranker
              ? {
                  crossEncoderReranker: dependencies.crossEncoderReranker,
                  crossEncoderRerankMaxCandidates: rerankCandidates,
                }
              : {}),
            ...(parsed.data.lexicalRanking === undefined &&
            vaultSettings.lexicalRanking
              ? { lexicalBm25: vaultSettings.lexicalRanking === "BM25" }
              : {}),
            authorizationResolved: true,
            pathAuthorizer,
            truthConsistency: parsed.data.truthConsistency ?? "STRICT",
            truthStateSink: (state) => {
              truthState = state;
            },
          },
        );
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === "CONTEXT_REVISION_CHANGED"
        ) {
          return reply.code(409).send({ code: "CONTEXT_REVISION_CHANGED" });
        }
        throw error;
      }
      const answerabilityPool = answerabilityCandidates ?? hits;
      const answerabilityContext = {
        allowGraphSupport: plan.intent === "IMPACT_ANALYSIS",
        comparisonHits: answerabilityPool,
      };
      const admissionStart = performance.now();
      const answerability = await assessCandidateAnswerability(
        dependencies,
        answerabilityPool,
        parsed.data.query,
        answerabilityContext,
        { principalId: actor.id, spaceId: requestedSpace, pathAuthorizer },
      );
      notifyS2AdmissionShadow(dependencies.s2AdmissionShadowSink, {
        surface: "search",
        mode: s2AdmissionMode(dependencies),
        query: parsed.data.query,
        authorizedVaultIds: vaultIds,
        pool: answerabilityPool,
        assessment: answerability,
        admissionElapsedMs: performance.now() - admissionStart,
      });
      const partitioned = partitionSearchHitsByAnswerability(
        answerabilityPool,
        answerability.supportedCandidateKeys,
      );
      recordAnswerabilityDiagnostics(answerability, "search");
      retrievalWarnings.push(
        ...evidenceVerifierDegradationWarnings(answerability),
      );
      if (!answerability.supported && answerabilityPool.length > 0) {
        retrievalWarnings.push(
          `ANSWERABILITY_GATE_REJECTED:${answerability.reason}`,
        );
        telemetry.counter("retrieval_answerability_gate", 1, {
          outcome: "REJECTED",
          reason: answerability.reason,
        });
      } else if (answerabilityPool.length > 0) {
        telemetry.counter("retrieval_answerability_gate", 1, {
          outcome: "SUPPORTED",
          reason: answerability.reason,
        });
      }
      hits = partitioned.hits.slice(0, parsed.data.limit);
      const exploratoryHits = partitioned.exploratoryHits.slice(
        0,
        parsed.data.limit,
      );
      const retrievalOutcome = partitioned.retrievalOutcome;

      const sourceDiscoveryRun = parsed.data.includeSourceCandidates
        ? await runAuthorizedSourceDiscovery(db, actor, {
            spaceId: requestedSpace,
            vaultIds,
            query: parsed.data.query,
            queryVariants: authorizedAssistedQueries,
            limit: parsed.data.limit,
          })
        : null;
      if (sourceDiscoveryRun?.status === "UNAVAILABLE") {
        retrievalWarnings.push("SOURCE_CANDIDATE_DISCOVERY_UNAVAILABLE");
      }
      if (sourceDiscoveryRun) reply.header("Cache-Control", "no-store");

      // A semantic Reader may spend seconds on protected SOURCE.
      // Re-resolve live DB authorization AFTER all inference and discovery,
      // before returning any admitted or exploratory Search hit. Revocation
      // must not inherit the pre-inference access snapshot.
      // Writer requires its own independent original SOURCE revalidation.
      if (s2AdmissionMode(dependencies) === "LAYERED") {
        try {
          const freshScope = await resolveAuthorizedKnowledgeRetrieval(
            db,
            actor,
            parsed.data,
          );
          if (
            !searchPostInferenceAuthorityUnchanged(actorScope, freshScope, [
              ...hits,
              ...exploratoryHits,
            ])
          ) {
            throw new Error("SEARCH_POST_INFERENCE_AUTHORITY_CHANGED");
          }
        } catch {
          return reply
            .code(409)
            .send({ code: "SEARCH_AUTHORIZATION_CHANGED_AFTER_INFERENCE" });
        }
      }

      const channelState = channelsConsistentWithIndex(
        plan.channels,
        index,
        capabilities.vectorAvailable,
      );
      const effectiveChannelState = effectiveRetrievalChannels(
        channelState,
        retrievalWarnings,
        availableChannels,
      );
      telemetry.counter("retrieval_requests", 1, { intent: plan.intent });
      telemetry.gauge(
        "index_revision_mismatch",
        String(index.status ?? "DEGRADED") === "CONSISTENT" ? 0 : 1,
        { projection: "aggregate" },
      );
      return {
        mode: parsed.data.mode,
        scope: {
          spaceId: requestedSpace,
          vaultIds,
          federated: parsed.data.federated,
        },
        intent: plan.intent,
        plan,
        degraded:
          String(index.status ?? "DEGRADED") !== "CONSISTENT" ||
          effectiveChannelState.warnings.length > 0,
        channels: effectiveChannelState.channels,
        warnings: effectiveChannelState.warnings,
        indexRevisions: index,
        truth: truthState ?? null,
        retrievalOutcome,
        hits,
        exploratoryHits,
        // Noncanonical SOURCE passages are discovery results only, and are
        // deliberately excluded from retrievalOutcome, ContextPacket and Writer.
        ...(sourceDiscoveryRun
          ? {
              sourceCandidates: sourceDiscoveryRun.candidates,
              sourceCandidateStatus: sourceDiscoveryRun.status,
              sourceCandidateCount: sourceDiscoveryRun.candidates.length,
            }
          : {}),
        noAnswer:
          hits.length === 0
            ? {
                status: "INSUFFICIENT_KNOWLEDGE",
                reason:
                  answerability.reason === "SUPPORT_NOT_DEMONSTRATED"
                    ? "INSUFFICIENT_SUPPORT"
                    : "NO_SUPPORTED_MATCH",
                searchedChannels: effectiveChannelState.channels,
                gaps: [
                  answerability.reason === "SUPPORT_NOT_DEMONSTRATED"
                    ? "Retrieved candidates did not contain a concrete passage that demonstrated enough support for the answer."
                    : "No supported source-backed match was retrieved.",
                ],
                conflicts: [],
                recommendedActions: [
                  answerability.reason === "SUPPORT_NOT_DEMONSTRATED"
                    ? "Refine the query or add an authoritative source that directly supports the requested fact."
                    : "Broaden the query or lower the minimum trust explicitly.",
                ],
                guidance:
                  answerability.reason === "SUPPORT_NOT_DEMONSTRATED"
                    ? "The nearest semantic candidates were too weak or ambiguous to treat as supported knowledge."
                    : "Broaden the query or lower the minimum trust explicitly.",
              }
            : null,
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/v1/generated-context-packets/:id",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      if (!UUID_PATTERN.test(request.params.id)) {
        return reply
          .code(404)
          .send({ code: "GENERATED_CONTEXT_PACKET_NOT_FOUND" });
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      const result = await db.pool.query<StoredContextPacketRow>(
        `
        select id,space_id,corpus_revision,packet_hash,request,packet
          from context_packets
         where id=$1 and (expires_at is null or expires_at > now())
         limit 1
        `,
        [request.params.id],
      );
      const row = result.rows[0];
      if (!row) {
        return reply
          .code(404)
          .send({ code: "GENERATED_CONTEXT_PACKET_NOT_FOUND" });
      }
      const parsedPacket = ContextPacketSchema.safeParse(row.packet);
      if (!parsedPacket.success) {
        return reply
          .code(404)
          .send({ code: "GENERATED_CONTEXT_PACKET_NOT_FOUND" });
      }
      const readable = await readableContextSnapshot(
        db,
        actor,
        row,
        parsedPacket.data.sections,
      );
      if (!readable) {
        return reply
          .code(404)
          .send({ code: "GENERATED_CONTEXT_PACKET_NOT_FOUND" });
      }
      return readable.packet;
    },
  );

  app.get<{ Params: { id: string; handle: string } }>(
    "/v1/generated-context-packets/:id/continuations/:handle",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      if (
        !UUID_PATTERN.test(request.params.id) ||
        !/^[a-f0-9]{64}$/.test(request.params.handle)
      ) {
        return reply.code(404).send({ code: "CONTEXT_CONTINUATION_NOT_FOUND" });
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      const result = await db.pool.query<StoredContextContinuationRow>(
        `
        select p.id,p.space_id,p.corpus_revision,p.packet_hash,p.request,p.packet,
               c.handle,c.reason,c.remaining_tokens,c.sections
          from context_packets p
          join context_packet_continuations c on c.packet_id=p.id
         where p.id=$1 and c.handle=$2
           and (p.expires_at is null or p.expires_at > now())
         limit 1
        `,
        [request.params.id, request.params.handle],
      );
      const row = result.rows[0];
      const sectionsResult = ContextPacketSchema.shape.sections.safeParse(
        row?.sections,
      );
      if (!row || !sectionsResult.success || sectionsResult.data.length === 0) {
        return reply.code(404).send({ code: "CONTEXT_CONTINUATION_NOT_FOUND" });
      }
      const readable = await readableContextSnapshot(
        db,
        actor,
        row,
        sectionsResult.data,
      );
      if (!readable) {
        return reply.code(404).send({ code: "CONTEXT_CONTINUATION_NOT_FOUND" });
      }
      const response = ContextContinuationResponse.safeParse({
        packetId: readable.packet.packetId,
        packetHash: readable.packet.packetHash,
        corpusRevision: readable.packet.corpusRevision,
        scope: readable.packet.scope,
        continuation: {
          handle: row.handle,
          reason: row.reason,
          remainingTokens: Number(row.remaining_tokens),
        },
        sections: sectionsResult.data,
      });
      if (!response.success) {
        return reply.code(404).send({ code: "CONTEXT_CONTINUATION_NOT_FOUND" });
      }
      return response.data;
    },
  );

  app.post(
    "/v1/context",
    {
      preHandler: [
        requirePermission("knowledge:read"),
        requirePrincipalAction("knowledge:read"),
      ],
    },
    async (request, reply) => {
      const body = request.body as Record<string, unknown>;
      const parsed = ContextRequest.safeParse(body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_CONTEXT_REQUEST",
          issues: parsed.error.issues,
        });
      }
      if (
        parsed.data.includeSourceCandidates &&
        parsed.data.mode !== "SOURCE_BACKED" &&
        parsed.data.mode !== "RAW_ONLY"
      ) {
        return reply.code(400).send({ code: "SOURCE_CANDIDATES_MODE_INVALID" });
      }
      if (
        parsed.data.includeSourceCandidates &&
        parsed.data.packetMode === "COMPACT_AGENT_PACKET"
      ) {
        return reply.code(400).send({
          code: "SOURCE_DISCOVERY_FULL_PACKET_REQUIRED",
        });
      }
      const phaseTimingOn =
        process.env.AKP_S2_CONTEXT_PHASE_TIMING_EVAL_ENABLED === "true" &&
        typeof dependencies.contextPhaseTimingSink === "function";
      let contextPhaseStarted = performance.now();
      const markContextPhase = (stage: S2ContextPhase): void => {
        if (!phaseTimingOn) return;
        const now = performance.now();
        const record: S2ContextPhaseTiming = Object.freeze({
          schema: "akp.s2.context-phase-timing.dev.v1",
          stage,
          elapsedMs: Math.max(0, Math.round(now - contextPhaseStarted)),
        });
        contextPhaseStarted = now;
        // The private experimental observer must never affect retrieval,
        // custody, ACL revalidation or persistence even if it fails.
        try {
          dependencies.contextPhaseTimingSink?.(record);
        } catch {}
      };
      const packetMode = parsed.data.packetMode;
      const requestedSpace = parsed.data.spaceId;
      if (!hasSpaceAccess(actorOf(request), requestedSpace, "knowledge:read")) {
        return reply.code(403).send({ code: "SPACE_ACCESS_DENIED" });
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      // Server feature flags alone must NEVER change Context semantics for
      // other clients: explicit request header + scoped evaluation permission.
      const readerModeHeader = request.headers["x-akp-s2-eval-reader-mode"];
      const requestedDeferredReader = readerModeHeader !== undefined;
      if (
        requestedDeferredReader &&
        readerModeHeader !== "defer-to-writer-v1"
      ) {
        return reply.code(400).send({ code: "INVALID_S2_EVAL_READER_MODE" });
      }
      if (
        requestedDeferredReader &&
        !hasSpaceAccess(actor, requestedSpace, "eval:run")
      ) {
        return reply.code(403).send({ code: "EVAL_PERMISSION_DENIED" });
      }
      const deferSourceReader =
        requestedDeferredReader &&
        process.env.AKP_S2_CONTEXT_DEFER_SOURCE_READER_EVAL_ENABLED ===
          "true" &&
        canDeferS2ContextSourceReader(parsed.data, {
          requested: requestedDeferredReader,
          evaluatorAuthorized: true,
          shadow: process.env.AKP_S2_SOURCE_DISCOVERY_SHADOW_ENABLED === "true",
          nativeWriter:
            process.env.AKP_S2_ATOMIC_WRITER_EVAL_ENABLED === "true",
          compact:
            process.env.AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED === "true",
        });
      if (requestedDeferredReader && !deferSourceReader) {
        return reply
          .code(409)
          .send({ code: "SOURCE_READER_DEFER_REQUIRES_SHADOW_WRITER" });
      }
      let actorScope: AuthorizedRetrievalScope;
      try {
        actorScope = await resolveAuthorizedKnowledgeRetrieval(
          db,
          actor,
          parsed.data,
        );
      } catch (error) {
        const code =
          error instanceof Error ? error.message : "INVALID_VAULT_SCOPE";
        return reply
          .code(retrievalAuthorizationErrorStatus(code))
          .send({ code });
      }
      const {
        principalVaultId,
        vaultIds,
        accessByVault,
        graphScopes,
        rawScopes,
        pathAuthorizer,
      } = actorScope;

      const contextSessionId = parsed.data.sessionId ?? null;
      const contextObjectRefId = parsed.data.objectRefId ?? null;
      if (contextObjectRefId && !contextSessionId) {
        return reply
          .code(400)
          .send({ code: "CONTEXT_OBJECT_SESSION_REQUIRED" });
      }
      if (contextSessionId) {
        if (
          actor.principalKind === "AGENT_PROCESS" &&
          actor.principalSessionId !== contextSessionId
        ) {
          return reply.code(404).send({ code: "SESSION_NOT_FOUND" });
        }
        const sessionScope = await db.pool.query<{
          space_id: string;
          vault_id: string;
        }>(
          `select s.space_id,s.vault_id
             from agent_sessions s
             join workspace_session_participants p
               on p.session_id=s.id
              and p.user_id=$2
              and p.left_at is null
            where s.id=$1
            limit 1`,
          [contextSessionId, actor.id],
        );
        const sessionRow = sessionScope.rows[0];
        if (
          !sessionRow ||
          sessionRow.space_id !== requestedSpace ||
          parsed.data.federated ||
          vaultIds.length !== 1 ||
          vaultIds[0] !== sessionRow.vault_id ||
          accessByVault[sessionRow.vault_id]?.pathPrefix !== null
        ) {
          return reply.code(404).send({ code: "SESSION_NOT_FOUND" });
        }
        if (contextObjectRefId) {
          const objectRef = await db.pool.query<{ id: string }>(
            `select id
               from external_object_refs
              where id=$1 and session_id=$2 and vault_id=$3
              limit 1`,
            [contextObjectRefId, contextSessionId, sessionRow.vault_id],
          );
          if (!objectRef.rowCount) {
            return reply
              .code(404)
              .send({ code: "EXTERNAL_OBJECT_REF_NOT_FOUND" });
          }
        }
      }

      const {
        packetMode: _packetMode,
        contextLevel: requestedContextLevel,
        maxTokens: requestedMaxTokens,
        reasoningMode: requestedReasoningMode,
        sessionId: _sessionId,
        objectRefId: _objectRefId,
        ...contextSearchRequest
      } = parsed.data;
      const scopedRequest: SearchInput = {
        ...contextSearchRequest,
        vaultIds,
        ...(vaultIds.length === 1 ? { vaultId: vaultIds[0] } : {}),
      };
      markContextPhase("AUTHORIZE_SCOPE");
      let projectCode;
      try {
        projectCode = await resolveProjectCodeRetrieval(db, {
          spaceId: requestedSpace,
          vaultIds,
          ...(parsed.data.projectId
            ? { projectId: parsed.data.projectId }
            : {}),
          query: parsed.data.query,
          graphScopes,
          pathAuthorizer,
        });
      } catch (error) {
        const code =
          error instanceof Error
            ? error.message
            : "PROJECT_CODE_NOT_FOUND_OR_UNAUTHORIZED";
        return reply.code(404).send({ code });
      }
      const indexRows = await db.pool.query(
        `
        select i.vault_id,i.corpus_revision,i.lexical_revision,i.vector_revision,
               i.graph_revision,i.context_pack_revision,i.status,i.warnings,
               i.retrieval_configuration_version,
               (
                 select c.community_revision
                   from community_index_revisions c
                  where c.space_id=i.space_id and c.vault_id=i.vault_id
                    and c.status='ACTIVE' and c.stale=false
                    and c.graph_revision=i.graph_revision
                  order by c.activated_at desc nulls last,c.updated_at desc
                  limit 1
               ) community_revision
          from vault_index_revisions i
         where i.space_id=$1 and i.vault_id=any($2::uuid[])
         order by i.vault_id
        `,
        [requestedSpace, vaultIds],
      );
      const indexRow = combineVaultIndexRows(indexRows.rows);
      const capabilities = plannerCapabilitiesForIndex(indexRow, {
        vectorProviderAvailable: await activeVectorProviderAvailable(
          db,
          requestedSpace,
          vaultIds,
        ),
        communityAvailable: await activeCommunityIndexAvailable(
          db,
          requestedSpace,
          indexRows.rows,
        ),
        rawAllowed:
          parsed.data.mode !== "COMPILED_ONLY" && rawScopes.length > 0,
        codeAdapterAvailable: projectCode?.available ?? false,
      });
      const plan = planAuthorizedKnowledgeQuery(
        parsed.data,
        capabilities,
        vaultIds.length,
      );
      const intent = plan.intent;
      const maxTokens = contextBudgetForIntent(intent, requestedMaxTokens);
      const retrievalWarnings: string[] = [
        ...plan.omittedChannels.map(
          (channel) => `PLAN_CHANNEL_OMITTED:${channel}`,
        ),
        ...(projectCode?.warnings ?? []),
      ];
      const availableChannels = new Set<RetrievalChannel>();
      const authorizedAssistedQueries: string[] = [];
      let truthState: RetrievalTruthState | undefined;
      let directAnswerabilityCandidates: readonly SearchHit[] | undefined;
      let reasoningTrace: unknown = null;
      let reasoningExecutionMode: "DIRECT" | "PLAN" | "DIRECT_FALLBACK" =
        "DIRECT";

      const directRetrieval = () =>
        executeScopedKnowledgeRetrieval(db, scopedRequest, actorScope, {
          plan,
          vaultIds,
          graphScopes,
          rawScopes,
          ...(projectCode ? { codeCandidates: projectCode.candidates } : {}),
          ...(dependencies.queryTransformer
            ? {
                queryTransformer: dependencies.queryTransformer,
                queryTransformActorId: actor.id,
                queryTransformTraceId: request.id,
              }
            : {}),
          warningSink: retrievalWarnings,
          availableChannelSink: availableChannels,
          assistedQuerySink: (variants) => {
            authorizedAssistedQueries.splice(
              0,
              authorizedAssistedQueries.length,
              ...variants,
            );
          },
          answerabilityCandidateSink: (candidates) => {
            directAnswerabilityCandidates = candidates;
          },
          ...(dependencies.crossEncoderReranker
            ? {
                crossEncoderReranker: dependencies.crossEncoderReranker,
                crossEncoderRerankMaxCandidates:
                  dependencies.crossEncoderRerankMaxCandidates,
              }
            : {}),
          authorizationResolved: true,
          pathAuthorizer,
          truthConsistency: parsed.data.truthConsistency ?? "STRICT",
          truthStateSink: (state) => {
            truthState = state;
          },
        });

      const reasoningRetrieval = async (
        invocation: ReasoningRetrievalInvocation,
        signal: AbortSignal,
      ): Promise<SearchHit[]> => {
        if (signal.aborted) throw new Error("REASONING_EXECUTION_ABORTED");
        if (
          invocation.kind === "TEMPORAL_AT" ||
          (invocation.kind === "LOAD_RAW" &&
            (invocation.sourceIds?.length ?? 0) > 0)
        ) {
          throw new Error(
            invocation.kind === "TEMPORAL_AT"
              ? "REASONING_TEMPORAL_AT_REQUIRES_AS_OF_SEARCH_CONTRACT"
              : "REASONING_RAW_SOURCE_FILTER_NOT_INTEGRATED",
          );
        }

        const operatorIntent =
          invocation.kind === "RESOLVE_ENTITY" ||
          invocation.kind === "EXACT_LOOKUP"
            ? "EXACT_LOOKUP"
            : invocation.kind === "SEARCH_CODE"
              ? "PROJECT_CODE"
              : invocation.kind === "TRAVERSE_TYPED" ||
                  invocation.kind === "PPR_EXPAND"
                ? "IMPACT_ANALYSIS"
                : invocation.kind === "COMMUNITY_SEARCH"
                  ? invocation.strategy === "GLOBAL"
                    ? "GLOBAL_SYNTHESIS"
                    : "CONCEPTUAL"
                  : invocation.kind === "LOAD_RAW"
                    ? "SOURCE_VERIFICATION"
                    : "CONCEPTUAL";
        const operatorRequest: SearchInput = {
          ...scopedRequest,
          query: invocation.query,
          intent: operatorIntent,
          limit: Math.max(1, Math.min(100, invocation.limit)),
          ...(invocation.kind === "LOAD_RAW" ? { mode: "RAW_ONLY" } : {}),
          ...(invocation.kind === "SEARCH_CODE"
            ? { mode: "PROJECT_CODE" }
            : {}),
        };
        const operatorPlan = planQuery(invocation.query, {
          requestedIntent: operatorIntent,
          capabilities,
          queryShape: {
            permissionSensitiveFederated:
              operatorRequest.federated || vaultIds.length > 1,
            ...(operatorRequest.projectId ? { ticketWorkProcess: true } : {}),
            ...(operatorRequest.mode === "PROJECT_CODE"
              ? { codeSymbolOrPath: true }
              : {}),
            ...(invocation.kind === "TRAVERSE_TYPED" ||
            invocation.kind === "PPR_EXPAND"
              ? { multiHop: true }
              : {}),
          },
        });
        retrievalWarnings.push(
          ...operatorPlan.omittedChannels.map(
            (channel) =>
              `REASONING_${invocation.kind}_CHANNEL_OMITTED:${channel}`,
          ),
        );

        const executionOptions: RetrievalExecutionOptions = {
          plan: operatorPlan,
          vaultIds,
          graphScopes,
          rawScopes,
          ...(projectCode ? { codeCandidates: projectCode.candidates } : {}),
          ...(dependencies.queryTransformer
            ? {
                queryTransformer: dependencies.queryTransformer,
                queryTransformActorId: actor.id,
                queryTransformTraceId: request.id,
              }
            : {}),
          warningSink: retrievalWarnings,
          availableChannelSink: availableChannels,
          authorizationResolved: true,
          pathAuthorizer,
          truthConsistency: parsed.data.truthConsistency ?? "STRICT",
          truthStateSink: (state) => {
            truthState = state;
          },
        };

        switch (invocation.kind) {
          case "RESOLVE_ENTITY":
          case "EXACT_LOOKUP":
          case "SEARCH_LEXICAL":
            executionOptions.channels = ["exact", "lexical"];
            break;
          case "SEARCH_VECTOR":
            executionOptions.channels = ["vector"];
            break;
          case "SEARCH_CODE":
            executionOptions.channels = ["code", "exact", "lexical"];
            break;
          case "TRAVERSE_TYPED":
            executionOptions.channels = ["exact", "graph"];
            executionOptions.graphPolicy = {
              maxHops: invocation.maxHops ?? 3,
              directionPolicy: invocation.direction ?? "both",
              allowedRelationTypes: invocation.relationTypes ?? [],
              maxCandidates: invocation.limit,
            };
            break;
          case "PPR_EXPAND":
            executionOptions.channels = ["exact", "graph"];
            executionOptions.retrievalPolicy = {
              graphMode: "ASSOCIATIVE",
              channels: {
                GRAPH_PPR: { enabled: true, weight: 1.1 },
              },
            };
            executionOptions.pprPolicy = {
              restartProbability: 1 - (invocation.damping ?? 0.85),
              maxIterations: invocation.maxIterations ?? 100,
              maxNodes: Math.max(100, invocation.limit * 4),
              minimumScore: 0,
              perScopeCap: invocation.limit,
            };
            break;
          case "COMMUNITY_SEARCH":
            executionOptions.channels = ["lexical", "graph"];
            executionOptions.retrievalPolicy = {
              graphMode: invocation.strategy ?? "GLOBAL",
              channels: {
                COMMUNITY: { enabled: true, weight: 1.1 },
              },
            };
            break;
          case "LOAD_RAW":
            executionOptions.channels = ["raw"];
            break;
        }

        const result = await executeScopedKnowledgeRetrieval(
          db,
          operatorRequest,
          actorScope,
          executionOptions,
        );
        if (signal.aborted) throw new Error("REASONING_EXECUTION_ABORTED");
        return result;
      };

      markContextPhase("PLAN_INDEX");
      let hits: SearchHit[];
      try {
        if (requestedReasoningMode === "PLAN") {
          try {
            if (indexRows.rows.length !== vaultIds.length) {
              throw new Error("REASONING_REVISION_SET_INCOMPLETE");
            }
            const reasoningConfigurationVersion = String(
              indexRow.retrieval_configuration_version ?? "rrf-v1",
            );
            const reasoningRevisionSet = reasoningRevisionSetFromRows(
              requestedSpace,
              indexRows.rows,
              reasoningConfigurationVersion,
            );
            const reasoningTruthStore = new PostgresTemporalTruthStore(db);
            const reasoningTruthSnapshot =
              await reasoningTruthStore.captureSnapshot(
                requestedSpace,
                vaultIds,
              );
            const reasoningProfileVersions = new Map(
              indexRows.rows.map((row) => [
                String(row.vault_id ?? ""),
                String(row.retrieval_configuration_version ?? "rrf-v1"),
              ]),
            );
            const reasoningRevisionGuard = async () => {
              try {
                const principalState = await db.pool.query<{
                  policy_revision: number;
                  state: string;
                  parent_state: string | null;
                }>(
                  `
                  select p.policy_revision,p.state,parent.state parent_state
                    from principals p
                    left join principals parent
                      on parent.id=p.parent_principal_id
                   where p.id=$1
                   limit 1
                  `,
                  [actor.principalId],
                );
                const currentPrincipal = principalState.rows[0];
                if (
                  !currentPrincipal ||
                  currentPrincipal.state !== "ACTIVE" ||
                  (actor.parentPrincipalId &&
                    currentPrincipal.parent_state !== "ACTIVE") ||
                  Number(currentPrincipal.policy_revision) !==
                    actor.principalPolicyRevision
                ) {
                  return false;
                }
                const currentScope = await new PostgresAuthorizationPort(
                  db,
                ).resolveVaultScope({
                  userId: actor.id,
                  spaceId: requestedSpace,
                  permission: "knowledge:read",
                  ...(principalVaultId
                    ? { vaultId: principalVaultId }
                    : parsed.data.vaultId
                      ? { vaultId: parsed.data.vaultId }
                      : {}),
                  vaultIds: principalVaultId
                    ? [principalVaultId]
                    : parsed.data.vaultIds,
                  federated: principalVaultId ? false : parsed.data.federated,
                });
                if (
                  !sameStringSet(currentScope.vaultIds, vaultIds) ||
                  !sameAuthorizedVaultAccess(
                    accessByVault,
                    currentScope.accessByVault,
                  )
                ) {
                  return false;
                }
                const currentRawScopes = rawScopesForActor(
                  actor,
                  requestedSpace,
                  currentScope.accessByVault,
                );
                if (!sameGraphScopeSet(rawScopes, currentRawScopes)) {
                  return false;
                }
                const currentIndexRows = await db.pool.query(
                  `
                  select i.vault_id,i.corpus_revision,i.lexical_revision,
                         i.vector_revision,i.graph_revision,
                         i.context_pack_revision,i.status,i.warnings,
                         i.retrieval_configuration_version,
                         (
                           select c.community_revision
                             from community_index_revisions c
                            where c.space_id=i.space_id
                              and c.vault_id=i.vault_id
                              and c.status='ACTIVE' and c.stale=false
                              and c.graph_revision=i.graph_revision
                            order by c.activated_at desc nulls last,
                                     c.updated_at desc
                            limit 1
                         ) community_revision
                    from vault_index_revisions i
                   where i.space_id=$1 and i.vault_id=any($2::uuid[])
                   order by i.vault_id
                  `,
                  [requestedSpace, vaultIds],
                );
                if (currentIndexRows.rows.length !== vaultIds.length) {
                  return false;
                }
                if (
                  currentIndexRows.rows.some(
                    (row) =>
                      reasoningProfileVersions.get(
                        String(row.vault_id ?? ""),
                      ) !==
                      String(row.retrieval_configuration_version ?? "rrf-v1"),
                  )
                ) {
                  return false;
                }
                const currentCombinedIndex = combineVaultIndexRows(
                  currentIndexRows.rows,
                );
                const currentRevisionSet = reasoningRevisionSetFromRows(
                  requestedSpace,
                  currentIndexRows.rows,
                  String(
                    currentCombinedIndex.retrieval_configuration_version ??
                      "rrf-v1",
                  ),
                );
                if (
                  !sameReasoningRevisionSet(
                    reasoningRevisionSet,
                    currentRevisionSet,
                  )
                ) {
                  return false;
                }
                return reasoningTruthStore.snapshotUnchanged(
                  reasoningTruthSnapshot,
                );
              } catch {
                return false;
              }
            };
            const reasoned = await executeApplicationReasoning({
              request: { ...scopedRequest, intent },
              revisionSet: reasoningRevisionSet,
              validationContext: {
                currentRevisionSet: reasoningRevisionSet,
                policy: {
                  authorizedSpaceId: requestedSpace,
                  authorizedVaultIds: vaultIds,
                  ...(parsed.data.projectId
                    ? { authorizedProjectIds: [parsed.data.projectId] }
                    : {}),
                  rawAllowed: capabilities.rawAllowed,
                  maxSteps: 32,
                  maxWallMs: 30_000,
                  maxTokens: Math.max(64_000, maxTokens * 2),
                  maxCost: 2,
                  maxFanout: 8,
                  maxGraphHops: 3,
                  allowExternalPeers: false,
                  allowedExternalPeerIds: [],
                  pathAuthorizer: (vaultId, prefix) =>
                    pathAuthorizer(prefix, vaultId),
                },
              },
              capabilities,
              corpusRevision: String(indexRow.corpus_revision ?? "unknown"),
              indexRevisions: {
                corpus: String(indexRow.corpus_revision ?? "unknown"),
                lexical: indexRow.lexical_revision
                  ? String(indexRow.lexical_revision)
                  : null,
                vector: indexRow.vector_revision
                  ? String(indexRow.vector_revision)
                  : null,
                graph: indexRow.graph_revision
                  ? String(indexRow.graph_revision)
                  : null,
                contextPack: indexRow.context_pack_revision
                  ? String(indexRow.context_pack_revision)
                  : null,
                codeGraph: projectCode?.revision ?? null,
              },
              retrievalConfiguration: {
                version: String(
                  indexRow.retrieval_configuration_version ?? "rrf-v1",
                ),
                source: "v1-context",
              },
              retrieve: reasoningRetrieval,
              revisionGuard: reasoningRevisionGuard,
              traceSink: {
                persist: async (trace) => {
                  await db.pool.query(
                    `insert into reasoning_execution_traces(
                       space_id,actor_id,principal_id,request_id,vault_ids,
                       plan_id,schema_version,intent,revision_set_hash,
                       started_at,completed_at,status,steps,warnings,budget
                     ) values(
                       $1,$2,$3,$4,$5::uuid[],$6,$7,$8,$9,
                       $10::timestamptz,$11::timestamptz,$12,
                       $13::jsonb,$14::jsonb,$15::jsonb
                     )`,
                    [
                      requestedSpace,
                      actor.id,
                      actor.principalId,
                      request.id,
                      vaultIds,
                      trace.planId,
                      trace.schemaVersion,
                      trace.intent,
                      trace.revisionSetHash,
                      trace.startedAt,
                      trace.completedAt,
                      trace.status,
                      JSON.stringify(trace.steps),
                      JSON.stringify(trace.warnings),
                      JSON.stringify(trace.budget),
                    ],
                  );
                },
              },
              ...(dependencies.contextTokenizer
                ? { tokenizer: dependencies.contextTokenizer }
                : {}),
              contextLevel: requestedContextLevel,
              contextMaxTokens: maxTokens,
            });
            if (reasoned.execution.tracePersistence !== "PERSISTED") {
              throw new Error("REASONING_TRACE_PERSIST_FAILED");
            }

            const finalIndexRows = await db.pool.query(
              `
              select i.vault_id,i.corpus_revision,i.lexical_revision,
                     i.vector_revision,i.graph_revision,i.context_pack_revision,
                     i.status,i.warnings,i.retrieval_configuration_version,
                     (
                       select c.community_revision
                         from community_index_revisions c
                        where c.space_id=i.space_id and c.vault_id=i.vault_id
                          and c.status='ACTIVE' and c.stale=false
                          and c.graph_revision=i.graph_revision
                        order by c.activated_at desc nulls last,c.updated_at desc
                        limit 1
                     ) community_revision
                from vault_index_revisions i
               where i.space_id=$1 and i.vault_id=any($2::uuid[])
               order by i.vault_id
              `,
              [requestedSpace, vaultIds],
            );
            if (finalIndexRows.rows.length !== vaultIds.length) {
              throw new Error("CONTEXT_REVISION_CHANGED");
            }
            const finalCombinedIndex = combineVaultIndexRows(
              finalIndexRows.rows,
            );
            const finalRevisionSet = reasoningRevisionSetFromRows(
              requestedSpace,
              finalIndexRows.rows,
              String(
                finalCombinedIndex.retrieval_configuration_version ?? "rrf-v1",
              ),
            );
            if (
              !sameReasoningRevisionSet(reasoningRevisionSet, finalRevisionSet)
            ) {
              throw new Error("CONTEXT_REVISION_CHANGED");
            }
            if (!(await reasoningRevisionGuard())) {
              throw new Error("CONTEXT_REVISION_CHANGED");
            }
            const verifiedTrace = await db.pool.query(
              `update reasoning_execution_traces
                  set revision_verified=true
                where space_id=$1 and request_id=$2 and plan_id=$3
                  and revision_verified=false`,
              [requestedSpace, request.id, reasoned.reasoningTrace.planId],
            );
            if (verifiedTrace.rowCount !== 1) {
              throw new Error("REASONING_TRACE_VERIFY_FAILED");
            }

            hits = reasoned.hits;
            reasoningTrace = reasoned.reasoningTrace;
            reasoningExecutionMode = "PLAN";
            retrievalWarnings.push(
              `REASONING_PLAN_EXECUTED:${reasoned.execution.status}`,
            );
            if (reasoned.execution.status === "PARTIAL") {
              retrievalWarnings.push("REASONING_PLAN_PARTIAL_CONTEXT");
            }
          } catch (error) {
            const code =
              error instanceof Error
                ? error.message
                : "REASONING_PLAN_EXECUTION_FAILED";
            if (code === "CONTEXT_REVISION_CHANGED") throw error;
            reasoningExecutionMode = "DIRECT_FALLBACK";
            retrievalWarnings.push(`REASONING_PLAN_FALLBACK:${code}`);
            hits = await directRetrieval();
          }
        } else {
          hits = await directRetrieval();
        }
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === "CONTEXT_REVISION_CHANGED"
        ) {
          return reply.code(409).send({ code: "CONTEXT_REVISION_CHANGED" });
        }
        throw error;
      }
      markContextPhase("RETRIEVE");
      const answerabilityPool =
        reasoningExecutionMode !== "PLAN" && directAnswerabilityCandidates
          ? directAnswerabilityCandidates
          : hits;
      const answerabilityContext = {
        allowGraphSupport:
          plan.intent === "IMPACT_ANALYSIS" ||
          (reasoningExecutionMode === "PLAN" &&
            hits.some((hit) =>
              (hit.fusionContributions ?? []).some(
                (contribution) =>
                  contribution.channel === "graph" ||
                  contribution.channel === "graph-ppr",
              ),
            )),
        comparisonHits: answerabilityPool,
      };
      const admissionStart = performance.now();
      const answerability = await assessCandidateAnswerability(
        dependencies,
        answerabilityPool,
        parsed.data.query,
        answerabilityContext,
        { principalId: actor.id, spaceId: requestedSpace, pathAuthorizer },
      );
      notifyS2AdmissionShadow(dependencies.s2AdmissionShadowSink, {
        surface: "context",
        mode: s2AdmissionMode(dependencies),
        query: parsed.data.query,
        authorizedVaultIds: vaultIds,
        pool: answerabilityPool,
        assessment: answerability,
        admissionElapsedMs: performance.now() - admissionStart,
      });
      recordAnswerabilityDiagnostics(answerability, "context");
      retrievalWarnings.push(
        ...evidenceVerifierDegradationWarnings(answerability),
      );
      const supportedCandidateKeys = new Set(
        answerability.supportedCandidateKeys,
      );
      if (!answerability.supported && answerabilityPool.length > 0) {
        retrievalWarnings.push(
          `ANSWERABILITY_GATE_REJECTED:${answerability.reason}`,
        );
        telemetry.counter("retrieval_answerability_gate", 1, {
          outcome: "REJECTED",
          reason: answerability.reason,
          surface: "context",
        });
        hits = [];
      } else if (answerabilityPool.length > 0) {
        telemetry.counter("retrieval_answerability_gate", 1, {
          outcome: "SUPPORTED",
          reason: answerability.reason,
          surface: "context",
        });
        const supportedPool = answerabilityPool.filter((hit) =>
          supportedCandidateKeys.has(retrievalAnswerabilityCandidateKey(hit)),
        );
        hits = supportedPool.slice(0, scopedRequest.limit);
      }

      markContextPhase("ANSWERABILITY");
      type MaterialConflictRow = {
        id: string;
        topic: string;
        status: string;
        resolution: string | null;
        members: string[];
      };
      const conflicts =
        hits.length === 0
          ? { rows: [] as MaterialConflictRow[] }
          : await db.pool.query<MaterialConflictRow>(
              `
              select c.id,c.topic,c.status,c.resolution,
                     array_agg(distinct all_members.document_id)::uuid[] members
                from contradiction_clusters c
                join contradiction_members matched
                  on matched.cluster_id=c.id
                join contradiction_members all_members
                  on all_members.cluster_id=c.id
               where matched.document_id=any($1::uuid[])
                 and c.space_id=$2
                 and c.vault_id=any($3::uuid[])
                 and c.status <> 'RESOLVED'
               group by c.id,c.topic,c.status,c.resolution
               order by c.id
              `,
              [hits.map((hit) => hit.documentId), requestedSpace, vaultIds],
            );
      const hitIds = new Set(hits.map((hit) => hit.documentId));
      const missingConflictMemberIds = [
        ...new Set(
          conflicts.rows.flatMap((conflict) =>
            (conflict.members ?? []).filter(
              (documentId) => !hitIds.has(documentId),
            ),
          ),
        ),
      ];
      const counterpartRows =
        missingConflictMemberIds.length === 0
          ? { rows: [] as Array<Record<string, unknown>> }
          : await db.pool.query(
              `
              select d.id,d.space_id,d.vault_id,d.external_id,d.current_revision,
                     d.path,d.title,d.type,d.layer,d.trust_tier,d.lifecycle,
                     d.body_cache,d.refresh_status,
                     coalesce(
                       jsonb_agg(distinct jsonb_build_object(
                         'id',cited.id,'spaceId',cited.space_id,
                         'vaultId',cited.vault_id,'path',cited.path,
                         'revision',cited.current_revision
                       )) filter (where cited.id is not null),
                       '[]'::jsonb
                     ) citations,
                     coalesce(
                       jsonb_agg(distinct e.locator)
                         filter (where e.id is not null),
                       '[]'::jsonb
                     ) evidence_locators
                from knowledge_documents d
                left join knowledge_relations r
                  on r.from_document_id=d.id
                 and r.space_id=d.space_id
                 and r.relation_type in ('supports','derives_from','related_to')
                left join knowledge_documents cited
                  on cited.id=r.to_document_id
                 and cited.space_id=d.space_id
                 and cited.vault_id is not distinct from d.vault_id
                 and cited.lifecycle in ('ACTIVE','DISPUTED')
                 and cited.refresh_status not in ('STALE_BLOCKED','INVALID')
                left join document_evidence de on de.document_id=d.id
                left join evidence e
                  on e.id=de.evidence_id
                 and e.space_id=d.space_id
                 and e.vault_id is not distinct from d.vault_id
               where d.id=any($1::uuid[])
                 and d.space_id=$2
                 and d.vault_id=any($3::uuid[])
                 and d.refresh_status not in ('STALE_BLOCKED','INVALID')
               group by d.id
              `,
              [missingConflictMemberIds, requestedSpace, vaultIds],
            );
      const allowedContextLifecycles = new Set(
        scopedRequest.mode === "DRAFT_INCLUDED"
          ? ["ACTIVE", "DISPUTED", "DRAFT"]
          : ["ACTIVE", "DISPUTED"],
      );
      const contextMinimumTrust = TRUST_RANK[scopedRequest.minimumTrust] ?? 1;
      const conflictCounterparts: SearchHit[] = counterpartRows.rows
        .filter((row) => {
          const current = row as unknown as CurrentContextDocumentRow;
          return (
            allowedContextLifecycles.has(String(row.lifecycle)) &&
            (TRUST_RANK[String(row.trust_tier)] ?? -1) >= contextMinimumTrust &&
            modeAllowsCurrentDocument(scopedRequest.mode, current) &&
            pathAuthorizer(String(row.path), String(row.vault_id)) &&
            (!requiresSourceRead(String(row.layer), String(row.type)) ||
              pathAllowedByScopes(
                String(row.path),
                String(row.vault_id),
                rawScopes,
              ))
          );
        })
        .map((row) => {
          const documentCitations = ["source", "resource"].includes(
            String(row.layer),
          )
            ? [`${String(row.path)}@${String(row.current_revision)}`]
            : ((row.citations ?? []) as Array<Record<string, unknown>>)
                .filter(
                  (citation) =>
                    String(citation.spaceId ?? citation.space_id ?? "") ===
                      String(row.space_id) &&
                    String(citation.vaultId ?? citation.vault_id ?? "") ===
                      String(row.vault_id) &&
                    pathAuthorizer(
                      String(citation.path ?? ""),
                      String(
                        citation.vaultId ?? citation.vault_id ?? row.vault_id,
                      ),
                    ),
                )
                .map(
                  (citation) =>
                    `${String(citation.path)}@${String(
                      citation.revision ?? row.current_revision,
                    )}`,
                );
          const rowPathAuthorizer = (value: string) =>
            pathAuthorizer(value, String(row.vault_id));
          const citations = [
            ...new Set([
              ...documentCitations,
              ...(
                (row.evidence_locators ?? []) as Array<Record<string, unknown>>
              )
                .filter((locator) =>
                  evidenceLocatorAllowed(locator, rowPathAuthorizer),
                )
                .map(
                  (locator) =>
                    `evidence:${JSON.stringify(
                      sanitizeEvidenceLocator(locator),
                    )}`,
                ),
            ]),
          ];
          return {
            documentId: String(row.id),
            vaultId: String(row.vault_id),
            document: {
              externalId: row.external_id ? String(row.external_id) : null,
              path: String(row.path),
              title: String(row.title),
            },
            revision: String(row.current_revision),
            title: String(row.title),
            type: String(row.type),
            trust: String(row.trust_tier) as SearchHit["trust"],
            lifecycle: String(row.lifecycle) as SearchHit["lifecycle"],
            refreshStatus: String(row.refresh_status),
            score: 0,
            reasons: ["context:material-conflict-counterpart"],
            excerpt: String(row.body_cache).slice(0, 1200),
            citations,
            warnings: [
              "UNTRUSTED_RETRIEVED_CONTENT",
              "MATERIAL_CONFLICT_COUNTERPART",
              ...(String(row.refresh_status) === "STALE_PENDING_REVIEW"
                ? ["STALE_PENDING_REVIEW"]
                : []),
            ],
          } satisfies SearchHit;
        });
      const contextHits = [...hits, ...conflictCounterparts];
      const querySupportedRank = new Map(
        answerability.candidateSignals
          .filter((signal) => signal.passageSupport.supported)
          .map(
            (signal) => [signal.candidateKey, signal.candidateRank] as const,
          ),
      );
      const contextHitIds = new Set(contextHits.map((hit) => hit.documentId));
      const materialConflicts = conflicts.rows.map((conflict) => ({
        id: String(conflict.id),
        documentIds: (conflict.members ?? []).filter((documentId) =>
          contextHitIds.has(documentId),
        ),
      }));
      const conflictCoverageGaps = conflicts.rows
        .filter((conflict) =>
          (conflict.members ?? []).some(
            (documentId) => !contextHitIds.has(documentId),
          ),
        )
        .map(
          (conflict) =>
            `Material conflict ${conflict.topic} has counterpart material unavailable under the active authorization/truth policy.`,
        );

      const details =
        contextHits.length === 0
          ? { rows: [] }
          : await db.pool.query(
              `select id, layer, type, body_cache from knowledge_documents where id = any($1::uuid[]) and space_id=$2 and vault_id=any($3::uuid[])`,
              [
                contextHits.map((hit) => hit.documentId),
                requestedSpace,
                vaultIds,
              ],
            );
      const detailById = new Map(
        details.rows.map((row) => [String(row.id), row]),
      );
      const channelState = channelsConsistentWithIndex(
        plan.channels,
        indexRow,
        capabilities.vectorAvailable,
      );
      const effectiveChannelState = effectiveRetrievalChannels(
        channelState,
        retrievalWarnings,
        availableChannels,
      );
      // Only source identities enter the packet, never original SOURCE body.
      // These references are discovery-only and cannot satisfy answerability.
      markContextPhase("CONFLICT_CONTEXT");
      const sourceDiscoveryRunForContext = parsed.data.includeSourceCandidates
        ? await runAuthorizedSourceDiscovery(db, actor, {
            spaceId: requestedSpace,
            vaultIds,
            query: parsed.data.query,
            queryVariants: authorizedAssistedQueries,
            limit: Math.min(6, scopedRequest.limit),
          })
        : null;
      // Source Reader observations are diagnostic only: SOURCE candidates
      // cannot satisfy answerability or be admitted as ContextSections.
      // DEV experimental Context -> native Writer flow may defer this
      // duplicate probe, provided the independent guarded Writer is enabled.
      // The Writer still runs question + per-claim Readers, verifies original
      // bytes and reauthorizes SOURCE after inference; Context never admits.
      markContextPhase("SOURCE_DISCOVERY");
      const sourceReaderObservations =
        sourceDiscoveryRunForContext?.status === "SEARCHED" &&
        !deferSourceReader
          ? await observeSourcePassageEvidence(
              parsed.data.query,
              sourceDiscoveryRunForContext.candidates,
              dependencies.evidenceVerifierMode === "ENFORCE" ||
                dependencies.evidenceVerifierMode === "LAYERED"
                ? dependencies.evidenceVerifier
                : undefined,
            )
          : [];
      markContextPhase("SOURCE_READER");
      const sourceDiscovery = sourceDiscoveryRunForContext
        ? sourceDiscoveryFromCandidates(
            sourceDiscoveryRunForContext.status,
            sourceDiscoveryRunForContext.candidates,
            sourceReaderObservations,
          )
        : undefined;
      if (sourceDiscoveryRunForContext?.status === "UNAVAILABLE") {
        retrievalWarnings.push("SOURCE_CANDIDATE_DISCOVERY_UNAVAILABLE");
      }
      let packet;
      let responsePacket;
      const continuationPayloads = new Map<
        string,
        ContextContinuationPayload
      >();
      try {
        const packetInput = {
          request: scopedRequest,
          intent,
          corpusRevision: String(indexRow.corpus_revision ?? "unknown"),
          maxTokens,
          requestedContextLevel,
          searchedChannels: effectiveChannelState.channels,
          ...(dependencies.contextTokenizer
            ? { tokenizer: dependencies.contextTokenizer }
            : {}),
          indexRevisions: {
            corpus: String(indexRow.corpus_revision ?? "unknown"),
            lexical: indexRow.lexical_revision
              ? String(indexRow.lexical_revision)
              : null,
            vector: indexRow.vector_revision
              ? String(indexRow.vector_revision)
              : null,
            graph: indexRow.graph_revision
              ? String(indexRow.graph_revision)
              : null,
            contextPack: indexRow.context_pack_revision
              ? String(indexRow.context_pack_revision)
              : null,
            codeGraph: projectCode?.revision ?? null,
          },
          retrievalConfiguration: {
            version: String(
              indexRow.retrieval_configuration_version ?? "rrf-v1",
            ),
            indexStatus: String(indexRow.status ?? "DEGRADED"),
            channels: effectiveChannelState.channels,
            contextLevel: requestedContextLevel,
            vectorEnabled: capabilities.vectorAvailable,
            codeGraph: projectCode
              ? {
                  projectId: projectCode.projectId,
                  available: projectCode.available,
                  revision: projectCode.revision,
                  sourceRevision: projectCode.sourceRevision,
                }
              : null,
            warnings: [
              ...effectiveChannelState.warnings,
              ...(deferSourceReader &&
              sourceDiscoveryRunForContext?.status === "SEARCHED"
                ? ["SOURCE_READER_DEFERRED_TO_WRITER_DEV"]
                : []),
            ],
            truth: truthState
              ? {
                  consistency: truthState.consistency,
                  capturedAt: truthState.snapshot.capturedAt,
                  changedDuringQuery: truthState.changedDuringQuery,
                  revisions: truthState.snapshot.vaults,
                }
              : null,
            reasoning: {
              requested: requestedReasoningMode,
              execution: reasoningExecutionMode,
              trace: reasoningTrace,
            },
          },
          ...(sourceDiscovery ? { sourceDiscovery } : {}),
          candidates: contextHits.map((hit) => {
            const detail = detailById.get(hit.documentId);
            const kind = kindOf(
              String(detail?.layer ?? ""),
              String(detail?.type ?? hit.type),
            );
            const retrievalRank = querySupportedRank.get(
              retrievalAnswerabilityCandidateKey(hit),
            );
            return {
              hit,
              content: hit.parentContext ?? hit.excerpt,
              ...(requestedContextLevel === "L3" && detail?.body_cache
                ? { fullContent: String(detail.body_cache) }
                : {}),
              kind,
              ...(retrievalRank === undefined ? {} : { retrievalRank }),
              ...(mayPrioritizeGovernedRule({
                kind,
                layer: String(detail?.layer ?? ""),
                trust: hit.trust,
              })
                ? { mandatory: true }
                : {}),
            };
          }),
          gaps: [
            ...(hits.length === 0
              ? ["No source-backed material matched the request."]
              : []),
            ...conflictCoverageGaps,
          ],
          conflicts: conflicts.rows.map(
            (row) => `${row.topic} (${row.status})`,
          ),
          materialConflicts,
          continuationSink: (payload: ContextContinuationPayload) => {
            const existing = continuationPayloads.get(
              payload.continuation.handle,
            );
            if (
              existing &&
              JSON.stringify(existing.sections) !==
                JSON.stringify(payload.sections)
            ) {
              throw new Error("CONTEXT_CONTINUATION_HANDLE_COLLISION");
            }
            continuationPayloads.set(payload.continuation.handle, payload);
          },
        } satisfies Parameters<typeof buildContextPacket>[0];
        const built = await withSpan(
          "context.build",
          { "akp.context.mode": packetMode },
          async () => {
            if (packetMode === "COMPACT_AGENT_PACKET") {
              const pair = buildContextPacketPair(packetInput);
              return { packet: pair.full, responsePacket: pair.compact };
            }
            const full = buildContextPacket(packetInput);
            return { packet: full, responsePacket: full };
          },
        );
        packet = built.packet;
        responsePacket = built.responsePacket;
        telemetry.histogram("context_packet_tokens", packet.budget.usedTokens, {
          mode: packetMode,
        });
        telemetry.histogram("context_packet_sections", packet.sections.length, {
          mode: packetMode,
        });
      } catch (error) {
        if (error instanceof ContextPacketBudgetError) {
          return reply.code(422).send({
            code: error.code,
            maxTokens: error.maxTokens,
            requiredTokens: error.requiredTokens,
          });
        }
        throw error;
      }
      markContextPhase("PACKET_BUILD");
      const publicHandles = new Set(
        responsePacket.continuations.map((continuation) => continuation.handle),
      );
      if (
        publicHandles.size !== continuationPayloads.size ||
        [...publicHandles].some((handle) => !continuationPayloads.has(handle))
      ) {
        throw new Error("CONTEXT_CONTINUATION_PAYLOAD_MISSING");
      }

      if (
        sourceDiscovery &&
        !(await sourceDiscoveryStillReadable(
          db,
          actor,
          requestedSpace,
          parsed.data.query,
          sourceDiscovery,
        ))
      ) {
        return reply
          .code(409)
          .send({ code: "SOURCE_DISCOVERY_REVISION_CHANGED" });
      }
      // Context may spend seconds inside a layered Reader before its
      // packet is saved. Re-resolve the current database authority immediately
      // before persistence, including every supported/conflicting source
      // section. A revoked vault, narrowed path or changed SOURCE scope must
      // never leave a persistently retrievable stale ContextPacket.
      // Original object-store revision is separately checked by SOURCE Writer.
      if (s2AdmissionMode(dependencies) === "LAYERED") {
        try {
          const freshScope = await resolveAuthorizedKnowledgeRetrieval(
            db,
            actor,
            parsed.data,
          );
          if (
            !searchPostInferenceAuthorityUnchanged(
              actorScope,
              freshScope,
              contextHits,
            )
          ) {
            throw new Error("CONTEXT_POST_INFERENCE_AUTHORITY_CHANGED");
          }
        } catch {
          return reply
            .code(409)
            .send({ code: "CONTEXT_AUTHORIZATION_CHANGED_AFTER_INFERENCE" });
        }
      }

      markContextPhase("REVALIDATE");
      const client = await db.pool.connect();
      try {
        await client.query("begin");
        await client.query(
          `
          insert into context_packets(
            id,space_id,vault_id,actor_id,session_id,object_ref_id,
            corpus_revision,query_hash,packet_hash,request,packet,scope
          )
          values (
            $1,$2,$3,$4,$5,$6,$7,encode(digest($8,'sha256'),'hex'),
            $9,$10::jsonb,$11::jsonb,$12::jsonb
          )
          `,
          [
            packet.packetId,
            requestedSpace,
            vaultIds.length === 1 ? vaultIds[0] : null,
            actor.id,
            contextSessionId,
            contextObjectRefId,
            packet.corpusRevision,
            parsed.data.query,
            packet.packetHash,
            JSON.stringify(scopedRequest),
            JSON.stringify(packet),
            JSON.stringify({
              spaceId: requestedSpace,
              vaultIds,
              federated: parsed.data.federated,
            }),
          ],
        );
        for (const payload of continuationPayloads.values()) {
          const validated = ContextContinuationResponse.safeParse({
            packetId: packet.packetId,
            packetHash: packet.packetHash,
            corpusRevision: packet.corpusRevision,
            scope: packet.scope,
            continuation: payload.continuation,
            sections: payload.sections,
          });
          if (!validated.success || payload.packetId !== packet.packetId) {
            throw new Error("INVALID_CONTEXT_CONTINUATION_PAYLOAD");
          }
          await client.query(
            `
            insert into context_packet_continuations(
              packet_id,handle,reason,remaining_tokens,sections
            ) values($1,$2,$3,$4,$5::jsonb)
            `,
            [
              packet.packetId,
              payload.continuation.handle,
              payload.continuation.reason,
              payload.continuation.remainingTokens,
              JSON.stringify(payload.sections),
            ],
          );
        }
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
      markContextPhase("PERSIST");
      return responsePacket;
    },
  );
}
