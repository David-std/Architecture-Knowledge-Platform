import { parentPort, workerData } from "node:worker_threads";
import { modelSession } from "./model-threads.js";

const { localFilesOnly, cacheDir } = workerData as {
  localFilesOnly: boolean;
  cacheDir?: string;
};

type Translate = (
  text: string,
  options: { max_new_tokens: number },
) => Promise<Array<{ translation_text: string }>>;

/** Each model is loaded the first time its way is asked for. */
const loaded = new Map<string, Promise<Translate>>();

function load(model: string, revision: string): Promise<Translate> {
  const known = loaded.get(model);
  if (known) return known;
  const loading = (async () => {
    const { pipeline } = await import("@huggingface/transformers");
    return (await pipeline("translation", model, {
      revision,
      dtype: "q8",
      device: "cpu",
      local_files_only: localFilesOnly,
      session_options: modelSession(),
      ...(cacheDir === undefined ? {} : { cache_dir: cacheDir }),
    })) as unknown as Translate;
  })();
  loaded.set(model, loading);
  loading.catch(() => loaded.delete(model));
  return loading;
}

parentPort!.on(
  "message",
  ({
    id,
    text,
    model,
    revision,
  }: {
    id: number;
    text: string;
    model: string;
    revision: string;
  }) => {
    void load(model, revision)
      .then((translate) => translate(text, { max_new_tokens: 200 }))
      .then(
        ([said]) =>
          parentPort!.postMessage({ id, text: said?.translation_text ?? "" }),
        (error: unknown) =>
          parentPort!.postMessage({
            id,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
  },
);
