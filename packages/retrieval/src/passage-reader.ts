import { Worker } from "node:worker_threads";
import { markdownVisibleSource } from "./markdown-visible-source.js";
import { resolveLocalSemanticCacheDir } from "./local-semantic-embedding.js";
import { rootsOf, wordsOf } from "./words.js";

/**
 * Reads passages with the question in hand. For each one it gives a margin:
 * how much better the best answer found in it is than "it is not here". The
 * margin compares passages and can hold back a confirmation; it never proves
 * that a passage answers.
 */
export interface PassageReader {
  readonly id: string;
  read(question: string, passages: readonly string[]): Promise<number[]>;
  dispose?(): Promise<void>;
}

/**
 * mDeBERTa v3 trained on SQuAD 2, whole. With the same right passages it
 * confirmed about half as many wrong ones as a distilled XLM-R, and its
 * eight-bit version lost that advantage (docs/quality.md).
 */
const PASSAGE_READER_MODEL = "dewdev/mdeberta-v3-base-squad2-onnx";
const PASSAGE_READER_REVISION = "8e70bb4dd7955b69e39e0c7347302e536a4b5f27";
const PASSAGE_READER_DTYPE = "fp32";

/** The readings kept: a few megabytes of text, and the searches of a while. */
const MOST_KEPT = 4_000;

/**
 * Reads each passage once for a question. Search and Context ask for the same
 * ones at the same time, and going back to a search asks for them again. One
 * that could not be read is not kept.
 */
export class PassageReadings {
  private readonly kept = new Map<string, Promise<number>>();

  constructor(
    private readonly readNew: (
      question: string,
      passages: readonly string[],
    ) => Promise<number[]>,
  ) {}

  read(question: string, passages: readonly string[]): Promise<number[]> {
    const keyOf = (passage: string) => `${question}\0${passage}`;
    const missing = [...new Set(passages)].filter(
      (passage) => !this.kept.has(keyOf(passage)),
    );
    if (missing.length) {
      const reading = this.readNew(question, missing);
      missing.forEach((passage, index) => {
        const key = keyOf(passage);
        const margin = reading.then((margins) => {
          const found = margins[index];
          if (found === undefined) throw new Error("PASSAGE_READER_INCOMPLETE");
          return found;
        });
        this.kept.set(key, margin);
        margin.catch(() => {
          if (this.kept.get(key) === margin) this.kept.delete(key);
        });
      });
    }
    const margins = passages.map((passage) => {
      const key = keyOf(passage);
      const margin = this.kept.get(key)!;
      // The one used longest ago goes first.
      this.kept.delete(key);
      this.kept.set(key, margin);
      return margin;
    });
    for (const key of this.kept.keys()) {
      if (this.kept.size <= MOST_KEPT) break;
      this.kept.delete(key);
    }
    return Promise.all(margins);
  }
}

/** What the reader is given of a passage; more did not make it read better. */
export const READ_CHARACTERS = 450;
const TITLE_CHARACTERS = 80;

/** The stretch of a passage that has most of the question's words. */
export function readablePart(
  title: string,
  passage: string,
  phrasings: readonly string[],
  characters = READ_CHARACTERS,
): string {
  const text = markdownVisibleSource(passage).text.replace(/\s+/gu, " ").trim();
  const name = title
    .replace(/\.[a-z0-9]{2,5}$/iu, "")
    .slice(0, TITLE_CHARACTERS);
  if (text.length <= characters) return `${name}. ${text}`;
  // Each root of a word stands for the first word asked that has it.
  const asked = new Map<string, string>();
  for (const { word } of phrasings.flatMap(wordsOf))
    if (word.length > 3 || /\d/u.test(word))
      for (const root of [word, ...rootsOf(word)])
        if (!asked.has(root)) asked.set(root, word);
  const found = wordsOf(text).flatMap(({ word, at }) => {
    const root = [word, ...rootsOf(word)].find((each) => asked.has(each));
    return root ? [{ at, word: asked.get(root)! }] : [];
  });
  let start = 0;
  let most = 0;
  for (const { at } of found) {
    // A little before the word, so that its sentence is whole.
    const from = Math.max(0, at - Math.floor(characters / 4));
    const words = new Set(
      found
        .filter((other) => other.at >= from && other.at < from + characters)
        .map(({ word }) => word),
    ).size;
    if (words > most) {
      most = words;
      start = from;
    }
  }
  while (start > 0 && text[start - 1] !== " ") start -= 1;
  return `${name}. ${text.slice(start, start + characters)}`;
}

interface WorkerReply {
  id: number;
  margins?: number[];
  error?: string;
}

/**
 * The local reader, in a thread of its own: a model run would otherwise hold
 * every other request of the process while it lasts. It loads on first use.
 */
export class LocalPassageReader implements PassageReader {
  readonly id = `local-multilingual-qa@${PASSAGE_READER_REVISION}:margin-v2`;
  private worker: Worker | undefined;
  private next = 0;
  private readonly waiting = new Map<
    number,
    { resolve: (margins: number[]) => void; reject: (error: Error) => void }
  >();

  constructor(
    private readonly options: {
      cacheDir?: string;
      localFilesOnly?: boolean;
      timeoutMs?: number;
    } = {},
  ) {}

  private readonly readings = new PassageReadings((question, passages) =>
    this.readNow(question, passages),
  );

  read(question: string, passages: readonly string[]): Promise<number[]> {
    return this.readings.read(question, passages);
  }

  private async readNow(
    question: string,
    passages: readonly string[],
  ): Promise<number[]> {
    const id = (this.next += 1);
    const worker = this.start();
    return new Promise<number[]>((resolve, reject) => {
      const timer = setTimeout(
        () => this.settle(id)?.reject(new Error("PASSAGE_READER_TIMEOUT")),
        this.options.timeoutMs ?? 15_000,
      );
      this.waiting.set(id, {
        resolve: (margins) => {
          clearTimeout(timer);
          resolve(margins);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      worker.postMessage({ id, question, passages });
    });
  }

  async dispose(): Promise<void> {
    const worker = this.worker;
    this.worker = undefined;
    this.failAll(new Error("PASSAGE_READER_CLOSED"));
    await worker?.terminate();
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
      new URL("./passage-reader-worker.js", import.meta.url),
      {
        workerData: {
          model: PASSAGE_READER_MODEL,
          revision: PASSAGE_READER_REVISION,
          dtype: PASSAGE_READER_DTYPE,
          localFilesOnly: this.options.localFilesOnly ?? false,
          ...(cacheDir === undefined ? {} : { cacheDir }),
        },
      },
    );
    // It must not keep the process alive on its own.
    worker.unref();
    worker.on("message", (reply: WorkerReply) => {
      const one = this.settle(reply.id);
      if (reply.margins) one?.resolve(reply.margins);
      else one?.reject(new Error(reply.error ?? "PASSAGE_READER_FAILED"));
    });
    const lost = (error: Error) => {
      if (this.worker === worker) this.worker = undefined;
      this.failAll(error);
    };
    worker.on("error", lost);
    worker.on("exit", () => lost(new Error("PASSAGE_READER_STOPPED")));
    this.worker = worker;
    return worker;
  }
}
