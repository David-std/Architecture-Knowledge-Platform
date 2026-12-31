import { DOUBLED, mistakesBetween } from "./misspelling.js";

/** Which of the letters a word has, as bits. */
function lettersOf(word: string): number {
  let bits = 0;
  for (let index = 0; index < word.length; index += 1) {
    const letter = word.charCodeAt(index) - 97;
    if (letter >= 0 && letter < 26) bits |= 1 << letter;
  }
  return bits;
}

function count(bits: number): number {
  let left = bits;
  let found = 0;
  while (left) {
    left &= left - 1;
    found += 1;
  }
  return found;
}

/** Many words, to find those that one may have been written for. */
export class WordsByLength {
  private readonly byLength = new Map<
    number,
    { words: string[]; letters: number[] }
  >();

  constructor(words: Iterable<string>) {
    for (const word of words) {
      if (!/^\p{L}+$/u.test(word)) continue;
      const alike = this.byLength.get(word.length) ?? {
        words: [],
        letters: [],
      };
      alike.words.push(word);
      alike.letters.push(lettersOf(word));
      this.byLength.set(word.length, alike);
    }
  }

  *ofMoreThan(length: number): Iterable<string> {
    for (const [size, { words }] of this.byLength)
      if (size > length) yield* words;
  }

  /** Those whose mistakes cost no more than this, with what they cost. */
  *within(typed: string, most: number): Iterable<[string, number]> {
    const letters = lettersOf(typed);
    const apart = Math.ceil(most);
    // A letter that is not in the other word costs this at the very least.
    const strange = Math.floor(most / DOUBLED);
    for (
      let size = typed.length - apart;
      size <= typed.length + apart;
      size += 1
    ) {
      const alike = this.byLength.get(size);
      if (!alike) continue;
      for (let index = 0; index < alike.words.length; index += 1) {
        const other = alike.letters[index]!;
        if (
          count(letters & ~other) > strange ||
          count(other & ~letters) > strange
        )
          continue;
        const word = alike.words[index]!;
        const cost = mistakesBetween(typed, word, most);
        if (cost <= most) yield [word, cost];
      }
    }
  }
}
