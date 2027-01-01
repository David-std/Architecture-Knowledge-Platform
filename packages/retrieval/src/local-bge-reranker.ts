import { resolveLocalSemanticCacheDir } from "./local-semantic-embedding.js";
import { ModelThread } from "./model-thread.js";
import { PassageReadings } from "./passage-reader.js";

export const MULTILINGUAL_BGE_RERANKER_MODEL =
  "onnx-community/bge-reranker-v2-m3-ONNX";
export const MULTILINGUAL_BGE_RERANKER_REVISION =
  "6f5ff65298512715a1e669753bc754d2bc8f367b";

export interface LocalBgeCrossEncoderDescriptor {
  readonly model: typeof MULTILINGUAL_BGE_RERANKER_MODEL;
  readonly revision: typeof MULTILINGUAL_BGE_RERANKER_REVISION;
  readonly runtime: "@huggingface/transformers";
  readonly task: "query-passage-cross-encoder-reranking";
  readonly device: "cpu";
  readonly dtype: "int8";
  readonly subfolder: "onnx";
  readonly modelFileName: "model";
  readonly maxTokens: 512;
}

export const LOCAL_MULTILINGUAL_BGE_RERANKER_DESCRIPTOR: LocalBgeCrossEncoderDescriptor =
  Object.freeze({
    model: MULTILINGUAL_BGE_RERANKER_MODEL,
    revision: MULTILINGUAL_BGE_RERANKER_REVISION,
    runtime: "@huggingface/transformers",
    task: "query-passage-cross-encoder-reranking",
    device: "cpu",
    dtype: "int8",
    subfolder: "onnx",
    modelFileName: "model",
    maxTokens: 512,
  });

export interface LocalBgeCrossEncoderRuntime {
  /** One for each passage, in their order. */
  scoreLogits(query: string, passages: readonly string[]): Promise<number[]>;
  readonly dispose?: () => Promise<void> | void;
}

export interface LocalBgeCrossEncoderRuntimeLoadOptions {
  readonly model: typeof MULTILINGUAL_BGE_RERANKER_MODEL;
  readonly revision: typeof MULTILINGUAL_BGE_RERANKER_REVISION;
  readonly cacheDir?: string;
  readonly localFilesOnly: boolean;
}

export type LocalBgeCrossEncoderRuntimeFactory = (
  options: LocalBgeCrossEncoderRuntimeLoadOptions,
) => Promise<LocalBgeCrossEncoderRuntime>;

export interface LocalBgeCrossEncoderRerankerOptions {
  readonly cacheDir?: string;
  readonly localFilesOnly?: boolean;
  readonly runtimeFactory?: LocalBgeCrossEncoderRuntimeFactory;
}

function nonEmpty(value: string, name: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${name} must be a non-empty string`);
  return trimmed;
}

function sigmoid(value: number): number {
  if (!Number.isFinite(value)) {
    throw new Error("LOCAL_BGE_RERANKER_LOGIT_INVALID");
  }
  if (value >= 0) {
    const exp = Math.exp(-value);
    return 1 / (1 + exp);
  }
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

/** Long enough for a hundred passages on a slow computer. */
const TIMEOUT_MS = 60_000;

const inItsThread: LocalBgeCrossEncoderRuntimeFactory = async (options) => {
  const thread = new ModelThread<
    { query: string; passages: readonly string[] },
    number[]
  >({
    name: "LOCAL_BGE_RERANKER",
    file: new URL("./local-bge-reranker-worker.js", import.meta.url),
    timeoutMs: TIMEOUT_MS,
    data: { ...LOCAL_MULTILINGUAL_BGE_RERANKER_DESCRIPTOR, ...options },
  });
  return {
    scoreLogits: (query, passages) => thread.ask({ query, passages }),
    dispose: () => thread.dispose(),
  };
};

/**
 * Pinned local multilingual cross-encoder scorer.
 *
 * This adapter only produces relevance scores. It does not authorize a
 * candidate, establish evidence support, or change retrieval defaults.
 */
export class LocalBgeCrossEncoderReranker {
  readonly descriptor = LOCAL_MULTILINGUAL_BGE_RERANKER_DESCRIPTOR;

  private readonly cacheDir: string | undefined;
  private readonly localFilesOnly: boolean;
  private readonly runtimeFactory: LocalBgeCrossEncoderRuntimeFactory;
  private readonly scored = new PassageReadings(async (query, passages) =>
    (await (await this.getRuntime()).scoreLogits(query, passages)).map(sigmoid),
  );
  private runtimePromise: Promise<LocalBgeCrossEncoderRuntime> | undefined;

  constructor(options: LocalBgeCrossEncoderRerankerOptions = {}) {
    this.cacheDir = resolveLocalSemanticCacheDir(options.cacheDir);
    this.localFilesOnly = options.localFilesOnly ?? false;
    this.runtimeFactory = options.runtimeFactory ?? inItsThread;
  }

  async load(): Promise<void> {
    await this.score("warm-up", "warm-up");
  }

  async score(query: string, passage: string): Promise<number> {
    return (await this.scoreMany(query, [passage]))[0]!;
  }

  /** Search and Context ask for the same at the same time: scored once. */
  async scoreMany(
    query: string,
    passages: readonly string[],
  ): Promise<number[]> {
    if (passages.length === 0) return [];
    return this.scored.read(
      nonEmpty(query, "BGE reranker query"),
      passages.map((passage) => nonEmpty(passage, "BGE reranker passage")),
    );
  }

  async dispose(): Promise<void> {
    if (!this.runtimePromise) return;
    const runtime = await this.runtimePromise;
    await runtime.dispose?.();
    this.runtimePromise = undefined;
  }

  private getRuntime(): Promise<LocalBgeCrossEncoderRuntime> {
    this.runtimePromise ??= this.runtimeFactory({
      model: MULTILINGUAL_BGE_RERANKER_MODEL,
      revision: MULTILINGUAL_BGE_RERANKER_REVISION,
      ...(this.cacheDir === undefined ? {} : { cacheDir: this.cacheDir }),
      localFilesOnly: this.localFilesOnly,
    });
    return this.runtimePromise;
  }
}
