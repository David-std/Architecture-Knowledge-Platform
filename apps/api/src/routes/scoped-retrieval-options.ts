import type { QueryTransformerPort } from "@akp/retrieval";
import type {
  RetrievalExecutionOptions,
  RetrievalTruthState,
} from "../retrieval/query-knowledge.js";

/**
 * Engine options for one retrieval over an already authorized scope. Search
 * and Context (directly and per reasoning step) build them here, so the scope,
 * truth consistency, query transformation and knowledge base settings reach
 * the engine the same way on every route.
 */
export interface ScopedRetrievalInput {
  plan: NonNullable<RetrievalExecutionOptions["plan"]>;
  vaultIds: string[];
  graphScopes: NonNullable<RetrievalExecutionOptions["graphScopes"]>;
  rawScopes: NonNullable<RetrievalExecutionOptions["rawScopes"]>;
  loadCodeCandidates?:
    RetrievalExecutionOptions["loadCodeCandidates"] | undefined;
  /** Set when this retrieval may use the deployment's query transformer. */
  transformer?:
    | { port: QueryTransformerPort; actorId: string; traceId: string }
    | undefined;
  pathAuthorizer: NonNullable<RetrievalExecutionOptions["pathAuthorizer"]>;
  truthConsistency: NonNullable<RetrievalExecutionOptions["truthConsistency"]>;
  onTruthState: (state: RetrievalTruthState) => void;
  warningSink: string[];
  availableChannelSink: NonNullable<
    RetrievalExecutionOptions["availableChannelSink"]
  >;
  /** Engine options from the knowledge base's settings (`vaultRetrievalDefaults`). */
  vaultOptions: Pick<
    RetrievalExecutionOptions,
    | "retrievalPolicy"
    | "lexicalBm25"
    | "crossEncoderReranker"
    | "crossEncoderRerankMaxCandidates"
  >;
}

export function scopedRetrievalOptions(
  input: ScopedRetrievalInput,
  extra: Pick<
    RetrievalExecutionOptions,
    "assistedQuerySink" | "answerabilityCandidateSink" | "decidedSourceKinds"
  > = {},
): RetrievalExecutionOptions {
  return {
    ...input.vaultOptions,
    plan: input.plan,
    vaultIds: input.vaultIds,
    graphScopes: input.graphScopes,
    rawScopes: input.rawScopes,
    ...(input.loadCodeCandidates
      ? { loadCodeCandidates: input.loadCodeCandidates }
      : {}),
    ...(input.transformer
      ? {
          queryTransformer: input.transformer.port,
          queryTransformActorId: input.transformer.actorId,
          queryTransformTraceId: input.transformer.traceId,
        }
      : {}),
    warningSink: input.warningSink,
    availableChannelSink: input.availableChannelSink,
    authorizationResolved: true,
    pathAuthorizer: input.pathAuthorizer,
    truthConsistency: input.truthConsistency,
    truthStateSink: input.onTruthState,
    ...extra,
  };
}
