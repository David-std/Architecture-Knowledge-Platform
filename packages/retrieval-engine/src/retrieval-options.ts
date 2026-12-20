import type { ReaderRankingMode, SearchHit } from "@akp/contracts";
import type {
  BoundedCrossEncoderPort,
  EvidenceRetrievalStageSnapshot,
  PersonalizedPageRankPolicy,
  QueryEmbeddingService,
  QueryPlan,
  QueryPlannerCapabilities,
  QueryTransformerPort,
  RetrievalAnswerabilityAssessment,
  RetrievalPolicyInput,
} from "@akp/retrieval";
import type { TruthSnapshot } from "@akp/postgres";
import type { RetrievalChannel } from "./index-readiness.js";
import type { GraphTraversalPolicy } from "./scope-policy.js";

/** One exact, authorized Code Graph candidate resolved by the caller. */
export interface CodeChannelCandidate {
  id: string;
  documentRevision: string;
  reason: string;
  /**
   * Authorized deterministic Code Graph facts used as an answerability
   * support surface. This is derived evidence, not retrieval-rank authority.
   */
  supportText?: string;
  citations: string[];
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
  /**
   * Search facet: keep only candidates whose document has evidence from a
   * source whose reviewer-decided kinds (current revision) include one of
   * these. Machine proposals never count. Applied to the already authorized
   * channel candidates before fusion, so it can only narrow the scope.
   */
  decidedSourceKinds?: readonly string[];
  /** Channels that reached their provider/index successfully for this request. */
  availableChannelSink?: Set<RetrievalChannel>;
  /**
   * Authorized, truth-filtered and reranked candidates before input.limit is
   * applied. The answerability layer verifies concrete passages from this pool
   * before presentation; the pool itself is never evidence by rank alone.
   */
  answerabilityCandidateSink?: (hits: readonly SearchHit[]) => void;
  /**
   * Reader-informed ranking for library and benchmark callers: `assess` runs
   * the configured admission authority once over the reranked pool, and its
   * verdicts reorder the pool (`rankByReaderVerdicts`) before the limit. A
   * failed assessment keeps the fused order with a warning. HTTP routes
   * assess their final pool themselves and apply the same ranking.
   */
  readerRanking?: {
    mode: ReaderRankingMode;
    assess: (
      hits: readonly SearchHit[],
    ) => Promise<RetrievalAnswerabilityAssessment>;
    assessmentSink?: (assessment: RetrievalAnswerabilityAssessment) => void;
  };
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
  /**
   * At most this many units of one document enter each unit-level channel
   * (vector and BM25) candidate list, so one very long document cannot fill
   * the list. Off by default; `AKP_RETRIEVAL_MAX_UNITS_PER_DOCUMENT` (1-16)
   * sets a deployment value.
   */
  maxUnitsPerDocument?: number;
  vaultIds?: string[];
  /**
   * Loads exact, authorized Code Graph candidates resolved by the HTTP
   * boundary. Called only when the plan selects the `code` channel.
   */
  loadCodeCandidates?: () => Promise<CodeChannelCandidate[]>;
  /** Applied after policy/trust filtering so a scoped caller never receives a
   * path it is not allowed to read. */
  pathAuthorizer?: (path: string, vaultId?: string) => boolean;
  truthConsistency?: TruthConsistencyMode;
  truthStateSink?: (state: RetrievalTruthState) => void;
}
