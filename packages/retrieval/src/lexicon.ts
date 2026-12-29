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

const BITS_FOR_EACH = 16;
const ROUNDS = 6;

/**
 * A set of words in two bytes each instead of a hundred. It never forgets
 * one, and says yes to one in a few thousand that is not there: that word is
 * then offered a correction instead of being given it.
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

let loaded: Promise<Lexicon> | undefined;

/** The Spanish and English dictionaries. About a second, once. */
export function loadLexicon(): Promise<Lexicon> {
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
    return (word) => filters.some((has) => has(word));
  })();
  return loaded;
}
