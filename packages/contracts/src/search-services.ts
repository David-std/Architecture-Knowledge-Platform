import { z } from "zod";

/** The name of a model in a hosted service. */
export const HostedModelName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/u);
/** The address of a hosted service, without credentials, query or fragment. */
export const HostedBaseUrl = z
  .string()
  .max(512)
  .regex(/^https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/u);

/**
 * How a service that puts passages in order names its fields: most speak like
 * COMMON; TEI is what servers of one's own usually run.
 */
export const RerankFormat = z.enum(["COMMON", "VOYAGE", "TEI"]);
export type RerankFormat = z.infer<typeof RerankFormat>;

/** What to say to a service of embeddings besides the model and the texts. */
export interface EmbeddingService {
  name: string;
  baseUrl: string;
  /** The first one is what is recommended. */
  models: readonly string[];
  /** The field that asks for vectors of a size, where there is one. */
  sizeField?: string;
  /** What tells a question from a passage, in fields of its own. */
  roleFields?: Readonly<
    Record<"query" | "passage", Readonly<Record<string, string | boolean>>>
  >;
  /** The same written before the text, for the models that want it so. */
  rolePrefixes?: Readonly<
    Record<string, Readonly<Record<"query" | "passage", string>>>
  >;
}

export interface RerankService {
  name: string;
  baseUrl: string;
  /** The first one is what is recommended. */
  models: readonly string[];
  format: RerankFormat;
}

/**
 * The size asked for where a service lets one choose: all of them take it, and
 * the index of the database does not take the largest ones.
 */
export const SERVICE_EMBEDDING_DIMENSIONS = 1024;

/**
 * The services that make vectors like OpenAI does, at their official address.
 * The first one is what is recommended.
 */
export const EMBEDDING_SERVICES: readonly EmbeddingService[] = [
  {
    name: "Voyage",
    baseUrl: "https://api.voyageai.com/v1",
    models: ["voyage-4-large", "voyage-4", "voyage-4-lite"],
    sizeField: "output_dimension",
    roleFields: {
      query: { input_type: "query" },
      passage: { input_type: "document" },
    },
  },
  {
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    models: ["text-embedding-3-large", "text-embedding-3-small"],
    sizeField: "dimensions",
  },
  {
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: ["gemini-embedding-2", "gemini-embedding-001"],
    sizeField: "dimensions",
    rolePrefixes: {
      "gemini-embedding-2": {
        query: "task: search result | query: ",
        passage: "title: none | text: ",
      },
    },
  },
  {
    name: "Jina",
    baseUrl: "https://api.jina.ai/v1",
    models: ["jina-embeddings-v5-text-small"],
    sizeField: "dimensions",
    roleFields: {
      query: { task: "retrieval.query", truncate: true },
      passage: { task: "retrieval.passage", truncate: true },
    },
  },
  {
    name: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    models: ["mistral-embed"],
  },
  {
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    models: ["mongodb/voyage-4-large", "openai/text-embedding-3-large"],
    sizeField: "dimensions",
    roleFields: {
      query: { input_type: "search_query" },
      passage: { input_type: "search_document" },
    },
  },
];

/** The services that put passages in order, at their official address. */
export const RERANK_SERVICES: readonly RerankService[] = [
  {
    name: "Cohere",
    baseUrl: "https://api.cohere.com/v2",
    models: ["rerank-v5.0-pro", "rerank-v5.0-fast"],
    format: "COMMON",
  },
  {
    name: "Voyage",
    baseUrl: "https://api.voyageai.com/v1",
    models: ["rerank-3", "rerank-3-lite"],
    format: "VOYAGE",
  },
  {
    name: "Jina",
    baseUrl: "https://api.jina.ai/v1",
    models: ["jina-reranker-v3.5"],
    format: "COMMON",
  },
  {
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    models: ["cohere/rerank-5-pro", "mongodb/rerank-3"],
    format: "COMMON",
  },
];

/** A hosted model that puts the first results of a base in order. */
export const VaultRerankService = z
  .object({
    baseUrl: HostedBaseUrl,
    model: HostedModelName,
    /** Only for an address the deployment allows; a known one has its own. */
    format: RerankFormat.optional(),
  })
  .strict();
export type VaultRerankService = z.infer<typeof VaultRerankService>;

/** How an index says that a service made it, before the address of it. */
export const SERVICE_INDEX_PREFIX = "service-v1@";

/** The parts of a search that a base may give to a hosted service. */
export const SEARCH_TASKS = ["EMBEDDING", "RERANKER"] as const;
export type SearchTask = (typeof SEARCH_TASKS)[number];

export const withoutTrailingSlash = (url: string): string =>
  url.replace(/\/+$/u, "");

/**
 * Whether the key of a base may be sent to an address for a task: one of the
 * known services, or one of those that the deployment lists, separated by
 * commas, in AKP_EVIDENCE_READER_ALLOWED_ENDPOINTS. Compared whole.
 */
export function searchServiceAllowed(
  task: SearchTask,
  baseUrl: string,
  allowed: string | undefined,
): boolean {
  const known: readonly { baseUrl: string }[] =
    task === "EMBEDDING" ? EMBEDDING_SERVICES : RERANK_SERVICES;
  return [
    ...known.map((each) => each.baseUrl),
    ...(allowed ?? "").split(",").map((each) => each.trim()),
  ].some(
    (each) => withoutTrailingSlash(each) === withoutTrailingSlash(baseUrl),
  );
}
