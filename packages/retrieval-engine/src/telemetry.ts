import {
  OpenTelemetryBridge,
  recordProviderActivation,
  withSpan,
  type ProviderCapability,
} from "@akp/observability";

/** The retrieval engine's metrics bridge, shared with the HTTP routes. */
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
> = {
  graph: "graph",
  community: "community",
  "entity-graph": "entity-graph",
};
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
