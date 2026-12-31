/**
 * How likely it is that one word was written for another. There is no number
 * of mistakes past which a word is given up: each one costs what it is worth.
 * Two letters swapped, the key beside, or a letter that sounds the same are
 * what people do, and cost less than a letter that has nothing to do with it.
 * No word is listed here: only keys and sounds.
 */

const KEYS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];

/** The letters whose keys touch, on the keyboards of both languages. */
const BESIDE = new Map<string, string>();
KEYS.forEach((row, line) => {
  [...row].forEach((letter, column) => {
    const below = KEYS[line + 1] ?? "";
    const above = KEYS[line - 1] ?? "";
    BESIDE.set(
      letter,
      [
        row[column - 1],
        row[column + 1],
        below[column - 1],
        below[column],
        above[column],
        above[column + 1],
      ]
        .filter(Boolean)
        .join(""),
    );
  });
});

/** Letters that one of the two languages says alike. */
const SOUNDS = ["bv", "szc", "ckq", "gj", "iy", "wu", "xs", "mn"];
const VOWELS = "aeiou";

const SWAPPED = 0.7;
export const DOUBLED = 0.4;
const SILENT = 0.4;
const SAME_SOUND = 0.4;
const KEY_BESIDE = 0.7;
const OTHER_VOWEL = 0.8;
const ANY = 1;
/** People seldom miss the first letter. */
const FIRST_LETTER = 0.5;

function changed(typed: string, meant: string): number {
  if (typed === meant) return 0;
  if (SOUNDS.some((alike) => alike.includes(typed) && alike.includes(meant)))
    return SAME_SOUND;
  if (BESIDE.get(meant)?.includes(typed)) return KEY_BESIDE;
  if (VOWELS.includes(typed) && VOWELS.includes(meant)) return OTHER_VOWEL;
  return ANY;
}

/** What it costs for this letter to be there, or not, after the one before. */
const extra = (letter: string, before: string | undefined): number =>
  letter === before ? DOUBLED : letter === "h" ? SILENT : ANY;

/**
 * What the mistakes that turn `meant` into `typed` cost together, or Infinity
 * past `most`. Zero is the same word.
 */
export function mistakesBetween(
  typed: string,
  meant: string,
  most: number,
): number {
  if (typed === meant) return 0;
  if (Math.abs(typed.length - meant.length) * DOUBLED > most) return Infinity;
  let before: number[] = [];
  let last = [0];
  for (let column = 1; column <= meant.length; column += 1)
    last.push(last[column - 1]! + extra(meant[column - 1]!, meant[column - 2]));
  for (let row = 1; row <= typed.length; row += 1) {
    const letter = typed[row - 1]!;
    const now = [last[0]! + extra(letter, typed[row - 2])];
    let least = now[0]!;
    for (let column = 1; column <= meant.length; column += 1) {
      const wanted = meant[column - 1]!;
      let cost = Math.min(
        last[column]! + extra(letter, typed[row - 2]),
        now[column - 1]! + extra(wanted, meant[column - 2]),
        last[column - 1]! + changed(letter, wanted),
      );
      if (
        row > 1 &&
        column > 1 &&
        letter !== wanted &&
        letter === meant[column - 2] &&
        typed[row - 2] === wanted
      )
        cost = Math.min(cost, before[column - 2]! + SWAPPED);
      now.push(cost);
      least = Math.min(least, cost);
    }
    if (least > most + SWAPPED) return Infinity;
    before = last;
    last = now;
  }
  const cost = last[meant.length]! + (typed[0] === meant[0] ? 0 : FIRST_LETTER);
  return cost <= most ? cost : Infinity;
}

/**
 * How far a word is looked for. Of one that is mostly something else there is
 * nothing left to understand, and in a very short one all words look alike.
 */
export const mostMistakes = (length: number): number =>
  length < 4 ? 0 : Math.min(4, length * 0.4);

/** What the letters that are still to be written cost: the word is not wrong. */
export const unfinished = (written: number, whole: number): number =>
  0.6 + 0.1 * (whole - written);

/** The words one likely mistake away, for asking a dictionary about them. */
export function oneMistakeAway(word: string): Array<[string, number]> {
  const found = new Map<string, number>();
  const add = (other: string, cost: number) => {
    if (other !== word && cost < (found.get(other) ?? Infinity))
      found.set(other, cost);
  };
  const letters = "abcdefghijklmnopqrstuvwxyz";
  for (let at = 0; at <= word.length; at += 1) {
    const start = word.slice(0, at);
    const end = word.slice(at);
    const first = at === 0 ? FIRST_LETTER : 0;
    if (end.length > 1 && end[0] !== end[1])
      add(start + end[1]! + end[0]! + end.slice(2), SWAPPED + first);
    if (end) add(start + end.slice(1), extra(end[0]!, word[at - 1]) + first);
    for (const letter of letters) {
      add(start + letter + end, extra(letter, word[at - 1]) + first);
      if (end)
        add(start + letter + end.slice(1), changed(end[0]!, letter) + first);
    }
  }
  return [...found];
}
