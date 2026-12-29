/**
 * What the words of a question stand for in the documents that are searched.
 *
 * Each word is looked for in all the forms of it the documents have. A word
 * that is neither in them nor in a dictionary is a slip, and the nearest word
 * of the documents takes its place, in sight of whoever asked. A real word is
 * never replaced: at most another one is offered. What is quoted, and what
 * looks like an identifier, stays as it was typed.
 */
import {
  foldWord,
  rootsOf,
  slipsBetween,
  slipsForgiven,
  wordsOf,
} from "./words.js";

/** The words of a set of documents, folded, ready to be looked up. */
export class SearchVocabulary {
  private readonly words: ReadonlySet<string>;
  private readonly byRoot = new Map<string, string[]>();
  private readonly byLength = new Map<number, string[]>();
  private readonly sorted: string[];

  constructor(words: Iterable<string>) {
    this.words = new Set(words);
    this.sorted = [...this.words].sort();
    for (const word of this.sorted) {
      for (const root of rootsOf(word)) {
        const forms = this.byRoot.get(root);
        if (forms) forms.push(word);
        else this.byRoot.set(root, [word]);
      }
      if (!/^\p{L}+$/u.test(word)) continue;
      const alike = this.byLength.get(word.length);
      if (alike) alike.push(word);
      else this.byLength.set(word.length, [word]);
    }
  }

  get size(): number {
    return this.words.size;
  }

  has(word: string): boolean {
    return this.words.has(word);
  }

  /** The word itself and every other form of it the documents have. */
  formsOf(word: string): string[] {
    const forms = new Set<string>(this.words.has(word) ? [word] : []);
    for (const root of rootsOf(word))
      for (const form of this.byRoot.get(root) ?? []) forms.add(form);
    return [...forms].slice(0, MOST_FORMS);
  }

  /** The words a few slips away, the nearest first. */
  near(
    word: string,
    limit = MOST_NEAR,
  ): Array<{ word: string; slips: number }> {
    const most = slipsForgiven(word.length);
    const found: Array<{ word: string; slips: number }> = [];
    for (let size = word.length - most; size <= word.length + most; size += 1)
      for (const other of this.byLength.get(size) ?? []) {
        const slips = slipsBetween(word, other, most);
        if (slips <= most)
          // People seldom miss the first letter.
          found.push({
            word: other,
            slips: slips + (other[0] === word[0] ? 0 : 0.5),
          });
      }
    return found
      .sort(
        (one, two) => one.slips - two.slips || (one.word < two.word ? -1 : 1),
      )
      .slice(0, limit);
  }

  /** The words that begin as given, the shortest first. */
  startingWith(start: string, limit = MOST_NEAR): string[] {
    let low = 0;
    let high = this.sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.sorted[middle]! < start) low = middle + 1;
      else high = middle;
    }
    const found: string[] = [];
    while (low < this.sorted.length && this.sorted[low]!.startsWith(start)) {
      found.push(this.sorted[low]!);
      low += 1;
      if (found.length >= 500) break;
    }
    return found
      .sort((one, two) => one.length - two.length || (one < two ? -1 : 1))
      .slice(0, limit);
  }

  /** Words written together: "basededatos". Null when they do not come apart. */
  apart(word: string): string[] | null {
    if (word.length < 8 || !/^\p{L}+$/u.test(word)) return null;
    // The fewest words, so that a long one is not made of crumbs.
    const best: Array<string[] | null> = [[]];
    for (let end = 1; end <= word.length; end += 1) {
      best[end] = null;
      for (let start = 0; start <= end - 2; start += 1) {
        const before = best[start];
        const part = word.slice(start, end);
        if (!before || !this.words.has(part)) continue;
        if (!best[end] || before.length + 1 < best[end]!.length)
          best[end] = [...before, part];
      }
    }
    const parts = best[word.length] ?? null;
    return parts &&
      parts.length > 1 &&
      parts.length <= 4 &&
      parts.some((part) => part.length > 3)
      ? parts
      : null;
  }
}

const MOST_FORMS = 40;
const MOST_NEAR = 24;
/** Of a question this long only the beginning is read for its words. */
const MOST_WORDS = 64;

export interface QueryWord {
  /** As it was typed, and where. */
  written: string;
  at: number;
  word: string;
  /** Whether it is looked for exactly as typed. */
  exact: boolean;
}

/** One thing to look for, in any of its forms. */
export interface QueryTerm {
  term: string;
  forms: string[];
}

const QUOTED = /"[^"]+"|“[^”]+”|«[^»]+»|`[^`]+`/gu;
/** Joined by signs, or with a capital inside: a name of code, a path, an id. */
const CODE =
  /[\p{L}\p{N}]+(?:[_./\\:@#-]+[\p{L}\p{N}]+)*(?:[_\\:@#]+[\p{L}\p{N}]+|\([^)]*\)|[_./\\:@#-]+[\p{L}\p{N}]*\p{N}[\p{L}\p{N}]*)/gu;

/** The words of a question, with those that have to stay as they are. */
export function queryWordsOf(query: string): QueryWord[] {
  const kept: Array<[number, number]> = [
    ...query.matchAll(QUOTED),
    ...query.matchAll(CODE),
  ].map((match) => [match.index, match.index + match[0].length]);
  // Everything in capitals is a way of writing, not a row of acronyms.
  const shouted = query === query.toUpperCase();
  return wordsOf(query)
    .slice(0, MOST_WORDS)
    .map(({ written, word, at }) => ({
      written,
      word,
      at,
      exact:
        /\p{N}/u.test(written) ||
        /\p{Ll}\p{Lu}/u.test(written) ||
        (!shouted && written.length > 1 && /^\p{Lu}+$/u.test(written)) ||
        kept.some(([from, to]) => at >= from && at < to),
    }));
}

/** In how many passages a word is, alone and beside the rest of the question. */
export interface WordUse {
  passages: number;
  beside: number;
}

export interface WordCorrection {
  from: string;
  to: string;
}

export interface UnderstoodQuery {
  /** The question with its slips corrected; the same when it had none. */
  query: string;
  corrections: WordCorrection[];
  /** Offered and not applied: words that are real but not in the documents. */
  suggestion: { query: string; corrections: WordCorrection[] } | null;
  terms: QueryTerm[];
}

export interface QueryUnderstanding {
  vocabulary: SearchVocabulary;
  /** Which of these words what the person may read has. */
  wordsInReach: (words: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Whether a dictionary has the word, folded. */
  isRealWord: (word: string) => boolean;
  /**
   * How the words are used in what the person may read, and nowhere else: a
   * word of a document they cannot open is neither offered nor given away.
   */
  usesOf: (
    words: readonly string[],
    beside: readonly string[],
  ) => Promise<ReadonlyMap<string, WordUse>>;
  /** The words as the documents write them, with their accents. */
  spellingsOf: (
    words: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>;
}

/** The nearest word that is used most, above all beside the others asked. */
export function bestNear(
  near: ReadonlyArray<{ word: string; slips: number }>,
  uses: ReadonlyMap<string, WordUse>,
): string | null {
  const used = near.filter(({ word }) => (uses.get(word)?.passages ?? 0) > 0);
  if (!used.length) return null;
  const weight = ({ word, slips }: { word: string; slips: number }) => {
    const use = uses.get(word)!;
    return (
      Math.log(1 + use.passages) + 2 * Math.log(1 + use.beside) - 4 * slips
    );
  };
  return used.reduce((best, each) =>
    weight(each) > weight(best) ? each : best,
  ).word;
}

const replaceWords = (
  query: string,
  changes: ReadonlyArray<{ at: number; from: string; to: string }>,
): string =>
  [...changes]
    .sort((one, two) => two.at - one.at)
    .reduce(
      (text, { at, from, to }) =>
        text.slice(0, at) + to + text.slice(at + from.length),
      query,
    );

/** What to look for, in the forms the documents have. */
export function queryTerms(
  query: string,
  vocabulary: SearchVocabulary,
): QueryTerm[] {
  const words = queryWordsOf(query);
  const terms = new Map<string, QueryTerm>();
  const add = (term: string, forms: string[]) => {
    const key = [...forms].sort().join(" ") || term;
    if (!terms.has(key))
      terms.set(key, { term, forms: forms.length ? forms : [term] });
  };
  words.forEach(({ word, exact, at, written }, index) => {
    add(word, exact ? [word] : vocabulary.formsOf(word));
    // "micro servicios" is also "microservicios".
    const next = words[index + 1];
    const joined = next && word + next.word;
    if (
      joined &&
      !exact &&
      !next.exact &&
      next.at === at + written.length + 1 &&
      word.length > 2 &&
      next.word.length > 2 &&
      vocabulary.has(joined)
    )
      add(joined, vocabulary.formsOf(joined));
  });
  return [...terms.values()];
}

/** Reads a question: its slips, and what each word is looked for as. */
export async function understandQuery(
  query: string,
  reading: QueryUnderstanding,
): Promise<UnderstoodQuery> {
  const { vocabulary } = reading;
  const words = queryWordsOf(query);
  const open = words.filter(
    ({ word, exact }) => !exact && slipsForgiven(word.length) > 0,
  );
  const formsOf = new Map(
    open.map(({ word }) => [word, vocabulary.formsOf(word)] as const),
  );
  const inReach = await reading.wordsInReach([
    ...new Set([...formsOf.values()].flat()),
  ]);
  const missing = open.filter(
    ({ word }) => !formsOf.get(word)!.some((form) => inReach.has(form)),
  );
  if (!missing.length)
    return {
      query,
      corrections: [],
      suggestion: null,
      terms: queryTerms(query, vocabulary),
    };

  const near = new Map(
    missing.map(({ word }) => [word, vocabulary.near(word)] as const),
  );
  const apart = new Map(
    missing.map(({ word }) => [word, vocabulary.apart(word)] as const),
  );
  const beside = words
    .filter((each) => !missing.includes(each) && each.word.length > 3)
    .map(({ word }) => word);
  const candidates = [
    ...new Set([
      ...[...near.values()].flat().map(({ word }) => word),
      ...[...apart.values()].flatMap((parts) => parts ?? []),
    ]),
  ];
  const uses = candidates.length
    ? await reading.usesOf(candidates, beside)
    : new Map<string, WordUse>();
  const found = missing.flatMap((each) => {
    const nearest = bestNear(near.get(each.word)!, uses);
    const parts = apart.get(each.word);
    const to = nearest
      ? [nearest]
      : parts?.every((part) => (uses.get(part)?.passages ?? 0) > 0)
        ? parts
        : null;
    return to ? [{ ...each, to, real: reading.isRealWord(each.word) }] : [];
  });
  if (!found.length)
    return {
      query,
      corrections: [],
      suggestion: null,
      terms: queryTerms(query, vocabulary),
    };
  const spelled = await reading.spellingsOf([
    ...new Set(found.flatMap(({ to }) => to)),
  ]);
  const change = ({ at, written, to }: (typeof found)[number]) => {
    const text = to.map((word) => spelled.get(word) ?? word).join(" ");
    return {
      at,
      from: written,
      to: /^\p{Lu}/u.test(written)
        ? text.slice(0, 1).toUpperCase() + text.slice(1)
        : text,
    };
  };
  const applied = found.filter(({ real }) => !real).map(change);
  const offered = found.map(change);
  const corrected = replaceWords(query, applied);
  const pair = ({ from, to }: { from: string; to: string }) => ({ from, to });
  return {
    query: corrected,
    corrections: applied.map(pair),
    suggestion:
      offered.length > applied.length
        ? {
            query: replaceWords(query, offered),
            corrections: offered.map(pair),
          }
        : null,
    terms: queryTerms(corrected, vocabulary),
  };
}

/** The most usual way a folded word is written in some texts. */
export function usualSpelling(
  word: string,
  texts: readonly string[],
): string | null {
  const ways = new Map<string, number>();
  for (const text of texts)
    for (const each of wordsOf(text))
      if (foldWord(each.written) === word) {
        const written = /\p{Lu}.*\p{Lu}/u.test(each.written)
          ? each.written
          : each.written.toLowerCase();
        ways.set(written, (ways.get(written) ?? 0) + 1);
      }
  return [...ways].sort((one, two) => two[1] - one[1])[0]?.[0] ?? null;
}
