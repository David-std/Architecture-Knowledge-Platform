import { createHash } from "node:crypto";
import {
  DeterministicEmbeddingAdapter,
  type EmbeddingDescriptor,
  type EmbeddingProvider,
} from "./embeddings.js";
import {
  INCLUDED_EMBEDDING_MODELS,
  LocalSemanticEmbeddingAdapter,
} from "./local-semantic-embedding.js";
import {
  OpenAICompatibleEmbeddingAdapter,
  type OpenAICompatibleInputStrategy,
} from "./openai-compatible-embedding.js";

import type { ServiceCall } from "./service-call.js";
import { SERVICE_INDEX_PREFIX } from "@akp/contracts";
import { serviceEmbeddingProvider } from "./service-embedding.js";
import {
  baseEmbeddingInputStrategy,
  EMBEDDING_PASSAGE_CONTEXTS,
  embeddingPassageContext,
  embeddingPassageContextSuffix,
  type EmbeddingPassageContext,
} from "./embedding-input.js";

export type ConfiguredEmbeddingProviderKind =
  | "local-multilingual-e5"
  | "local-bge-m3"
  | "openai-compatible"
  | "deterministic-test";

export interface EmbeddingProviderEnvironment {
  readonly AKP_EMBEDDING_PROVIDER?: string;
  readonly AKP_EMBEDDING_PASSAGE_CONTEXT?: string;
  readonly AKP_EMBEDDING_BASE_URL?: string;
  readonly AKP_EMBEDDING_MODEL?: string;
  readonly AKP_EMBEDDING_MODEL_REVISION?: string;
  readonly AKP_EMBEDDING_DIMENSIONS?: string;
  readonly AKP_EMBEDDING_NORMALIZATION?: string;
  readonly AKP_EMBEDDING_INPUT_STRATEGY?: string;
  readonly AKP_EMBEDDING_CONFIGURATION_VERSION?: string;
  readonly AKP_EMBEDDING_API_KEY?: string;
  readonly AKP_EMBEDDING_TIMEOUT_MS?: string;
  readonly AKP_EMBEDDING_MAX_BATCH_SIZE?: string;
  readonly AKP_EMBEDDING_MAX_RETRIES?: string;
  readonly AKP_MODEL_CACHE_DIR?: string;
  readonly AKP_LOCAL_FILES_ONLY?: string;
  readonly AKP_ALLOW_DETERMINISTIC_EMBEDDINGS?: string;
  readonly NODE_ENV?: string;
}

export interface ActiveEmbeddingGenerationDescriptor extends EmbeddingDescriptor {
  generationId: string;
  spaceId: string;
  vaultId: string;
  corpusRevision: string;
}

export type EmbeddingProviderResolver = (
  descriptor: ActiveEmbeddingGenerationDescriptor,
) => EmbeddingProvider | Promise<EmbeddingProvider>;

export class EmbeddingProviderUnavailableError extends Error {
  readonly code = "EMBEDDING_PROVIDER_UNAVAILABLE";

  constructor(message: string) {
    super(message);
    this.name = "EmbeddingProviderUnavailableError";
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nested]) => [key, canonicalize(nested)]),
    );
  }
  return value;
}

function redactRuntimeText(value: string): string {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, "Bearer [REDACTED]")
    .replace(
      /\b(api[_ -]?key|authorization|credential|password|passwd|secret|token)\b\s*[:=]\s*[^\s,;]+/giu,
      "$1=[REDACTED]",
    )
    .replace(/(https?:\/\/)[^/\s:@]+:[^@\s/]+@/giu, "$1[REDACTED]@")
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu,
      "[REDACTED]",
    );
}

/** Serialize redacted runtime metadata without ever retaining credentials. */
export function serializeEmbeddingRuntime(
  runtime: EmbeddingDescriptor["runtime"],
): string {
  if (typeof runtime === "string") return redactRuntimeText(runtime.trim());
  const secretKey =
    /(?:api[_-]?key|authorization|credential|password|secret|token)/iu;
  const sanitize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sanitize);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, nested]) => [
            key,
            secretKey.test(key) ? "[REDACTED]" : sanitize(nested),
          ]),
      );
    }
    if (typeof value === "string") return redactRuntimeText(value);
    return value;
  };
  return JSON.stringify(sanitize(runtime));
}

export function configurationHashForEmbeddingDescriptor(
  descriptor: EmbeddingDescriptor,
): string {
  if (descriptor.configurationHash) return descriptor.configurationHash;
  return createHash("sha256")
    .update(
      JSON.stringify(
        canonicalize({
          provider: descriptor.provider,
          model: descriptor.model,
          modelRevision: descriptor.modelRevision,
          dimensions: descriptor.dimensions,
          normalization: descriptor.normalization,
          inputStrategy: descriptor.inputStrategy,
          configurationVersion: descriptor.configurationVersion,
          runtime: serializeEmbeddingRuntime(descriptor.runtime),
        }),
      ),
    )
    .digest("hex");
}

/** Passage assembly belongs to indexers; queries keep the base model's role/prefix. */
export function withEmbeddingPassageContext(
  provider: EmbeddingProvider,
  context: EmbeddingPassageContext,
): EmbeddingProvider {
  if (context === "body-v1") return provider;
  const current = embeddingPassageContext(provider.descriptor.inputStrategy);
  if (current === context) return provider;
  if (current !== "body-v1")
    throw new EmbeddingProviderUnavailableError(
      "The embedding provider already applies a different passage context",
    );
  const configurationHash = createHash("sha256")
    .update(
      JSON.stringify([
        context,
        configurationHashForEmbeddingDescriptor(provider.descriptor),
      ]),
    )
    .digest("hex");
  return {
    descriptor: {
      ...provider.descriptor,
      inputStrategy: `${provider.descriptor.inputStrategy}${embeddingPassageContextSuffix(context)}`,
      configurationHash,
    },
    embed: (texts, request) => provider.embed(texts, request),
  };
}

function configuredPassageContext(
  env: EmbeddingProviderEnvironment,
): EmbeddingPassageContext {
  const value = env.AKP_EMBEDDING_PASSAGE_CONTEXT?.trim() || "body-v1";
  if (!(EMBEDDING_PASSAGE_CONTEXTS as readonly string[]).includes(value)) {
    throw new EmbeddingProviderUnavailableError(
      "AKP_EMBEDDING_PASSAGE_CONTEXT is unsupported",
    );
  }
  return value as EmbeddingPassageContext;
}

function descriptorDifference(
  expected: EmbeddingDescriptor,
  actual: EmbeddingDescriptor,
): string | null {
  const fields: Array<keyof Omit<EmbeddingDescriptor, "runtime">> = [
    "provider",
    "model",
    "modelRevision",
    "dimensions",
    "normalization",
    "inputStrategy",
    "configurationVersion",
  ];
  for (const field of fields) {
    if (expected[field] !== actual[field]) return String(field);
  }
  if (
    expected.configurationHash &&
    expected.configurationHash !==
      configurationHashForEmbeddingDescriptor(actual)
  ) {
    return "configurationHash";
  }
  return serializeEmbeddingRuntime(expected.runtime) ===
    serializeEmbeddingRuntime(actual.runtime)
    ? null
    : "runtime";
}

export function assertEmbeddingDescriptorCompatible(
  expected: EmbeddingDescriptor,
  actual: EmbeddingDescriptor,
): void {
  const difference = descriptorDifference(expected, actual);
  if (difference) {
    throw new EmbeddingProviderUnavailableError(
      `Configured embedding provider does not match active generation field: ${difference}`,
    );
  }
}

function positiveInteger(
  value: string | undefined,
  name: string,
  fallback?: number,
): number {
  if (value === undefined && fallback !== undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new EmbeddingProviderUnavailableError(
      `${name} must be a positive integer`,
    );
  }
  return parsed;
}

function nonNegativeInteger(
  value: string | undefined,
  name: string,
  fallback?: number,
): number {
  if (value === undefined && fallback !== undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new EmbeddingProviderUnavailableError(
      `${name} must be a non-negative integer`,
    );
  }
  return parsed;
}

function configuredOpenAIProvider(
  env: EmbeddingProviderEnvironment,
  expected?: ActiveEmbeddingGenerationDescriptor,
): OpenAICompatibleEmbeddingAdapter {
  const baseUrl = env.AKP_EMBEDDING_BASE_URL?.trim();
  if (!baseUrl) {
    throw new EmbeddingProviderUnavailableError(
      "AKP_EMBEDDING_BASE_URL is required for an OpenAI-compatible generation",
    );
  }
  const model = expected?.model ?? env.AKP_EMBEDDING_MODEL?.trim();
  if (!model) {
    throw new EmbeddingProviderUnavailableError(
      "AKP_EMBEDDING_MODEL is required for an OpenAI-compatible generation",
    );
  }
  const dimensions =
    expected?.dimensions ??
    positiveInteger(env.AKP_EMBEDDING_DIMENSIONS, "AKP_EMBEDDING_DIMENSIONS");
  const inputStrategy = (expected?.inputStrategy ??
    env.AKP_EMBEDDING_INPUT_STRATEGY ??
    "none") as OpenAICompatibleInputStrategy;
  if (
    inputStrategy !== "none" &&
    inputStrategy !== "e5-query-passage-prefix-v1"
  ) {
    throw new EmbeddingProviderUnavailableError(
      "AKP_EMBEDDING_INPUT_STRATEGY is unsupported",
    );
  }
  const configurationVersion =
    expected?.configurationVersion ??
    env.AKP_EMBEDDING_CONFIGURATION_VERSION?.trim();
  return new OpenAICompatibleEmbeddingAdapter({
    baseUrl,
    model,
    dimensions,
    modelRevision:
      expected?.modelRevision ??
      env.AKP_EMBEDDING_MODEL_REVISION?.trim() ??
      "unversioned",
    normalization:
      expected?.normalization ??
      env.AKP_EMBEDDING_NORMALIZATION?.trim() ??
      "provider-defined",
    inputStrategy,
    ...(configurationVersion ? { configurationVersion } : {}),
    ...(env.AKP_EMBEDDING_API_KEY ? { apiKey: env.AKP_EMBEDDING_API_KEY } : {}),
    timeoutMs: positiveInteger(
      env.AKP_EMBEDDING_TIMEOUT_MS,
      "AKP_EMBEDDING_TIMEOUT_MS",
      30_000,
    ),
    maxBatchSize: positiveInteger(
      env.AKP_EMBEDDING_MAX_BATCH_SIZE,
      "AKP_EMBEDDING_MAX_BATCH_SIZE",
      64,
    ),
    maxRetries: nonNegativeInteger(
      env.AKP_EMBEDDING_MAX_RETRIES,
      "AKP_EMBEDDING_MAX_RETRIES",
      2,
    ),
  });
}

/** Loopback Ollama endpoints a knowledge base may choose for embeddings. */
export const LOCAL_EMBEDDING_BASE_URLS = [
  "http://127.0.0.1:11434",
  "http://127.0.0.1:11439",
] as const;
const OLLAMA_CONFIGURATION_PREFIX = "ollama-local-v1@";

export interface VaultOllamaEmbeddingChoice {
  model: string;
  modelDigest: string;
  baseUrl: string;
  dimensions: number;
}

/**
 * A knowledge base's chosen local Ollama embedding model. The endpoint is
 * part of the generation's configuration version, so the index records which
 * server and model produced its vectors and queries can reach the same one.
 */
export function createOllamaEmbeddingProvider(
  choice: VaultOllamaEmbeddingChoice,
  env: EmbeddingProviderEnvironment = process.env,
): OpenAICompatibleEmbeddingAdapter {
  if (
    !(LOCAL_EMBEDDING_BASE_URLS as readonly string[]).includes(choice.baseUrl)
  )
    throw new EmbeddingProviderUnavailableError(
      "Ollama embedding models must be served on a loopback endpoint",
    );
  return new OpenAICompatibleEmbeddingAdapter({
    baseUrl: choice.baseUrl,
    model: choice.model,
    modelRevision: choice.modelDigest,
    dimensions: choice.dimensions,
    normalization: "l2",
    inputStrategy: "none",
    configurationVersion: `${OLLAMA_CONFIGURATION_PREFIX}${choice.baseUrl}`,
    timeoutMs: positiveInteger(
      env.AKP_EMBEDDING_TIMEOUT_MS,
      "AKP_EMBEDDING_TIMEOUT_MS",
      30_000,
    ),
    maxBatchSize: positiveInteger(
      env.AKP_EMBEDDING_MAX_BATCH_SIZE,
      "AKP_EMBEDDING_MAX_BATCH_SIZE",
      64,
    ),
    maxRetries: nonNegativeInteger(
      env.AKP_EMBEDDING_MAX_RETRIES,
      "AKP_EMBEDDING_MAX_RETRIES",
      2,
    ),
  });
}

export type IncludedEmbeddingModel = keyof typeof INCLUDED_EMBEDDING_MODELS;

/** One of the models of meaning that run inside AKP, without any service. */
export function createIncludedEmbeddingProvider(
  model: IncludedEmbeddingModel,
  env: EmbeddingProviderEnvironment = process.env,
): LocalSemanticEmbeddingAdapter {
  return new LocalSemanticEmbeddingAdapter({
    model: INCLUDED_EMBEDDING_MODELS[model],
    ...(env.AKP_MODEL_CACHE_DIR ? { cacheDir: env.AKP_MODEL_CACHE_DIR } : {}),
    localFilesOnly: env.AKP_LOCAL_FILES_ONLY === "1",
    maxBatchSize: positiveInteger(
      env.AKP_EMBEDDING_MAX_BATCH_SIZE,
      "AKP_EMBEDDING_MAX_BATCH_SIZE",
      16,
    ),
  });
}

/**
 * Resolve the explicitly selected indexing provider. There is deliberately no
 * production default: an unset provider means that vector generation is not
 * requested. The deterministic provider requires an explicit test-only opt-in.
 */
export function createConfiguredEmbeddingProvider(
  env: EmbeddingProviderEnvironment = process.env,
): EmbeddingProvider | null {
  const kind = env.AKP_EMBEDDING_PROVIDER?.trim() as
    ConfiguredEmbeddingProviderKind | undefined;
  if (!kind) return null;
  const context = configuredPassageContext(env);
  if (kind === "local-multilingual-e5" || kind === "local-bge-m3")
    return withEmbeddingPassageContext(
      createIncludedEmbeddingProvider(
        kind === "local-bge-m3" ? "bge-m3" : "multilingual-e5-small",
        env,
      ),
      context,
    );
  if (kind === "openai-compatible")
    return withEmbeddingPassageContext(configuredOpenAIProvider(env), context);
  if (kind === "deterministic-test") {
    if (
      env.NODE_ENV === "production" ||
      (env.NODE_ENV !== "test" &&
        env.AKP_ALLOW_DETERMINISTIC_EMBEDDINGS !== "true")
    ) {
      throw new EmbeddingProviderUnavailableError(
        "Deterministic embeddings are unavailable in production and require an explicit test/benchmark opt-in",
      );
    }
    return withEmbeddingPassageContext(
      new DeterministicEmbeddingAdapter(),
      context,
    );
  }
  throw new EmbeddingProviderUnavailableError(
    `Unsupported AKP_EMBEDDING_PROVIDER: ${String(kind)}`,
  );
}

/** Whether a hosted service with a key of the base made an index. */
export const madeByService = (generation: {
  configurationVersion: string;
}): boolean => generation.configurationVersion.startsWith(SERVICE_INDEX_PREFIX);

/**
 * Resolve the exact provider/configuration recorded by an active generation.
 * One of a hosted service needs `callService`, which has the key of the base:
 * without it the provider is only described and refuses to embed.
 */
export function createEmbeddingProviderForGeneration(
  generation: ActiveEmbeddingGenerationDescriptor,
  env: EmbeddingProviderEnvironment = process.env,
  callService: ServiceCall = () =>
    Promise.reject(
      new EmbeddingProviderUnavailableError(
        "The key of the service of this index was not given",
      ),
    ),
): EmbeddingProvider {
  let provider: EmbeddingProvider;
  const included = (
    Object.keys(INCLUDED_EMBEDDING_MODELS) as IncludedEmbeddingModel[]
  ).find(
    (name) =>
      INCLUDED_EMBEDDING_MODELS[name].provider === generation.provider &&
      INCLUDED_EMBEDDING_MODELS[name].model === generation.model,
  );
  if (included) {
    provider = createIncludedEmbeddingProvider(included, env);
  } else if (
    generation.provider === "openai-compatible-http" &&
    generation.configurationVersion.startsWith(OLLAMA_CONFIGURATION_PREFIX)
  ) {
    // A knowledge base's own Ollama choice: the index names its endpoint.
    provider = createOllamaEmbeddingProvider(
      {
        model: generation.model,
        modelDigest: generation.modelRevision,
        baseUrl: generation.configurationVersion.slice(
          OLLAMA_CONFIGURATION_PREFIX.length,
        ),
        dimensions: generation.dimensions,
      },
      env,
    );
  } else if (
    generation.provider === "openai-compatible-http" &&
    madeByService(generation)
  ) {
    provider = serviceEmbeddingProvider(
      {
        model: generation.model,
        baseUrl: generation.configurationVersion.slice(
          SERVICE_INDEX_PREFIX.length,
        ),
        dimensions: generation.dimensions,
      },
      callService,
      // Somebody is waiting for the search.
      { timeoutMs: 10_000, maxRetries: 0 },
    );
  } else if (generation.provider === "openai-compatible-http") {
    provider = configuredOpenAIProvider(env, {
      ...generation,
      inputStrategy: baseEmbeddingInputStrategy(generation.inputStrategy),
    });
  } else if (generation.provider === "local-deterministic") {
    if (
      env.NODE_ENV === "production" ||
      (env.NODE_ENV !== "test" &&
        env.AKP_ALLOW_DETERMINISTIC_EMBEDDINGS !== "true")
    ) {
      throw new EmbeddingProviderUnavailableError(
        "The active deterministic generation is unavailable in production and is reserved for tests/benchmarks",
      );
    }
    provider = new DeterministicEmbeddingAdapter();
  } else {
    throw new EmbeddingProviderUnavailableError(
      `No embedding provider is registered for ${generation.provider}`,
    );
  }
  provider = withEmbeddingPassageContext(
    provider,
    embeddingPassageContext(generation.inputStrategy),
  );
  assertEmbeddingDescriptorCompatible(generation, provider.descriptor);
  return provider;
}

/**
 * Reuses one provider per embedding configuration, so a local model is loaded
 * once per process instead of once per query. The key is the model and
 * preprocessing configuration only: generations and corpus revisions that
 * share it embed queries identically. Failed resolutions are not cached, and
 * the least recently used configuration is dropped beyond `maxEntries`.
 */
export function cachedEmbeddingProviderResolver(
  resolve: EmbeddingProviderResolver = createEmbeddingProviderForGeneration,
  maxEntries = 4,
): EmbeddingProviderResolver {
  const cache = new Map<string, Promise<EmbeddingProvider>>();
  return (generation) => {
    const key = JSON.stringify(
      canonicalize({
        provider: generation.provider,
        model: generation.model,
        modelRevision: generation.modelRevision,
        dimensions: generation.dimensions,
        normalization: generation.normalization,
        inputStrategy: generation.inputStrategy,
        configurationVersion: generation.configurationVersion,
        configurationHash: generation.configurationHash ?? null,
      }),
    );
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      cache.set(key, cached);
      return cached;
    }
    const pending = Promise.resolve().then(() => resolve(generation));
    cache.set(key, pending);
    pending.catch(() => {
      if (cache.get(key) === pending) cache.delete(key);
    });
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return pending;
  };
}

/** Process-wide resolver behind the default QueryEmbeddingService. */
export const sharedEmbeddingProviderResolver =
  cachedEmbeddingProviderResolver();

/** Embeds queries with the exact provider and preprocessing of a generation. */
export class QueryEmbeddingService {
  constructor(
    private readonly resolveProvider: EmbeddingProviderResolver = sharedEmbeddingProviderResolver,
  ) {}

  async embedQuery(
    query: string,
    generation: ActiveEmbeddingGenerationDescriptor,
    signal?: AbortSignal,
  ): Promise<number[]> {
    if (!query.trim()) throw new Error("EMBEDDING_QUERY_REQUIRED");
    const provider = await this.resolveProvider(generation);
    assertEmbeddingDescriptorCompatible(generation, provider.descriptor);
    const vectors = await provider.embed([query], {
      role: "query",
      ...(signal ? { signal } : {}),
    });
    const vector = vectors[0];
    if (!vector || vector.length !== generation.dimensions) {
      throw new Error("EMBEDDING_QUERY_DIMENSION_MISMATCH");
    }
    if (vector.some((value) => !Number.isFinite(value))) {
      throw new Error("EMBEDDING_QUERY_VECTOR_INVALID");
    }
    if (generation.normalization.toLowerCase() === "l2") {
      const norm = Math.hypot(...vector);
      if (!Number.isFinite(norm) || Math.abs(norm - 1) > 1e-4) {
        throw new Error("EMBEDDING_QUERY_NORMALIZATION_MISMATCH");
      }
    }
    return vector;
  }

  /**
   * Passage vectors for text that is not in the index (for example a
   * document's text at an earlier revision), from the same provider and with
   * the same checks as a query vector.
   */
  async embedPassages(
    passages: readonly string[],
    generation: ActiveEmbeddingGenerationDescriptor,
    signal?: AbortSignal,
  ): Promise<number[][]> {
    if (!passages.length) return [];
    const provider = await this.resolveProvider(generation);
    assertEmbeddingDescriptorCompatible(generation, provider.descriptor);
    const vectors = await provider.embed(passages, {
      role: "passage",
      ...(signal ? { signal } : {}),
    });
    if (
      vectors.length !== passages.length ||
      vectors.some(
        (vector) =>
          vector.length !== generation.dimensions ||
          vector.some((value) => !Number.isFinite(value)),
      )
    )
      throw new Error("EMBEDDING_PASSAGE_VECTOR_INVALID");
    return vectors;
  }
}
