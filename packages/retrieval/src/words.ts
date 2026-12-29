/**
 * How words are compared, in one place: without accents or capitals, by the
 * root the Snowball stemmers for Spanish and English give them, and by the
 * number of slips of the finger between two of them. No word is listed here.
 */
import { stemmer as englishStem } from "@orama/stemmers/english";
import { stemmer as spanishStem } from "@orama/stemmers/spanish";

/** Lower case and without accents, as the search index keeps its words. */
export const foldWord = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]+/gu, "")
    .normalize("NFC")
    .toLowerCase();

export interface TextWord {
  /** As it is written. */
  written: string;
  /** Folded, as it is compared. */
  word: string;
  at: number;
}

/** The words and numbers of a text, in order. */
export function wordsOf(text: string): TextWord[] {
  return [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)].map((match) => ({
    written: match[0],
    word: foldWord(match[0]),
    at: match.index,
  }));
}

const ROOTS = new Map<string, readonly string[]>();
const MOST_ROOTS_KEPT = 200_000;

/**
 * The roots of a folded word, each with its language, since a root of one
 * says nothing in the other. A word with a digit is only itself.
 */
export function rootsOf(word: string): readonly string[] {
  const known = ROOTS.get(word);
  if (known) return known;
  const roots =
    word.length < 3 || !/^\p{L}+$/u.test(word)
      ? [word]
      : [
          `en:${foldWord(englishStem(word))}`,
          // Without its accent "-ción" is not seen as the ending it is.
          `es:${foldWord(spanishStem(word.replace(/([cs])ion$/u, "$1ión")))}`,
        ];
  if (ROOTS.size >= MOST_ROOTS_KEPT) ROOTS.clear();
  ROOTS.set(word, roots);
  return roots;
}

const COMPARED = new Map<string, string>();

/**
 * One root for a folded word whatever its language, for comparing sets of
 * words: the Spanish root of the English one. Short words, which are mostly
 * grammar, are only themselves.
 */
export function comparedAs(word: string): string {
  const known = COMPARED.get(word);
  if (known) return known;
  const root =
    word.length < 4 || !/^\p{L}+$/u.test(word)
      ? word
      : foldWord(
          spanishStem(
            foldWord(englishStem(word)).replace(/([cs])ion$/u, "$1ión"),
          ),
        );
  if (COMPARED.size >= MOST_ROOTS_KEPT) COMPARED.clear();
  COMPARED.set(word, root);
  return root;
}

/** Whether two words are forms of the same one: contrato, contratos. */
export function sameRoot(one: string, two: string): boolean {
  if (one === two) return true;
  const roots = rootsOf(one);
  return rootsOf(two).some((root) => roots.includes(root));
}

/**
 * Slips between two words: a letter too many, missing, changed, or two
 * neighbours swapped. `most + 1` stands for any distance beyond `most`.
 */
export function slipsBetween(one: string, two: string, most: number): number {
  if (one === two) return 0;
  if (Math.abs(one.length - two.length) > most) return most + 1;
  let before: number[] = [];
  let last = Array.from({ length: two.length + 1 }, (_, index) => index);
  for (let row = 1; row <= one.length; row += 1) {
    const now = [row];
    let least = row;
    for (let column = 1; column <= two.length; column += 1) {
      const same = one[row - 1] === two[column - 1] ? 0 : 1;
      let value = Math.min(
        last[column]! + 1,
        now[column - 1]! + 1,
        last[column - 1]! + same,
      );
      if (
        row > 1 &&
        column > 1 &&
        one[row - 1] === two[column - 2] &&
        one[row - 2] === two[column - 1]
      )
        value = Math.min(value, before[column - 2]! + 1);
      now.push(value);
      least = Math.min(least, value);
    }
    if (least > most) return most + 1;
    before = last;
    last = now;
  }
  return Math.min(last[two.length]!, most + 1);
}

/** The slips forgiven in a word: none in a short one, where all look alike. */
export const slipsForgiven = (length: number): number =>
  length < 4 ? 0 : length < 8 ? 1 : 2;
