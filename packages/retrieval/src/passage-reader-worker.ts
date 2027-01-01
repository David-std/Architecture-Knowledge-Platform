import { parentPort, workerData } from "node:worker_threads";
import { answerMargin } from "./passage-reader-margin.js";
import { inBatches } from "./pair-batches.js";
import { modelSession } from "./model-threads.js";

const BATCH = 5;
const MOST_TOKENS = 320;

const { model, revision, dtype, localFilesOnly, cacheDir } = workerData as {
  model: string;
  revision: string;
  dtype: "fp32";
  localFilesOnly: boolean;
  cacheDir?: string;
};

async function load() {
  const { AutoModelForQuestionAnswering, AutoTokenizer } =
    await import("@huggingface/transformers");
  const options = {
    revision,
    local_files_only: localFilesOnly,
    ...(cacheDir === undefined ? {} : { cache_dir: cacheDir }),
  };
  return {
    tokenizer: await AutoTokenizer.from_pretrained(model, options),
    reader: await AutoModelForQuestionAnswering.from_pretrained(model, {
      ...options,
      dtype,
      device: "cpu",
      session_options: modelSession(),
    }),
  };
}

let loading: ReturnType<typeof load> | undefined;

async function read(question: string, passages: readonly string[]) {
  loading ??= load().catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  const { tokenizer, reader } = await loading;
  return inBatches(passages, BATCH, async (batch) => {
    const inputs = tokenizer(
      batch.map(() => question),
      {
        text_pair: [...batch],
        padding: true,
        truncation: true,
        max_length: MOST_TOKENS,
      },
    );
    const output = (await reader(inputs)) as {
      start_logits: { data: Float32Array };
      end_logits: { data: Float32Array };
    };
    const length = Number(inputs.input_ids.dims[1]);
    const ids = Array.from(
      inputs.input_ids.data as ArrayLike<bigint | number>,
      Number,
    );
    return batch.map((_, row) => {
      const at = row * length;
      return answerMargin({
        inputIds: ids.slice(at, at + length),
        startLogits: output.start_logits.data.slice(at, at + length),
        endLogits: output.end_logits.data.slice(at, at + length),
        separatorTokenId: Number(tokenizer.sep_token_id),
      });
    });
  });
}

parentPort!.on(
  "message",
  ({
    id,
    question,
    passages,
  }: {
    id: number;
    question: string;
    passages: string[];
  }) => {
    void read(question, passages).then(
      (result) => parentPort!.postMessage({ id, result }),
      (error: unknown) =>
        parentPort!.postMessage({
          id,
          error: error instanceof Error ? error.message : String(error),
        }),
    );
  },
);
