import { metrics } from "@opentelemetry/api";

/**
 * Provider classes whose runtime activation is counted. A class is a product
 * capability that can be served by an optional or replaceable provider.
 */
export const PROVIDER_CAPABILITIES = [
  "extraction",
  "ocr",
  "nli-qa",
  "reader",
  "translation",
  "query-transform",
  "reranker",
  "graph",
  "community",
  "ppr",
  "entity-graph",
  "federation",
  "code-graph",
  "model-route",
] as const;
export type ProviderCapability = (typeof PROVIDER_CAPABILITIES)[number];

/**
 * SELECTED: the provider was invoked for one request or job.
 * FAILED: the provider call threw, timed out or returned an error.
 * FALLBACK: the request continued without the provider's result (base
 * retrieval, original query, deterministic extractor).
 */
export type ProviderActivationOutcome = "SELECTED" | "FAILED" | "FALLBACK";

export interface ProviderActivationCount {
  capability: ProviderCapability;
  provider: string;
  outcome: ProviderActivationOutcome;
  count: number;
}

export interface ProviderActivationSnapshot {
  /** Counters are per process and reset when it restarts. */
  since: string;
  counters: ProviderActivationCount[];
}

const capabilities = new Set<string>(PROVIDER_CAPABILITIES);
const outcomes = new Set<string>(["SELECTED", "FAILED", "FALLBACK"]);
const PROVIDER_LABEL = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Keeps memory bounded whatever a misbehaving caller passes. */
const MAX_SERIES = 256;
export const UNLISTED_PROVIDER = "unlisted";

let since = new Date().toISOString();
const counts = new Map<string, ProviderActivationCount>();
let otelCounter: ReturnType<
  ReturnType<typeof metrics.getMeter>["createCounter"]
> | null = null;

/**
 * A provider label is a short configuration name such as `docling` or
 * `local-multilingual-qa`. Anything else (a model path, URL, file name, query
 * or identity) is replaced so counters never retain private content.
 */
export function providerActivationLabel(value: unknown): string {
  if (typeof value !== "string") return UNLISTED_PROVIDER;
  const normalized = value.trim().toLowerCase();
  return PROVIDER_LABEL.test(normalized) ? normalized : UNLISTED_PROVIDER;
}

/**
 * Count one provider selection, failure or fallback. Only the capability, a
 * bounded provider label and the outcome are kept; no document text, path,
 * secret, principal or request identity is accepted.
 */
export function recordProviderActivation(
  capability: ProviderCapability,
  provider: string,
  outcome: ProviderActivationOutcome,
): void {
  if (!capabilities.has(capability) || !outcomes.has(outcome)) return;
  const label = providerActivationLabel(provider);
  const key = `${capability}|${label}|${outcome}`;
  const existing = counts.get(key);
  if (existing) existing.count += 1;
  else if (counts.size < MAX_SERIES)
    counts.set(key, { capability, provider: label, outcome, count: 1 });
  else return;
  otelCounter ??= metrics
    .getMeter("architecture-knowledge-platform", "0.3.0")
    .createCounter("akp.provider.activation");
  otelCounter.add(1, { capability, provider: label, outcome });
}

export function providerActivationSnapshot(): ProviderActivationSnapshot {
  return {
    since,
    counters: [...counts.values()]
      .map((entry) => ({ ...entry }))
      .sort(
        (left, right) =>
          left.capability.localeCompare(right.capability) ||
          left.provider.localeCompare(right.provider) ||
          left.outcome.localeCompare(right.outcome),
      ),
  };
}

/** Test and process-restart helper. */
export function resetProviderActivations(): void {
  counts.clear();
  otelCounter = null;
  since = new Date().toISOString();
}

/**
 * Run one provider call and count it: SELECTED before the call, FAILED when it
 * throws. The error is rethrown; callers that fall back record FALLBACK.
 */
export async function observeProviderCall<T>(
  capability: ProviderCapability,
  provider: string,
  operation: () => Promise<T>,
): Promise<T> {
  recordProviderActivation(capability, provider, "SELECTED");
  try {
    return await operation();
  } catch (error) {
    recordProviderActivation(capability, provider, "FAILED");
    throw error;
  }
}
