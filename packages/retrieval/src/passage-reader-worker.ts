import { parentPort, workerData } from "node:worker_threads";
import { answerMargin } from "./passage-reader-margin.js";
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
  // Alike in length together, so that little is spent on padding.
  const order = passages
    .map((passage, index) => ({ passage, index }))
    .sort((left, right) => left.passage.length - right.passage.length);
  const margins = new Array<number>(passages.length);
  for (let from = 0; from < order.length; from += BATCH) {
    const batch = order.slice(from, from + BATCH);
    const inputs = tokenizer(
      batch.map(() => question),
      {
        text_pair: batch.map(({ passage }) => passage),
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
    batch.forEach(({ index }, row) => {
      const at = row * length;
      margins[index] = answerMargin({
        inputIds: ids.slice(at, at + length),
        startLogits: output.start_logits.data.slice(at, at + length),
        endLogits: output.end_logits.data.slice(at, at + length),
        separatorTokenId: Number(tokenizer.sep_token_id),
      });
    });
  }
  return margins;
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
      (margins) => parentPort!.postMessage({ id, margins }),
      (error: unknown) =>
        parentPort!.postMessage({
          id,
          error: error instanceof Error ? error.message : String(error),
        }),
    );
  },
);
