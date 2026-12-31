import { leastFor, lettersOf, mistakesBetween } from "./misspelling.js";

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
    for (
      let size = typed.length - apart;
      size <= typed.length + apart;
      size += 1
    ) {
      const alike = this.byLength.get(size);
      if (!alike) continue;
      for (let index = 0; index < alike.words.length; index += 1) {
        const other = alike.letters[index]!;
        // What the letters that only one of the two has cost at the least.
        if (
          leastFor(letters & ~other) > most ||
          leastFor(other & ~letters) > most
        )
          continue;
        const word = alike.words[index]!;
        const cost = mistakesBetween(typed, word, most);
        if (cost <= most) yield [word, cost];
      }
    }
  }
}
