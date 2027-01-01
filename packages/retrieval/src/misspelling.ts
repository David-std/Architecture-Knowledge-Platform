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
const DOUBLED = 0.4;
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

const LETTERS = 26;
const codeOf = (word: string, at: number): number => {
  const code = word.charCodeAt(at) - 97;
  return code >= 0 && code < LETTERS ? code : -1;
};
const letterOf = (code: number) => String.fromCharCode(97 + code);

/** Every change of one letter for another, worked out once. */
const CHANGED = Float64Array.from({ length: LETTERS * LETTERS }, (_, pair) =>
  changed(letterOf(Math.floor(pair / LETTERS)), letterOf(pair % LETTERS)),
);
/** The least that a letter costs where the other word does not have it. */
const LEAST = Array.from({ length: LETTERS }, (_, letter) =>
  Math.min(
    letterOf(letter) === "h" ? SILENT : ANY,
    ...Array.from({ length: LETTERS }, (_, other) =>
      other === letter
        ? ANY
        : Math.min(
            CHANGED[letter * LETTERS + other]!,
            CHANGED[other * LETTERS + letter]!,
          ),
    ),
  ),
);

/** Which letters a word has, as bits. */
export function lettersOf(word: string): number {
  let bits = 0;
  for (let at = 0; at < word.length; at += 1) {
    const code = codeOf(word, at);
    if (code >= 0) bits |= 1 << code;
  }
  return bits;
}

/** The least that these letters cost, when the other word has none of them. */
export function leastFor(letters: number): number {
  let left = letters;
  let cost = 0;
  while (left) {
    cost += LEAST[31 - Math.clz32(left & -left)]!;
    left &= left - 1;
  }
  return cost;
}

/** What it costs for this letter to be there, or not, after the one before. */
const extra = (word: string, at: number): number => {
  const letter = word.charCodeAt(at);
  return at > 0 && letter === word.charCodeAt(at - 1)
    ? DOUBLED
    : letter === 104
      ? SILENT
      : ANY;
};

const LONGEST = 64;
const rows = [
  new Float64Array(LONGEST + 1),
  new Float64Array(LONGEST + 1),
  new Float64Array(LONGEST + 1),
];
const extras = new Float64Array(LONGEST + 1);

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
  const columns = meant.length;
  if (
    columns > LONGEST ||
    Math.abs(typed.length - columns) * DOUBLED > most ||
    !columns
  )
    return Infinity;
  let [before, last, now] = rows as [Float64Array, Float64Array, Float64Array];
  last[0] = 0;
  for (let column = 1; column <= columns; column += 1) {
    extras[column] = extra(meant, column - 1);
    last[column] = last[column - 1]! + extras[column]!;
  }
  for (let row = 1; row <= typed.length; row += 1) {
    const letter = typed.charCodeAt(row - 1);
    const code = codeOf(typed, row - 1);
    const tooMany = extra(typed, row - 1);
    now[0] = last[0]! + tooMany;
    let least = now[0]!;
    for (let column = 1; column <= columns; column += 1) {
      const wanted = meant.charCodeAt(column - 1);
      const other = wanted - 97;
      const change =
        letter === wanted
          ? 0
          : code >= 0 && other >= 0 && other < LETTERS
            ? CHANGED[code * LETTERS + other]!
            : ANY;
      let cost = last[column - 1]! + change;
      const without = last[column]! + tooMany;
      if (without < cost) cost = without;
      const missing = now[column - 1]! + extras[column]!;
      if (missing < cost) cost = missing;
      if (
        row > 1 &&
        column > 1 &&
        letter !== wanted &&
        letter === meant.charCodeAt(column - 2) &&
        typed.charCodeAt(row - 2) === wanted
      ) {
        const swapped = before[column - 2]! + SWAPPED;
        if (swapped < cost) cost = swapped;
      }
      now[column] = cost;
      if (cost < least) least = cost;
    }
    if (least > most + SWAPPED) return Infinity;
    [before, last, now] = [last, now, before];
  }
  // The first two swapped are both there: "amny".
  const begins =
    typed[0] === meant[0] || (typed[0] === meant[1] && typed[1] === meant[0]);
  const cost = last[columns]! + (begins ? 0 : FIRST_LETTER);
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
      add(start + end[1]! + end[0]! + end.slice(2), SWAPPED);
    if (end) add(start + end.slice(1), extra(word, at) + first);
    for (const letter of letters) {
      add(start + letter + end, extra(start + letter, at) + first);
      if (end)
        add(start + letter + end.slice(1), changed(end[0]!, letter) + first);
    }
  }
  return [...found];
}

const ALPHABET = "abcdefghijklmnopqrstuvwxyz";

/** Every way of changing one thing in a word, from a place in it onwards. */
function changeOne(
  word: string,
  from: number,
  visit: (other: string, at: number) => void,
): void {
  for (let at = from; at <= word.length; at += 1) {
    const start = word.slice(0, at);
    const rest = word.slice(at + 1);
    if (at < word.length) visit(start + rest, at);
    if (rest && word[at] !== rest[0])
      visit(start + rest[0]! + word[at]! + rest.slice(1), at);
    for (const letter of ALPHABET) {
      visit(start + letter + word.slice(at), at);
      if (at < word.length && word[at] !== letter)
        visit(start + letter + rest, at);
    }
  }
}

/**
 * The real words two mistakes away. They are many to ask about, a hundred
 * thousand, so each pair of changes is made only from left to right, and what
 * they cost is worked out only for those that are words.
 */
export function twoMistakesAway(
  word: string,
  isReal: (word: string) => boolean,
  most: number,
): Map<string, number> {
  const found = new Map<string, number>();
  changeOne(word, 0, (once, at) =>
    changeOne(once, at, (twice) => {
      if (!isReal(twice) || found.has(twice)) return;
      const slips = mistakesBetween(word, twice, most);
      if (slips <= most) found.set(twice, slips);
    }),
  );
  return found;
}
