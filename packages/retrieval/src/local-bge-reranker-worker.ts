import { parentPort, workerData } from "node:worker_threads";
import type {
  LocalBgeCrossEncoderDescriptor,
  LocalBgeCrossEncoderRuntimeLoadOptions,
} from "./local-bge-reranker.js";
import { modelSession } from "./model-threads.js";
import { inBatches } from "./pair-batches.js";

const BATCH = 8;

const settings = workerData as LocalBgeCrossEncoderDescriptor &
  LocalBgeCrossEncoderRuntimeLoadOptions;

async function load() {
  const { AutoModelForSequenceClassification, AutoTokenizer } =
    await import("@huggingface/transformers");
  const options = {
    revision: settings.revision,
    local_files_only: settings.localFilesOnly,
    ...(settings.cacheDir === undefined
      ? {}
      : { cache_dir: settings.cacheDir }),
  };
  return {
    tokenizer: await AutoTokenizer.from_pretrained(settings.model, options),
    model: await AutoModelForSequenceClassification.from_pretrained(
      settings.model,
      {
        ...options,
        subfolder: settings.subfolder,
        model_file_name: settings.modelFileName,
        dtype: settings.dtype,
        device: settings.device,
        session_options: modelSession(),
      },
    ),
  };
}

let loading: ReturnType<typeof load> | undefined;

async function score(query: string, passages: readonly string[]) {
  loading ??= load().catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  const { tokenizer, model } = await loading;
  return inBatches(passages, BATCH, async (batch) => {
    const output = (await model(
      tokenizer(
        batch.map(() => query),
        {
          text_pair: [...batch],
          padding: true,
          truncation: true,
          max_length: settings.maxTokens,
        },
      ),
    )) as { logits: { data: ArrayLike<number> } };
    return Array.from(output.logits.data, Number);
  });
}

parentPort!.on(
  "message",
  (asked: { id: number; query: string; passages: string[] }) => {
    void score(asked.query, asked.passages).then(
      (result) => parentPort!.postMessage({ id: asked.id, result }),
      (error: unknown) =>
        parentPort!.postMessage({
          id: asked.id,
          error: error instanceof Error ? error.message : String(error),
        }),
    );
  },
);
