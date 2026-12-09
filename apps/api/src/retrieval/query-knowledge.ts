import { OpenTelemetryBridge, withSpan } from "@akp/observability";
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
  rehydrateStructuralContext,
  reciprocalRankFusion,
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
  ActiveEmbeddingGenerationRow,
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
  AuthorizedRetrievalScope,
  assertAuthorizedRetrievalRequest,
} from "./authorized-scope.js";

export const telemetry = new OpenTelemetryBridge();
export type RequiredRetrievalChannel =
  "exact" | "lexical" | "vector" | "graph" | "community";
export const RETRIEVAL_SPAN_NAMES: Record<RequiredRetrievalChannel, string> = {
  exact: "retrieve.exact",
  lexical: "retrieve.lexical",
  vector: "retrieve.vector",
  graph: "retrieve.graph",
  community: "retrieve.community",
};
export async function observedRetrieval<T>(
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
export interface GraphTraversalRow {
  seed_document_id: string;
  seed_vault_id: string;
  target_document_id: string;
  hops: number;
  graph_score: number;
  path_document_ids: string[];
  path_relation_types: string[];
  path_directions: string[];
}
export interface GraphCandidateRow {
  id: string;
  weight: number;
  candidateRevision: string;
  provenance: GraphPathProvenance[];
}
export interface GraphDocumentRow {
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
export interface ExactSearchRow {
  id: string;
  document_revision: string;
  match_reason: string;
}
export interface QueryTransformContributionTrace {
  transformerId: string;
  traceId: string;
  kind: QueryTransformationKind;
  ordinal: number;
  reason: string;
}
export interface LexicalSearchRow {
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
export interface DocumentChannelRow {
  id: string;
  document_revision: string;
  vault_id?: string;
}
export interface CommunityCandidateRow extends DocumentChannelRow {
  vault_id: string;
  community_key: string;
  community_revision: string;
  orientation_score: number;
}
export interface CodeChannelRow extends DocumentChannelRow {
  match_reason?: string;
  code_support_text?: string;
  code_citations?: string[];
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
  /** Exact, authorized Code Graph candidates resolved by the HTTP boundary. */
  codeCandidates?: CodeChannelCandidate[];
  /** Applied after policy/trust filtering so a scoped caller never receives a
   * path it is not allowed to read. */
  pathAuthorizer?: (path: string, vaultId?: string) => boolean;
  truthConsistency?: TruthConsistencyMode;
  truthStateSink?: (state: RetrievalTruthState) => void;
}
export interface VectorSearchRow {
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
export function lexicalRowKey(row: LexicalSearchRow): string {
  return `${row.id}:${row.unit_id ?? ""}`;
}
export function mergeLexicalRows(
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
  // A superseded edition stays retrievable while it is published, so a
  // question about that edition can be answered. Evidence admission accepts
  // only ACTIVE units, so it is never admitted evidence: it is returned as an
  // exploratory hit carrying its SUPERSEDED lifecycle.
  const lifecycleClause =
    input.mode === "DRAFT_INCLUDED"
      ? "in ('ACTIVE','DISPUTED','SUPERSEDED','DRAFT')"
      : "in ('ACTIVE','DISPUTED','SUPERSEDED')";
  const allowedLifecycles = new Set(
    input.mode === "DRAFT_INCLUDED"
      ? ["ACTIVE", "DISPUTED", "SUPERSEDED", "DRAFT"]
      : ["ACTIVE", "DISPUTED", "SUPERSEDED"],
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
  // A term found in more than half of the scoped units still scores, but
  // does not select candidates: its weight is at most ln 2, while unpacking
  // every unit it matches makes the query grow with the corpus. With no
  // selective term, every term selects, as before. Unit lengths come from a
  // stored column and document frequency and selection from the GIN index,
  // so only the selected units' vectors are read.
  const queryBm25Units = (query: string) =>
    db.pool.query<LexicalSearchRow>(
      `
      with query_lexemes as (
        select distinct
               case when length(lexeme)>5 and lexeme !~ '[[:digit:]]'
                    then left(lexeme,5) else lexeme end term,
               length(lexeme)>5 and lexeme !~ '[[:digit:]]' prefix
          from unnest(to_tsvector(
                 'simple', regexp_replace($2, '[^[:alnum:]]+', ' ', 'g')))
      ), query_terms as (
        select term,prefix,
               to_tsquery('simple', quote_literal(term) ||
                          case when prefix then ':*' else '' end) tsq
          from query_lexemes
      ), scoped_units as (
        select u.id unit_id,u.unit_type,u.document_id,
               d.current_revision document_revision,
               u.lexical_bm25_length unit_length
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
               greatest(avg(unit_length),1)::float8 average_length
          from scoped_units
      ), document_frequency as (
        select t.term,
               (select count(*)
                  from knowledge_units u
                  join scoped_units s on s.unit_id=u.id
                 where u.lexical_bm25_vector @@ t.tsq)::float8 df
          from query_terms t
      ), selective_terms as (
        select f.term
          from document_frequency f cross join corpus c
         where f.df > 0 and f.df <= c.n * 0.5
      ), query_tsquery as (
        select to_tsquery('simple', string_agg(
                 quote_literal(t.term) || case when t.prefix then ':*' else '' end,
                 ' | ')) terms
          from query_terms t
         where not exists (select 1 from selective_terms)
            or t.term in (select term from selective_terms)
        having count(*) > 0
      ), matching as (
        select s.unit_id,s.unit_type,s.document_id,s.document_revision,
               s.unit_length::float8 unit_length,u.lexical_bm25_vector v
          from knowledge_units u
          join scoped_units s on s.unit_id=u.id
          cross join query_tsquery q
         where u.lexical_bm25_vector @@ q.terms
      ), term_frequency as (
        -- Each matched unit's columns travel with its term counts, so scoring
        -- never joins the matched set back to itself: planner estimates for
        -- these CTEs are poor, and a nested-loop self join grew quadratically.
        select m.unit_id,m.document_id,m.unit_type,m.document_revision,
               m.unit_length,t.term,
               sum(coalesce(array_length(entry.positions,1),1))::float8 tf
          from matching m
          cross join lateral unnest(m.v) entry
          join query_terms t
            on case when t.prefix then starts_with(entry.lexeme,t.term)
                    else entry.lexeme=t.term end
         group by m.unit_id,m.document_id,m.unit_type,m.document_revision,
                  m.unit_length,t.term
      ), scored as (
        select f.unit_id,f.document_id,f.unit_type,f.document_revision,
               sum(ln(1+(c.n-df.df+0.5)/(df.df+0.5)) * f.tf * 2.2 /
                   (f.tf + 1.2*(0.25 + 0.75*f.unit_length/c.average_length))) score
          from term_frequency f
          join document_frequency df using (term)
          cross join corpus c
         group by f.unit_id,f.document_id,f.unit_type,f.document_revision
      )
      select s.document_id id,s.unit_id,s.unit_type,s.document_revision,
             s.score,'lexical:bm25-unit-terms' match_reason
        from scored s
       order by s.score desc,s.document_id,s.unit_id
       limit $3
      `,
      [
        spaceId,
        query,
        unitChannelFetchLimit,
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
          ...capUnitsPerDocument(
            ranked.rows,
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
                 and (not akp_embedding_strategy_is_contextual(g.input_strategy)
                   or e.input_hash=akp_embedding_unit_input_hash(g.input_strategy,u.id,d.title,u.heading_path,u.body,u.locator))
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
                unitChannelFetchLimit,
                rawAuthorizationJson,
                documentScopeJson,
              ],
            ),
          );
          options.availableChannelSink?.add("vector");
          vector.rows.push(
            ...capUnitsPerDocument(
              result.rows,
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
                 u.structural_order, u.body, u.parent_unit_id, u.locator,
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
  if (boundedRerankResult.warning) {
    options.warningSink?.push(boundedRerankResult.warning);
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
