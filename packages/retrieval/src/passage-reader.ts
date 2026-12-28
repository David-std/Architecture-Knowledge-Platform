import { Worker } from "node:worker_threads";
import { markdownVisibleSource } from "./markdown-visible-source.js";
import {
  LOCAL_MULTILINGUAL_QA_EVIDENCE_MODEL,
  LOCAL_MULTILINGUAL_QA_EVIDENCE_REVISION,
} from "./local-multilingual-qa-evidence.js";
import { resolveLocalSemanticCacheDir } from "./local-semantic-embedding.js";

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

/** What the reader is given of a passage; more did not make it read better. */
export const READ_CHARACTERS = 450;
const TITLE_CHARACTERS = 80;

const wordsOf = (text: string) =>
  text.toLowerCase().matchAll(/[\p{L}\p{N}\p{M}]+/gu);

/** Without accents, short words whole and long ones by their start: as word search does. */
const stem = (word: string) => {
  const plain = word.normalize("NFD").replace(/\p{M}/gu, "");
  return plain.length > 5 && !/\d/u.test(plain) ? plain.slice(0, 5) : plain;
};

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
  const asked = new Set(
    phrasings
      .flatMap((phrase) => [...wordsOf(phrase)].map(([word]) => word))
      .filter((word) => word.length > 3 || /\d/u.test(word))
      .map(stem),
  );
  const found = [...wordsOf(text)]
    .map((match) => ({ at: match.index, word: stem(match[0]) }))
    .filter(({ word }) => asked.has(word));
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
  readonly id = `local-multilingual-qa@${LOCAL_MULTILINGUAL_QA_EVIDENCE_REVISION}:margin-v1`;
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

  async read(question: string, passages: readonly string[]): Promise<number[]> {
    if (!passages.length) return [];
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
          model: LOCAL_MULTILINGUAL_QA_EVIDENCE_MODEL,
          revision: LOCAL_MULTILINGUAL_QA_EVIDENCE_REVISION,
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
