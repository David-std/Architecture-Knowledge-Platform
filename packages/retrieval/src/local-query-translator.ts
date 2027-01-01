import { Worker } from "node:worker_threads";
import type { Dictionaries, KnownLanguage } from "./lexicon.js";
import { languageShares, loadDictionaries } from "./lexicon.js";
import { resolveLocalSemanticCacheDir } from "./local-semantic-embedding.js";
import type {
  QueryTransformationInput,
  QueryTransformationResult,
  QueryTransformerPort,
} from "./query-transform.js";
import { foldWord, wordsOf } from "./words.js";

/** OPUS-MT, one small model for each way: Apache-2.0, some 120 MB each. */
const MODELS: Readonly<
  Record<string, { model: string; revision: string } | undefined>
> = {
  "es-en": {
    model: "Xenova/opus-mt-es-en",
    revision: "eadfd7c658a9d8929ac3b8e996b68a68e2c7d480",
  },
  "en-es": {
    model: "Xenova/opus-mt-en-es",
    revision: "4b002a4c7edd54a7ced58877258b87f7efd3f892",
  },
};
/** A question; a pasted page is searched as it is. */
const LONGEST = 600;
const MOST_KEPT = 500;

/** `StartingWith`, `JPA`, `OAuth2`: a name whatever the language. */
const NAMED = /\p{L}\p{Lu}|\p{L}\d|\d\p{L}/u;

/**
 * What a question says already in the other language, as technical terms are
 * said: "un transaction script", "los bounded contexts". A small model loses
 * them or makes something else of them, and they are the words that find it.
 * Those that go together are one.
 */
export function termsAlreadyIn(
  text: string,
  from: KnownLanguage,
  to: KnownLanguage,
  dictionaries: Dictionaries,
): string[] {
  const terms: string[][] = [];
  let open = false;
  for (const part of text.split(/(\s+)/u)) {
    if (!part.trim()) continue;
    const surface = part.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, "");
    const word = foldWord(surface);
    const foreign =
      word.length > 1 &&
      (NAMED.test(surface) ||
        (dictionaries[to](word) && !dictionaries[from](word)));
    if (foreign && open) terms.at(-1)!.push(surface);
    else if (foreign) terms.push([surface]);
    // A comma or a full stop after it ends the term.
    open = foreign && part.endsWith(surface);
  }
  return [...new Set(terms.map((words) => words.join(" ")))];
}

/** The translation, with the terms of the question that it lost. */
export function withTerms(said: string, terms: readonly string[]): string {
  const has = new Set(wordsOf(said).map(({ word }) => word));
  const lost = terms.filter((term) =>
    wordsOf(term).some(({ word }) => !has.has(word)),
  );
  return lost.length ? `${said} (${lost.join(", ")})` : said;
}

interface WorkerReply {
  id: number;
  text?: string;
  error?: string;
}

/**
 * Says a question in the language of the documents, on this computer and off
 * the event loop. It only adds a way of looking for it: the question as it
 * was asked is always searched too, and decides what answers it.
 */
export class LocalQueryTranslator implements QueryTransformerPort {
  readonly id = "local-translation:opus-mt";
  readonly kind = "MULTI_QUERY" as const;
  private worker: Worker | undefined;
  private next = 0;
  private readonly waiting = new Map<
    number,
    { resolve: (text: string) => void; reject: (error: Error) => void }
  >();
  /** Search and Context ask for the same one at the same time. */
  private readonly kept = new Map<string, Promise<string>>();

  constructor(
    private readonly options: {
      cacheDir?: string;
      localFilesOnly?: boolean;
      timeoutMs?: number;
      /** Replaces the models, for tests. */
      translate?: (
        text: string,
        from: KnownLanguage,
        to: KnownLanguage,
      ) => Promise<string>;
    } = {},
  ) {}

  async transform(
    input: QueryTransformationInput,
  ): Promise<QueryTransformationResult> {
    const originalQuery = input.originalQuery.replace(/\s+/gu, " ").trim();
    const nothing = { transformerId: this.id, originalQuery, variants: [] };
    if (originalQuery.length > LONGEST) return nothing;
    const dictionaries = await loadDictionaries();
    const shares = languageShares(
      wordsOf(originalQuery).map(({ word }) => ({ word, count: 1 })),
      dictionaries,
    );
    if (shares.es === shares.en) return nothing;
    const from: KnownLanguage = shares.es > shares.en ? "es" : "en";
    const to: KnownLanguage = from === "es" ? "en" : "es";
    if (input.languages && !input.languages.includes(to)) return nothing;
    const said = (await this.once(originalQuery, from, to))
      .replace(/\s+/gu, " ")
      .trim();
    const query =
      said &&
      withTerms(said, termsAlreadyIn(originalQuery, from, to, dictionaries));
    return !query || query.toLowerCase() === originalQuery.toLowerCase()
      ? nothing
      : {
          ...nothing,
          variants: [
            {
              ordinal: 1,
              kind: this.kind,
              query,
              reason: `translation:${to}`,
            },
          ],
        };
  }

  async dispose(): Promise<void> {
    const worker = this.worker;
    this.worker = undefined;
    this.failAll(new Error("QUERY_TRANSLATOR_CLOSED"));
    await worker?.terminate();
  }

  private once(
    text: string,
    from: KnownLanguage,
    to: KnownLanguage,
  ): Promise<string> {
    const key = `${from}-${to}:${text}`;
    const known = this.kept.get(key);
    if (known) return known;
    const said = (this.options.translate ?? this.translate.bind(this))(
      text,
      from,
      to,
    );
    this.kept.set(key, said);
    said.catch(() => this.kept.delete(key));
    if (this.kept.size > MOST_KEPT)
      this.kept.delete(this.kept.keys().next().value!);
    return said;
  }

  private translate(
    text: string,
    from: KnownLanguage,
    to: KnownLanguage,
  ): Promise<string> {
    const id = (this.next += 1);
    const worker = this.start();
    return new Promise<string>((resolve, reject) => {
      // The first time the model is downloaded: the search does not wait.
      const timer = setTimeout(
        () => this.settle(id)?.reject(new Error("QUERY_TRANSLATION_TIMEOUT")),
        this.options.timeoutMs ?? 5_000,
      );
      this.waiting.set(id, {
        resolve: (said) => {
          clearTimeout(timer);
          resolve(said);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      worker.postMessage({ id, text, ...MODELS[`${from}-${to}`]! });
    });
  }

  private settle(id: number) {
    const one = this.waiting.get(id);
    this.waiting.delete(id);
    return one;
  }

  private failAll(error: Error): void {
    for (const id of [...this.waiting.keys()]) this.settle(id)?.reject(error);
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    const cacheDir = resolveLocalSemanticCacheDir(this.options.cacheDir);
    const worker = new Worker(
      new URL("./local-query-translator-worker.js", import.meta.url),
      {
        workerData: {
          localFilesOnly: this.options.localFilesOnly ?? false,
          ...(cacheDir === undefined ? {} : { cacheDir }),
        },
      },
    );
    // It must not keep the process alive on its own.
    worker.unref();
    worker.on("message", (reply: WorkerReply) => {
      const one = this.settle(reply.id);
      if (reply.text === undefined)
        one?.reject(new Error(reply.error ?? "QUERY_TRANSLATION_FAILED"));
      else one?.resolve(reply.text);
    });
    const lost = (error: Error) => {
      if (this.worker === worker) this.worker = undefined;
      this.failAll(error);
    };
    worker.on("error", lost);
    worker.on("exit", () => lost(new Error("QUERY_TRANSLATOR_STOPPED")));
    this.worker = worker;
    return worker;
  }
}
