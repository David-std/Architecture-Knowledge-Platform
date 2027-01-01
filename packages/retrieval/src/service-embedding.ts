import { createHash } from "node:crypto";
import {
  EMBEDDING_SERVICES,
  SERVICE_EMBEDDING_DIMENSIONS,
  SERVICE_INDEX_PREFIX,
  withoutTrailingSlash,
} from "@akp/contracts";
import type { EmbeddingProvider, EmbeddingInputRole } from "./embeddings.js";
import {
  OpenAICompatibleEmbeddingAdapter,
  OpenAICompatibleEmbeddingError,
} from "./openai-compatible-embedding.js";
import {
  ServiceCallError,
  withoutHalfLetter,
  withoutRedirects,
  type ServiceCall,
} from "./service-call.js";

export interface ServiceEmbeddingChoice {
  model: string;
  baseUrl: string;
  dimensions: number;
}

/** What every service takes of a text; what goes after is left out. */
const MOST_CHARACTERS = 8_000;
/** What goes in one request, below the limit of all of them. */
const MOST_TEXTS = 64;
const MOST_CHARACTERS_AT_ONCE = 100_000;

function batchesOf(texts: readonly string[]): string[][] {
  const batches: string[][] = [];
  let size = 0;
  for (const text of texts) {
    const last = batches.at(-1);
    if (
      last &&
      last.length < MOST_TEXTS &&
      size + text.length <= MOST_CHARACTERS_AT_ONCE
    ) {
      last.push(text);
      size += text.length;
    } else {
      batches.push([text]);
      size = text.length;
    }
  }
  return batches;
}

function codeOf(error: unknown): string {
  if (!(error instanceof OpenAICompatibleEmbeddingError)) return "MODEL_FAILED";
  if (error.status !== null) return `MODEL_PROVIDER_${error.status}`;
  if (error.code === "TIMEOUT") return "MODEL_TIMEOUT";
  return error.code === "NETWORK_ERROR"
    ? "MODEL_UNREACHABLE"
    : "MODEL_ANSWER_NOT_VALID";
}

/** How a model is asked for vectors: the parts that change what they mean. */
function shapeOf(choice: ServiceEmbeddingChoice) {
  const baseUrl = withoutTrailingSlash(choice.baseUrl);
  const service = EMBEDDING_SERVICES.find((each) => each.baseUrl === baseUrl);
  const size = service?.sizeField
    ? { [service.sizeField]: choice.dimensions }
    : {};
  return {
    baseUrl,
    sized: !!service?.sizeField,
    fields: {
      query: { ...service?.roleFields?.query, ...size },
      passage: { ...service?.roleFields?.passage, ...size },
    },
    prefixes: service?.rolePrefixes?.[choice.model] ?? {
      query: "",
      passage: "",
    },
  };
}

function adapterFor(
  choice: ServiceEmbeddingChoice,
  options: ServiceEmbeddingOptions,
  apiKey?: string,
) {
  const { baseUrl, fields } = shapeOf(choice);
  return new OpenAICompatibleEmbeddingAdapter({
    baseUrl: `${baseUrl}/embeddings`,
    model: choice.model,
    dimensions: choice.dimensions,
    normalization: "l2",
    normalizeVectors: true,
    anyModelName: true,
    roleFields: fields,
    configurationVersion: `${SERVICE_INDEX_PREFIX}${baseUrl}`,
    maxBatchSize: MOST_TEXTS,
    ...(options.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.timeoutMs }),
    ...(options.maxRetries === undefined
      ? {}
      : { maxRetries: options.maxRetries }),
    ...(apiKey ? { apiKey } : {}),
    fetch: withoutRedirects(options.fetch ?? globalThis.fetch),
  });
}

export interface ServiceEmbeddingOptions {
  timeoutMs?: number;
  maxRetries?: number;
  fetch?: typeof fetch;
}

/** The vectors of a hosted service, each request made through `call`. */
export function serviceEmbeddingProvider(
  choice: ServiceEmbeddingChoice,
  call: ServiceCall,
  options: ServiceEmbeddingOptions = {},
): EmbeddingProvider {
  const { fields, prefixes } = shapeOf(choice);
  const { descriptor } = adapterFor(choice, options);
  return {
    descriptor: {
      ...descriptor,
      // Asked in another way, the same model gives other vectors.
      configurationHash: createHash("sha256")
        .update(
          JSON.stringify([
            descriptor.configurationHash,
            fields,
            prefixes,
            MOST_CHARACTERS,
          ]),
        )
        .digest("hex"),
    },
    async embed(texts, request) {
      const { role = "passage", signal } =
        typeof request === "string"
          ? { role: request as EmbeddingInputRole }
          : (request ?? {});
      const vectors: number[][] = [];
      for (const batch of batchesOf(
        texts.map((text) =>
          withoutHalfLetter((prefixes[role] + text).slice(0, MOST_CHARACTERS)),
        ),
      ))
        vectors.push(
          ...(await call((apiKey) =>
            adapterFor(choice, options, apiKey)
              .embed(batch, { role, ...(signal ? { signal } : {}) })
              .catch((error: unknown) => {
                throw new ServiceCallError(codeOf(error));
              }),
          )),
        );
      return vectors;
    },
  };
}

/**
 * Asks a model for the vectors of two words, before a base is given to it:
 * whether the key and the model exist, whether it takes several texts at once
 * and how long its vectors are. Nothing of what is known here is sent.
 */
export async function trySearchEmbedding(
  choice: Omit<ServiceEmbeddingChoice, "dimensions"> & { dimensions?: number },
  apiKey: string,
  options: ServiceEmbeddingOptions = {},
): Promise<number> {
  const asked = {
    ...choice,
    dimensions: choice.dimensions ?? SERVICE_EMBEDDING_DIMENSIONS,
  };
  try {
    await adapterFor(
      asked,
      { timeoutMs: 15_000, maxRetries: 0, ...options },
      apiKey,
    ).embed(["one", "two"], "passage");
    return asked.dimensions;
  } catch (error) {
    // Without a way to ask for a size, it is the one that it gives.
    const actual =
      error instanceof OpenAICompatibleEmbeddingError &&
      error.code === "DIMENSION_MISMATCH"
        ? error.details?.actualDimensions
        : undefined;
    if (actual && actual <= 2000 && !shapeOf(asked).sized) return actual;
    throw new ServiceCallError(
      actual ? "EMBEDDING_MODEL_DIMENSIONS_MISMATCH" : codeOf(error),
    );
  }
}
