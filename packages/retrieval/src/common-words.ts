import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  loadDictionaries,
  type Dictionaries,
  type KnownLanguage,
} from "./lexicon.js";
import {
  MULTILINGUAL_E5_SMALL_MODEL,
  MULTILINGUAL_E5_SMALL_REVISION,
  resolveLocalSemanticCacheDir,
} from "./local-semantic-embedding.js";
import {
  mostMistakes,
  oneMistakeAway,
  twoMistakesAway,
  unfinished,
} from "./misspelling.js";
import { foldWord } from "./words.js";
import { WordsByLength } from "./words-by-length.js";

/** What a word that a dictionary has and is not a common one is worth. */
const UNCOMMON = -17;
/**
 * What a word that nobody knows is worth: below an uncommon one with two
 * mistakes, which still says what language it is in.
 */
const UNKNOWN = -36;
/**
 * What each mistake takes off, in the same units: natural logarithms. Less,
 * and a very common word that looks little like it wins over the one meant.
 */
const MISTAKE = 8;
/** From here on, a word has few others two mistakes away. */
const LONG = 6;
/** With a word as near as this, nobody looks farther. */
const NEAR = 1.5;
/** How many words are kept read, and how many readings of each. */
const MOST_READ = 200;
const MOST_MEANT = 60;

export interface MeantWord {
  word: string;
  /** With its accents, where they are known. */
  written: string;
  slips: number;
  /** How likely it is that this was meant: the higher, the likelier. */
  likely: number;
}

/**
 * The common words of a language with how common each is, and its dictionary
 * for the rest. They say what somebody meant in a language that no document
 * is in, and which language a badly written question is in.
 */
export class LanguageWords {
  private readonly words: WordsByLength;
  /** To know the language of a question is to read its words already. */
  private readonly read = new Map<string, MeantWord[]>();

  constructor(
    private readonly common: ReadonlyMap<
      string,
      { written: string; likely: number }
    >,
    private readonly has: (word: string) => boolean,
  ) {
    this.words = new WordsByLength(common.keys());
  }

  private worth(word: string): number {
    return (
      this.common.get(word)?.likely ?? (this.has(word) ? UNCOMMON : UNKNOWN)
    );
  }

  /** The words it may have been, the likeliest first. */
  meant(typed: string, limit = 8): MeantWord[] {
    const known = this.read.get(typed) ?? this.readAs(typed);
    this.read.delete(typed);
    this.read.set(typed, known);
    if (this.read.size > MOST_READ)
      this.read.delete(this.read.keys().next().value!);
    return known.slice(0, limit);
  }

  private readAs(typed: string): MeantWord[] {
    const found = new Map<string, number>();
    if (this.has(typed) || this.common.has(typed)) found.set(typed, 0);
    const most = mostMistakes(typed.length);
    if (most) {
      for (const [word, slips] of this.words.within(typed, most))
        found.set(word, slips);
      for (const [word, slips] of oneMistakeAway(typed))
        if (word.length > 3 && !found.has(word) && this.has(word))
          found.set(word, slips);
      if (
        typed.length >= LONG &&
        ![...found.values()].some((slips) => slips <= NEAR)
      )
        // The less common words, which are in no list to compare with.
        for (const [word, slips] of twoMistakesAway(typed, this.has, most))
          if (slips < (found.get(word) ?? Infinity)) found.set(word, slips);
      // Left halfway: "inscrip".
      for (const word of this.common.keys())
        if (word.length > typed.length && word.startsWith(typed)) {
          const cost = unfinished(typed.length, word.length);
          if (cost < (found.get(word) ?? Infinity)) found.set(word, cost);
        }
    }
    return [...found]
      .map(([word, slips]) => ({
        word,
        written: this.common.get(word)?.written ?? word,
        slips,
        likely: this.worth(word) - MISTAKE * slips,
      }))
      .sort((one, two) => two.likely - one.likely)
      .slice(0, MOST_MEANT);
  }

  /** How likely it is that somebody writing in this language typed this. */
  likely(typed: string): number {
    return Math.max(UNKNOWN, this.meant(typed, 1)[0]?.likely ?? UNKNOWN);
  }
}

export type KnownLanguages = Readonly<Record<KnownLanguage, LanguageWords>>;

/**
 * How much likelier it is that these words, however badly written, are Spanish
 * and not English: below zero, that they are English.
 */
export function spanishRatherThanEnglish(
  words: readonly string[],
  languages: KnownLanguages,
): number {
  return words
    .slice(0, 24)
    .reduce(
      (sum, word) =>
        sum + languages.es.likely(word) - languages.en.likely(word),
      0,
    );
}

export function languagesFrom(
  pieces: Iterable<readonly [string, number]>,
  dictionaries: Dictionaries,
): KnownLanguages {
  const common = {
    es: new Map<string, { written: string; likely: number }>(),
    en: new Map<string, { written: string; likely: number }>(),
  };
  for (const [piece, likely] of pieces) {
    // A whole word begins with this mark; the rest are parts of one.
    if (!/^▁\p{Script=Latin}{3,}$/u.test(piece)) continue;
    const written = piece.slice(1);
    const word = foldWord(written);
    for (const language of ["es", "en"] as const) {
      if (!dictionaries[language](word)) continue;
      const known = common[language].get(word);
      if (!known || known.likely < likely)
        common[language].set(word, { written: written.toLowerCase(), likely });
    }
  }
  return {
    es: new LanguageWords(common.es, dictionaries.es),
    en: new LanguageWords(common.en, dictionaries.en),
  };
}

let loaded: Promise<KnownLanguages | null> | undefined;

/**
 * How common each word is comes with the model that searches by meaning,
 * which is here already. Without it only the words of the documents correct.
 */
export function loadKnownLanguages(): Promise<KnownLanguages | null> {
  loaded ??= (async () => {
    const folder =
      resolveLocalSemanticCacheDir() ??
      (await import("@huggingface/transformers")).env.cacheDir;
    if (!folder) return null;
    const file = path.join(
      folder,
      ...MULTILINGUAL_E5_SMALL_MODEL.split("/"),
      MULTILINGUAL_E5_SMALL_REVISION,
      "tokenizer.json",
    );
    const { model } = JSON.parse(await readFile(file, "utf8")) as {
      model: { vocab: Array<[string, number]> };
    };
    return languagesFrom(model.vocab, await loadDictionaries());
  })().catch(() => {
    // It may be downloaded later.
    loaded = undefined;
    return null;
  });
  return loaded;
}
