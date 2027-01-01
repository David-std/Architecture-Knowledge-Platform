import { foldWord } from "./words.js";

/**
 * Whether a word exists in Spanish or in English, folded. It keeps a real
 * word from being taken for a slip because the documents do not have it.
 */
export type Lexicon = (word: string) => boolean;

/** Two hashes of a word, from which the rest are made. */
function hashes(word: string): [number, number] {
  let one = 0x811c9dc5;
  let two = 0x01000193;
  for (let index = 0; index < word.length; index += 1) {
    const code = word.charCodeAt(index);
    one = Math.imul(one ^ code, 0x01000193) >>> 0;
    two = (Math.imul(two, 31) + code * 0x9e3779b1) >>> 0;
  }
  return [one, (two | 1) >>> 0];
}

const BITS_FOR_EACH = 32;
const ROUNDS = 12;

/**
 * A set of words in four bytes each instead of a hundred. It never forgets
 * one, and says yes to about one in a million that is not there: hundreds of
 * ways to write a word are asked about, and none of them may pass by chance.
 */
export function wordFilter(words: Iterable<string>, count: number): Lexicon {
  const size = Math.max(64, count * BITS_FOR_EACH);
  const bits = new Uint8Array(Math.ceil(size / 8));
  for (const word of words) {
    const [one, two] = hashes(word);
    for (let round = 0; round < ROUNDS; round += 1) {
      const bit = (one + round * two) % size;
      bits[bit >> 3]! |= 1 << (bit & 7);
    }
  }
  return (word) => {
    const [one, two] = hashes(word);
    for (let round = 0; round < ROUNDS; round += 1) {
      const bit = (one + round * two) % size;
      if (!(bits[bit >> 3]! & (1 << (bit & 7)))) return false;
    }
    return true;
  };
}

/** Every form a Hunspell dictionary gives, folded. */
async function formsOf(
  dictionary: Promise<{ default: { aff: Uint8Array; dic: Uint8Array } }>,
): Promise<string[]> {
  const [{ default: nspell }, { default: files }] = await Promise.all([
    // It has no types of its own.
    import("nspell" as string),
    dictionary,
  ]);
  const speller = nspell(Buffer.from(files.aff), Buffer.from(files.dic)) as {
    data: Record<string, unknown>;
  };
  return Object.keys(speller.data).map(foldWord);
}

/** The languages with a dictionary here, by their ISO 639-1 codes. */
export type KnownLanguage = "es" | "en";
export type Dictionaries = Readonly<Record<KnownLanguage, Lexicon>>;

let loaded: Promise<Dictionaries> | undefined;

/** The Spanish and English dictionaries. About a second, once. */
export function loadDictionaries(): Promise<Dictionaries> {
  loaded ??= (async () => {
    const filters: Lexicon[] = [];
    // One after the other, so that both are never whole in memory.
    for (const dictionary of [
      () => import("dictionary-es"),
      () => import("dictionary-en"),
    ]) {
      const forms = await formsOf(dictionary());
      filters.push(wordFilter(forms, forms.length));
    }
    return { es: filters[0]!, en: filters[1]! };
  })();
  return loaded;
}

/** Whether a word is in any of the dictionaries. */
export async function loadLexicon(): Promise<Lexicon> {
  const { es, en } = await loadDictionaries();
  return (word) => es(word) || en(word);
}

/** How much of a text, by its words, is in each language: shares that add up to one. */
export function languageShares(
  words: Iterable<{ word: string; count: number }>,
  dictionaries: Dictionaries,
): { es: number; en: number } {
  const only = { es: 0, en: 0 };
  let all = 0;
  for (const { word, count } of words) {
    if (word.length < 2 || /[^\p{L}]/u.test(word)) continue;
    const es = dictionaries.es(word);
    const en = dictionaries.en(word);
    // "no", "animal" and "error" are of both, and say nothing.
    if (es === en) continue;
    all += count;
    only[es ? "es" : "en"] += count;
  }
  return all ? { es: only.es / all, en: only.en / all } : only;
}
