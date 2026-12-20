import {
  OpenTelemetryBridge,
  recordProviderActivation,
  withSpan,
  type ProviderCapability,
} from "@akp/observability";
import type {
  GraphPathNode,
  GraphPathProvenance,
  GraphRelationType,
  SearchHit,
  SearchRequest as SearchInput,
} from "@akp/contracts";
import {
  type QueryPlannerCapabilities,
  type QueryPlan,
  QueryEmbeddingService,
  type PersonalizedPageRankPolicy,
  type EvidenceRetrievalStageSnapshot,
  type BoundedCrossEncoderPort,
  type QueryTransformationKind,
  type RetrievalPolicyInput,
  type QueryTransformerPort,
  type QueryTransformationVariant,
  validateQueryTransformationResult,
  toPgVector,
  runtimeChannelEnabled,
  retrievalCandidatesToRankedChannels,
  type RetrievalCandidate,
  resolveSearchHitReranker,
  resolveRetrievalPolicy,
  resolvePersonalizedPageRankPolicy,
  rerankSearchHitsSafely,
  rerankBoundedHitsWithCrossEncoder,
  BOUNDED_CROSS_ENCODER_RERANKER,
  rehydrateStructuralContext,
  reciprocalRankFusion,
  propagateGraphRelevance,
  applyDocumentLengthPrior,
  retrievalFusionIdentity,
  projectUnitAwareFusionCandidates,
  planQuery,
  personalizedPageRank,
  isAssertionRecallSelectionReason,
  evidenceCandidateDiagnostic,
  DETERMINISTIC_LEXICAL_RERANKER,
  boundedUnitLexicalRecallQuery,
  boundedAssertionRecallQuery,
  BOUNDED_UNIT_RECALL_SELECTION_MARKER,
  assertionRecallSelectionReason,
  type ActiveEmbeddingGenerationDescriptor,
  sourceLocationFromUnitLocator,
} from "@akp/retrieval";
import {
  documentsWithDecidedSourceKinds,
  PostgresTemporalTruthStore,
  pathMatchesVaultPrefix,
  Postgres,
  readRetrievedDocuments,
  readRetrievedUnits,
  readVaultIndexRevisions,
  readActiveEmbeddingGenerations,
  readGraphPathDocuments,
  readDocumentUnitCounts,
  recordRetrievalQueryTrace,
  searchBm25KnowledgeUnits,
  searchCommunityCandidates,
  searchContextPackDocuments,
  searchExactKnowledgeDocuments,
  searchLexicalKnowledgeDocuments,
  searchProjectCodeDocuments,
  searchRawSourceDocuments,
  searchVectorKnowledgeUnits,
  traverseKnowledgeGraph,
  type CommunityCandidateRow,
  type DocumentChannelRow,
  type KnowledgeRetrievalScope,
  type LexicalCandidateRow,
  type VectorCandidateRow,
  type TruthSnapshot,
} from "@akp/postgres";
import type { CodeChannelCandidate } from "../project-code-retrieval.js";
import {
  reconcilePlanWithSearchMode,
  plannerCapabilitiesForIndex,
  combineVaultIndexRows,
  channelsConsistentWithIndex,
  channelAllowedByMode,
  channelAllowedByCapabilities,
  activeDescriptor,
  activeCommunityIndexAvailable,
  RetrievalChannel,
} from "./index-readiness.js";
import {
  GRAPH_HARD_MAX_FANOUT,
  ALL_GRAPH_RELATION_TYPES,
  GraphScope,
  GraphTraversalPolicy,
  UUID_PATTERN,
  requiresSourceRead,
  pathAllowedByScopes,
  normalizeRawScopes,
  normalizeGraphScopes,
  normalizeGraphPolicy,
} from "./scope-policy.js";
import { createHash } from "crypto";
import {
  evidenceLocatorAllowed,
  sanitizeEvidenceLocator,
} from "./evidence-locator.js";
import {
  entityGraphChannelPolicy,
  interleaveEntityGraphPassageSeeds,
  retrieveEntityGraphCandidates,
  withEntityGraphDeploymentDefault,
} from "./entity-graph-channel.js";
import {
  AuthorizedRetrievalScope,
  assertAuthorizedRetrievalRequest,
} from "./authorized-scope.js";

export const telemetry = new OpenTelemetryBridge();
export type RequiredRetrievalChannel =
  "exact" | "lexical" | "vector" | "graph" | "community" | "entity-graph";
export const RETRIEVAL_SPAN_NAMES: Record<RequiredRetrievalChannel, string> = {
  exact: "retrieve.exact",
  lexical: "retrieve.lexical",
  vector: "retrieve.vector",
  graph: "retrieve.graph",
  community: "retrieve.community",
  "entity-graph": "retrieve.entity_graph",
};
/** Optional retrieval providers counted as provider activations. */
const PROVIDER_CHANNELS: Partial<
  Record<RequiredRetrievalChannel, ProviderCapability>
> = { graph: "graph", community: "community" };
export async function observedRetrieval<T>(
  channel: RequiredRetrievalChannel,
  operation: () => Promise<T>,
): Promise<T> {
  const started = performance.now();
  const provider = PROVIDER_CHANNELS[channel];
  if (provider) recordProviderActivation(provider, channel, "SELECTED");
  try {
    return await withSpan(
      RETRIEVAL_SPAN_NAMES[channel],
      { "akp.retrieval.channel": channel },
      operation,
    );
  } catch (error) {
    if (provider) recordProviderActivation(provider, channel, "FAILED");
    throw error;
  } finally {
    telemetry.histogram(
      "retrieval_channel_latency",
      (performance.now() - started) / 1000,
      { channel },
    );
  }
}
export function recordRetrievalCandidates(
  channel: RequiredRetrievalChannel,
  count: number,
): void {
  telemetry.histogram("retrieval_candidates", count, { channel });
}
export const TRUST_RANK: Record<string, number> = {
  UNVERIFIED: 0,
  MACHINE_SUPPORTED: 1,
  HUMAN_REVIEWED: 2,
  ATTESTED: 3,
};
export interface GraphCandidateRow {
  id: string;
  weight: number;
  candidateRevision: string;
  provenance: GraphPathProvenance[];
}
export interface QueryTransformContributionTrace {
  transformerId: string;
  traceId: string;
  kind: QueryTransformationKind;
  ordinal: number;
  reason: string;
}
export interface LexicalSearchRow extends LexicalCandidateRow {
  query_variant_kind?: QueryTransformationKind;
  query_variant_ordinal?: number;
  query_transform_trace?: QueryTransformContributionTrace;
}
export interface CodeChannelRow extends DocumentChannelRow {
  match_reason?: string;
  code_support_text?: string;
  code_citations?: string[];
}
/**
 * Rows of the `code` channel. The project's Code Graph (or, without one, the
 * project snapshot documents) is read only when the plan selected `code`;
 * every other plan, including every ordinary document question, never reaches
 * a code graph.
 */
export async function readCodeChannelRows(
  channels: ReadonlySet<string>,
  loadCodeCandidates: (() => Promise<CodeChannelCandidate[]>) | undefined,
  searchSnapshotDocuments: () => Promise<CodeChannelRow[]>,
): Promise<CodeChannelRow[]> {
  if (!channels.has("code")) return [];
  if (!loadCodeCandidates) return searchSnapshotDocuments();
  return (await loadCodeCandidates()).map((candidate) => ({
    id: candidate.id,
    document_revision: candidate.documentRevision,
    match_reason: candidate.reason,
    ...(candidate.supportText
      ? { code_support_text: candidate.supportText }
      : {}),
    code_citations: candidate.citations,
  }));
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
export function kindOf(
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
export interface VectorSearchRow extends VectorCandidateRow {
  query_variant_kind?: QueryTransformationKind;
  query_variant_ordinal?: number;
  query_transform_trace?: QueryTransformContributionTrace;
}
export function vectorTruthRef(row: VectorSearchRow): string {
  return `vector:${row.generation_id}:${row.unit_id}`;
}
export function communityTruthRef(row: CommunityCandidateRow): string {
  return `community:${row.community_revision}:${row.community_key}`;
}
export function contextFragmentTruthRef(row: DocumentChannelRow): string {
  return `context-fragment:${row.id}:${row.document_revision}`;
}
export interface AssistedRetrievalQuery {
  query: string;
  variant?: QueryTransformationVariant;
  trace?: QueryTransformContributionTrace;
}
/**
 * Counter labels for a query transformer: translation is its own provider
 * class; the label drops the model and prompt version carried by the id.
 */
export function queryTransformActivation(transformerId: string): {
  capability: ProviderCapability;
  provider: string;
} {
  const provider = transformerId.split(/[:@]/u, 1)[0] ?? transformerId;
  return {
    capability:
      provider === "openai-compatible-translation"
        ? "translation"
        : "query-transform",
    provider,
  };
}
export async function transformedRetrievalQueries(input: {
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

  const activation = queryTransformActivation(transformer.id);
  recordProviderActivation(
    activation.capability,
    activation.provider,
    "SELECTED",
  );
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

    const traceId = await recordRetrievalQueryTrace(input.db, {
      spaceId: input.spaceId,
      actorId: input.options.queryTransformActorId ?? null,
      traceId: input.options.queryTransformTraceId ?? null,
      originalQuery: transformed.originalQuery,
      originalQueryHash: createHash("sha256")
        .update(transformed.originalQuery)
        .digest("hex"),
      intent: input.intent,
      strategy: input.strategy,
      transformerId: transformed.transformerId,
      transformKind: transformed.kind,
      variantsJson: JSON.stringify(transformed.variants),
      variantCount: transformed.variants.length,
      assistedChannels: input.assistedChannels,
      vaultIds: input.vaultIds,
      scopeJson: JSON.stringify({
        vaultIds: input.vaultIds,
        graphScopes: input.graphScopes,
      }),
      truthSnapshotJson: JSON.stringify(input.truthSnapshot),
    });
    if (!traceId) {
      input.options.warningSink?.push("QUERY_TRANSFORM_TRACE_NOT_PERSISTED");
      recordProviderActivation(
        activation.capability,
        activation.provider,
        "FALLBACK",
      );
      return [{ query: input.originalQuery }];
    }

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
    recordProviderActivation(
      activation.capability,
      activation.provider,
      "FAILED",
    );
    recordProviderActivation(
      activation.capability,
      activation.provider,
      "FALLBACK",
    );
    return [{ query: input.originalQuery }];
  }
}
export function lexicalRowKey(row: LexicalSearchRow): string {
  return `${row.id}:${row.unit_id ?? ""}`;
}
/**
 * Merges lexical rows of the original query and its transformed variants.
 * Lexical scores of different query texts are not comparable (a translated
 * query can outscore the original only because it matches a longer document
 * in the other language), so rows are merged by their rank within their own
 * query: the variants interleave, the original query wins ties, and a unit
 * found by several queries keeps its best rank. With one query this is the
 * plain score order.
 */
/**
 * Orders graph seeds by their best per-channel document rank (ties keep the
 * channel order), and numbers them 1..n for reciprocal-rank seed weights.
 */
export function graphSeedRanks(
  channels: readonly (readonly string[])[],
): Array<{ id: string; rank: number }> {
  const best = new Map<string, { rank: number; channel: number }>();
  channels.forEach((ids, channel) => {
    let rank = 0;
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      rank += 1;
      const current = best.get(id);
      if (!current || rank < current.rank) best.set(id, { rank, channel });
    }
  });
  return [...best.entries()]
    .sort(
      ([leftId, left], [rightId, right]) =>
        left.rank - right.rank ||
        left.channel - right.channel ||
        leftId.localeCompare(rightId),
    )
    .map(([id], index) => ({ id, rank: index + 1 }));
}

export function mergeLexicalRows(
  rows: readonly LexicalSearchRow[],
): LexicalSearchRow[] {
  const byQuery = new Map<number, LexicalSearchRow[]>();
  for (const row of rows) {
    const query = row.query_variant_ordinal ?? -1;
    const list = byQuery.get(query);
    if (list) list.push(row);
    else byQuery.set(query, [row]);
  }
  const byScore = (left: LexicalSearchRow, right: LexicalSearchRow) =>
    Number(right.score) - Number(left.score) ||
    String(left.id).localeCompare(String(right.id)) ||
    String(left.unit_id ?? "").localeCompare(String(right.unit_id ?? ""));
  const best = new Map<
    string,
    { row: LexicalSearchRow; rank: number; query: number }
  >();
  for (const [query, list] of byQuery) {
    const seen = new Set<string>();
    let rank = 0;
    for (const row of [...list].sort(byScore)) {
      const key = lexicalRowKey(row);
      if (seen.has(key)) continue;
      seen.add(key);
      rank += 1;
      const current = best.get(key);
      if (
        !current ||
        rank < current.rank ||
        (rank === current.rank && query < current.query)
      ) {
        best.set(key, { row, rank, query });
      }
    }
  }
  return [...best.values()]
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        left.query - right.query ||
        byScore(left.row, right.row),
    )
    .map((entry) => entry.row);
}
export function vectorRowKey(row: VectorSearchRow): string {
  return `${row.generation_id}:${row.unit_id}`;
}
export function mergeVectorRows(
  rows: readonly VectorSearchRow[],
): VectorSearchRow[] {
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
/**
 * Keeps rows in their order, dropping a document's rows past the first
 * `cap`, until `limit` rows are kept.
 */
export function capUnitsPerDocument<T extends { id: string }>(
  rows: readonly T[],
  cap: number | undefined,
  limit: number,
): T[] {
  if (cap === undefined) return rows.slice(0, limit);
  const perDocument = new Map<string, number>();
  const kept: T[] = [];
  for (const row of rows) {
    if (kept.length >= limit) break;
    const count = perDocument.get(row.id) ?? 0;
    if (count >= cap) continue;
    perDocument.set(row.id, count + 1);
    kept.push(row);
  }
  return kept;
}

/** A per-document unit cap from an option or the deployment variable. */
export function resolveMaxUnitsPerDocument(
  option: number | undefined,
  env: string | undefined = process.env.AKP_RETRIEVAL_MAX_UNITS_PER_DOCUMENT,
): number | undefined {
  const value = option ?? (env ? Number(env) : undefined);
  return value !== undefined &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 16
    ? value
    : undefined;
}

export function internalAnswerabilityCandidateLimit(
  presentationLimit: number,
): number {
  return Math.min(200, Math.max(64, presentationLimit * 4));
}
export function modeAllowsDocumentKind(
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
  const maxUnitsPerDocument = resolveMaxUnitsPerDocument(
    options.maxUnitsPerDocument,
  );
  // With a per-document cap, unit channels read deeper so the capped list
  // can still fill with other documents.
  const unitChannelFetchLimit =
    maxUnitsPerDocument === undefined
      ? internalCandidateLimit
      : Math.min(internalCandidateLimit * 8, 1600);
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
  const indexRows = await readVaultIndexRevisions(db, { spaceId, vaultIds });
  const index = combineVaultIndexRows(indexRows);
  const indexRevisionByVault = new Map(
    indexRows.map((row) => [String(row.vault_id ?? ""), row]),
  );
  const inferredCapabilities = plannerCapabilitiesForIndex(index, {
    vectorProviderAvailable:
      process.env.AKP_VECTOR_ENABLED === "true" ||
      Boolean(options.allowVectorForBenchmark),
    communityAvailable: await activeCommunityIndexAvailable(
      db,
      spaceId,
      indexRows,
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
    ...(withEntityGraphDeploymentDefault(options.retrievalPolicy) ?? {}),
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
  // The lifecycles the SQL scope admits; graph path documents are checked
  // against them again after traversal.
  const allowedLifecycles = new Set(
    input.mode === "DRAFT_INCLUDED"
      ? ["ACTIVE", "DISPUTED", "SUPERSEDED", "DRAFT"]
      : ["ACTIVE", "DISPUTED", "SUPERSEDED"],
  );
  const minimumTrust = TRUST_RANK[input.minimumTrust] ?? 1;
  const retrievalScope: KnowledgeRetrievalScope = {
    spaceId,
    vaultIds,
    mode: input.mode,
    minimumTrustRank: minimumTrust,
    documentScopeJson,
    rawAuthorizationJson,
  };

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
  const exactRows = channels.has("exact")
    ? await observedRetrieval("exact", () =>
        searchExactKnowledgeDocuments(db, retrievalScope, {
          query: input.query,
          acronyms: queryAcronyms,
          limit: internalCandidateLimit,
        }),
      )
    : [];
  // An acronym embedded in a question is only an exact locator when it
  // identifies one scoped document. A broad acronym such as CQRS otherwise
  // gives arbitrary matching IDs exact-channel rank ahead of question terms.
  const acronymMatches = exactRows.filter(
    (row) => row.match_reason === "exact:query-acronym",
  );
  const exact = {
    rows:
      acronymMatches.length > 1
        ? exactRows.filter((row) => row.match_reason !== "exact:query-acronym")
        : exactRows,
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
  const assertionRecallRows: LexicalSearchRow[] = [];
  const boundedUnitRecallRows: LexicalSearchRow[] = [];
  if (channels.has("lexical") || channels.has("graph")) {
    for (const assisted of assistedQueries) {
      const queryLexical = (orTerms: string | null, unitOnly = false) =>
        observedRetrieval("lexical", () =>
          searchLexicalKnowledgeDocuments(db, retrievalScope, {
            query: assisted.query,
            limit: internalCandidateLimit,
            orTerms,
            unitOnly,
            unitsPerDocument: boundedUnitDepth,
            structuredRowContext: structuredRowLexicalContext,
          }),
        );
      const strict = await queryLexical(null);
      if (lexicalBm25) {
        const ranked = await observedRetrieval("lexical", () =>
          searchBm25KnowledgeUnits(db, retrievalScope, {
            query: assisted.query,
            limit: unitChannelFetchLimit,
          }),
        );
        bm25Rows.push(
          ...capUnitsPerDocument(
            ranked,
            maxUnitsPerDocument,
            internalCandidateLimit,
          ).map((row) =>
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
        ...strict.map((row) =>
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
          ...assertionRecall.map((row) => {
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
          ...supplemental.map((row) => ({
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
    const generations = await readActiveEmbeddingGenerations(db, {
      spaceId,
      vaultIds,
      includeReady: Boolean(options.allowVectorForBenchmark),
    });
    const generationVaults = new Set(
      generations.map((row) => String(row.vault_id)),
    );
    for (const vaultId of vaultIds) {
      if (!generationVaults.has(vaultId)) {
        options.warningSink?.push(`VECTOR_GENERATION_UNAVAILABLE:${vaultId}`);
      }
    }
    const embeddingService =
      options.queryEmbeddingService ?? new QueryEmbeddingService();
    for (const generationRow of generations) {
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
            searchVectorKnowledgeUnits(db, retrievalScope, {
              generationId: generation.generationId,
              vaultId: generation.vaultId,
              dimensions,
              queryVector: toPgVector(queryVector),
              limit: unitChannelFetchLimit,
            }),
          );
          options.availableChannelSink?.add("vector");
          vector.rows.push(
            ...capUnitsPerDocument(
              result,
              maxUnitsPerDocument,
              internalCandidateLimit,
            ).map((row) =>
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

  // Seeds in order of their best rank in any channel, so the graph starts
  // from the strongest matches of every channel, not from all lexical rows
  // before the first vector row.
  const seedRanks = graphSeedRanks([
    exact.rows.map((row) => String(row.id)),
    lexical.rows
      .filter((row) => !isAssertionRecallSelectionReason(row.match_reason))
      .map((row) => String(row.id)),
    vector.rows.map((row) => String(row.id)),
  ]);
  const seedIds = seedRanks.map((seed) => seed.id);
  const communityCandidates: CommunityCandidateRow[] = [];
  if (
    (retrievalPolicy.graphMode === "GLOBAL" ||
      retrievalPolicy.graphMode === "DRIFT") &&
    retrievalPolicy.channels.COMMUNITY.enabled &&
    effectiveCapabilities.communityAvailable
  ) {
    const driftSeeds = seedIds.filter((id) => UUID_PATTERN.test(id));
    const communityMode = retrievalPolicy.graphMode;
    try {
      const routed = await observedRetrieval("community", () =>
        searchCommunityCandidates(db, retrievalScope, {
          query: input.query,
          seedDocumentIds: driftSeeds,
          graphMode: communityMode,
          limit: Math.max(input.limit * 4, 40),
          graphScopesJson: JSON.stringify(
            graphScopes.map((scope) => ({
              vault_id: scope.vaultId,
              path_prefix: scope.pathPrefix,
            })),
          ),
        }),
      );
      communityCandidates.push(
        ...(await filterDerivedTruth(routed, {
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

  const contextPack = {
    rows: channels.has("context-pack")
      ? await searchContextPackDocuments(db, retrievalScope, {
          query: input.query,
          limit: Math.max(input.limit, 10),
        })
      : [],
  };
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

  const rawFallback = {
    rows:
      channels.has("raw") && rawScopes.length > 0
        ? await searchRawSourceDocuments(db, retrievalScope, {
            query: input.query,
            limit: Math.max(input.limit, 10),
            rawScopesJson: JSON.stringify(
              rawScopes.map((scope) => ({
                vault_id: scope.vaultId,
                path_prefix: scope.pathPrefix,
              })),
            ),
          })
        : [],
  };
  if (channels.has("raw")) options.availableChannelSink?.add("raw");

  const codeFallback = {
    rows: await readCodeChannelRows(channels, options.loadCodeCandidates, () =>
      searchProjectCodeDocuments(db, retrievalScope, {
        query: input.query,
        limit: Math.max(input.limit, 10),
      }),
    ),
  };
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
      : await observedRetrieval("graph", () =>
          traverseKnowledgeGraph(db, retrievalScope, {
            seedDocumentIds: candidateSeedIds,
            maxHops: graphPolicy.maxHops,
            relationTypes: graphPolicy.allowedRelationTypes,
            relationWeightsJson: JSON.stringify(graphPolicy.relationWeights),
            decay: graphPolicy.decay,
            direction: graphPolicy.directionPolicy,
            graphScopesJson: JSON.stringify(
              graphScopes.map((scope) => ({
                vault_id: scope.vaultId,
                path_prefix: scope.pathPrefix,
              })),
            ),
            maxPathsPerCandidate: graphPolicy.maxPathsPerCandidate,
            maxCandidates: graphPolicy.maxCandidates,
            maxFanout: GRAPH_HARD_MAX_FANOUT,
          }),
        );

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
      ? []
      : await readGraphPathDocuments(db, retrievalScope, graphNodeIds);
  const graphNodeById = new Map(
    graphNodeDetails.map((row) => [String(row.id), row]),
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
          recordProviderActivation("ppr", "personalized-pagerank", "SELECTED");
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

  // Entity graph retrieval has its own entry point (query-to-entity linking)
  // and enters fusion as an independent ranked list. A failure degrades to
  // the other channels with a warning.
  const entityGraphCandidates: RetrievalCandidate[] = [];
  if (
    retrievalPolicy.channels.ENTITY_GRAPH.enabled &&
    (channels.has("lexical") || channels.has("vector"))
  ) {
    try {
      const singleVault = vaultIds.length === 1 ? vaultIds[0] : undefined;
      const passageSeeds = interleaveEntityGraphPassageSeeds(
        [
          vector.rows.map((row) => ({
            documentId: String(row.id),
            unitId: String(row.unit_id),
            vaultId: String(row.vault_id),
          })),
          singleVault
            ? lexical.rows.flatMap((row) =>
                row.unit_id
                  ? [
                      {
                        documentId: String(row.id),
                        unitId: String(row.unit_id),
                        vaultId: singleVault,
                      },
                    ]
                  : [],
              )
            : [],
        ],
        10,
      );
      entityGraphCandidates.push(
        ...(await observedRetrieval("entity-graph", () =>
          retrieveEntityGraphCandidates({
            db,
            scope: retrievalScope,
            query: input.query,
            policy: entityGraphChannelPolicy(),
            passageSeeds,
            ...(options.warningSink
              ? { warningSink: options.warningSink }
              : {}),
          }),
        )),
      );
      recordRetrievalCandidates("entity-graph", entityGraphCandidates.length);
    } catch (error) {
      const code =
        error instanceof Error ? error.message : "ENTITY_GRAPH_FAILED";
      options.warningSink?.push(`ENTITY_GRAPH_UNAVAILABLE:${code}`);
    }
  }

  const channelCandidates: RetrievalCandidate[] = [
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
    ...entityGraphCandidates,
  ];
  const retrievalCandidates = options.decidedSourceKinds?.length
    ? restrictCandidatesToDocuments(
        channelCandidates,
        await documentsWithDecidedSourceKinds(db, {
          spaceId,
          documentIds: channelCandidates.map(candidateDocumentId),
          kinds: options.decidedSourceKinds,
        }),
      )
    : channelCandidates;
  const fusionProjection =
    projectUnitAwareFusionCandidates(retrievalCandidates);
  // The graph does not vote as an independent ranked list: under RRF any
  // second vote outweighs a first place in one channel, so every neighbor of
  // a weak match would outrank a strong direct match. Graph relevance is
  // propagated from the fused direct score of each path's seed instead, and
  // so are DRIFT communities, whose members are one hop from each retrieved
  // member. GLOBAL communities have no seed and still form a ranked list.
  const rankedChannels = retrievalCandidatesToRankedChannels(
    fusionProjection.candidates,
    retrievalPolicy,
  ).filter(
    (channel) =>
      channel.channel !== "graph" &&
      !(
        channel.channel === "community" && retrievalPolicy.graphMode === "DRIFT"
      ),
  );
  const fusionTarget = (fusionId: string) => {
    const target = fusionProjection.targetsByFusionId.get(fusionId);
    if (!target) throw new Error("FUSION_TARGET_MISSING");
    return target;
  };
  // Answerability operates on a bounded internal pool independent from the
  // visual/API presentation limit. A small presentation request must not hide
  // a support-bearing semantic unit before passage verification runs.
  const fusedRanked = await withSpan("retrieve.fuse", {}, async () => {
    const propagated = propagateGraphRelevance({
      fused: reciprocalRankFusion(rankedChannels),
      documentOf: (fusionId) => fusionTarget(fusionId).documentId,
      documentFusionId: (documentId) => retrievalFusionIdentity(documentId),
      channels: [
        {
          channel: "graph",
          weight: retrievalPolicy.channels.GRAPH_TYPED.enabled
            ? (retrievalPolicy.channels.GRAPH_TYPED.weight ?? 1)
            : 0,
          reason: "graph:bounded-path",
          paths: graph.rows.flatMap((row) => row.provenance),
        },
        {
          // A community co-member is one hop from each retrieved member.
          channel: "community",
          weight: retrievalPolicy.channels.COMMUNITY.enabled
            ? (retrievalPolicy.channels.COMMUNITY.weight ?? 1)
            : 0,
          reason: "community:drift-routing",
          paths: communityCandidates.flatMap((row) =>
            (row.seed_document_ids ?? []).map((seed) => ({
              seedDocumentId: String(seed),
              targetDocumentId: String(row.id),
              graphScore: graphPolicy.decay,
            })),
          ),
        },
      ],
    });
    if (retrievalPolicy.documentLengthPrior <= 0) return propagated;
    const documentOf = (fusionId: string) => fusionTarget(fusionId).documentId;
    return applyDocumentLengthPrior({
      fused: propagated,
      documentOf,
      unitCounts: await readDocumentUnitCounts(db, retrievalScope, [
        ...new Set(
          propagated
            .map((item) => documentOf(item.id))
            .filter((id) => UUID_PATTERN.test(id)),
        ),
      ]),
      strength: retrievalPolicy.documentLengthPrior,
    });
  });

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

  const details = await readRetrievedDocuments(db, retrievalScope, [
    ...new Set(
      (options.stageDiagnosticSink ? fusedRanked : fused).map(
        (item) => fusionTarget(item.id).documentId,
      ),
    ),
  ]);
  const byId = new Map(details.map((row) => [String(row.id), row]));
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
      ? []
      : await readRetrievedUnits(db, retrievalScope, selectedUnitIds);
  const structuralContextByUnit = new Map(
    selectedUnits.map((row) => {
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
          sourceLocation: sourceLocationFromUnitLocator(row.locator),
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
        : channel === "graph" ||
            channel === "graph-ppr" ||
            channel === "entity-graph"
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
          ...(structuralContext?.sourceLocation
            ? { sourceLocation: structuralContext.sourceLocation }
            : {}),
          ...(answerabilityContext
            ? { parentContext: answerabilityContext.slice(0, 4000) }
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
  if (options.crossEncoderReranker)
    recordProviderActivation(
      "reranker",
      BOUNDED_CROSS_ENCODER_RERANKER,
      "SELECTED",
    );
  if (boundedRerankResult.warning) {
    options.warningSink?.push(boundedRerankResult.warning);
    recordProviderActivation(
      "reranker",
      BOUNDED_CROSS_ENCODER_RERANKER,
      "FAILED",
    );
    recordProviderActivation(
      "reranker",
      BOUNDED_CROSS_ENCODER_RERANKER,
      "FALLBACK",
    );
  }
  const readyHits = boundedRerankResult.hits;
  options.answerabilityCandidateSink?.(readyHits);
  const finalResults = readyHits.slice(0, input.limit);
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
function candidateDocumentId(candidate: RetrievalCandidate): string {
  return candidate.documentId ?? candidate.candidateId;
}

/** Keeps the channel candidates whose document is in `documentIds`. */
export function restrictCandidatesToDocuments(
  candidates: readonly RetrievalCandidate[],
  documentIds: ReadonlySet<string>,
): RetrievalCandidate[] {
  return candidates.filter((candidate) =>
    documentIds.has(candidateDocumentId(candidate)),
  );
}

/** The one typed, scoped query invocation for both HTTP search and context. */

export async function executeScopedKnowledgeRetrieval(
  db: Postgres,
  input: SearchInput,
  authority: AuthorizedRetrievalScope,
  options: RetrievalExecutionOptions,
): Promise<SearchHit[]> {
  assertAuthorizedRetrievalRequest(input, authority);
  if (authority.vaultIds.length > 1)
    recordProviderActivation("federation", "multi-vault", "SELECTED");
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
