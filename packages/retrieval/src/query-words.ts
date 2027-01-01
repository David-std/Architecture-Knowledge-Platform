/**
 * What the words of a question stand for in the documents that are searched.
 *
 * Each word is looked for in all the forms of it the documents have. A word
 * that is neither in them nor in a dictionary is a slip, and the nearest word
 * of the documents takes its place, in sight of whoever asked. A real word is
 * never replaced: at most another one is offered. What is quoted, and what
 * looks like an identifier, stays as it was typed.
 */
import { foldWord, rootsOf, sameRoot, wordsOf } from "./words.js";
import {
  mistakesBetween,
  mostMistakes,
  oneMistakeAway,
  unfinished,
} from "./misspelling.js";
import {
  spanishRatherThanEnglish,
  type KnownLanguages,
  type LanguageWords,
  type MeantWord,
} from "./common-words.js";
import { WordsByLength } from "./words-by-length.js";

/** The words of a set of documents, folded, ready to be looked up. */
export class SearchVocabulary {
  /** In how many texts each word is. */
  private readonly words = new Map<string, number>();
  private readonly byRoot = new Map<string, string[]>();
  private readonly byLength: WordsByLength;
  private readonly sorted: string[];

  constructor(words: Iterable<{ word: string; count: number }>) {
    for (const { word, count } of words)
      this.words.set(word, (this.words.get(word) ?? 0) + count);
    this.sorted = [...this.words.keys()].sort();
    for (const word of this.sorted) {
      for (const root of rootsOf(word)) {
        const forms = this.byRoot.get(root);
        if (forms) forms.push(word);
        else this.byRoot.set(root, [word]);
      }
    }
    this.byLength = new WordsByLength(this.sorted);
  }

  get size(): number {
    return this.words.size;
  }

  /** Every word with the number of texts it is in. */
  *counted(): Iterable<{ word: string; count: number }> {
    for (const [word, count] of this.words) yield { word, count };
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

  /** The words it may have been written for, the likeliest mistakes first. */
  near(
    word: string,
    limit = MOST_NEAR,
  ): Array<{ word: string; slips: number }> {
    const most = mostMistakes(word.length);
    if (!most) return [];
    const found = [...this.byLength.within(word, most)].map(
      ([other, slips]) => ({ word: other, slips }),
    );
    return found
      .sort(
        (one, two) =>
          one.slips - two.slips || this.mostUsed(one.word, two.word),
      )
      .slice(0, limit);
  }

  private mostUsed(one: string, two: string): number {
    return this.words.get(two)! - this.words.get(one)! || (one < two ? -1 : 1);
  }

  /** The words that begin as given, those in most texts first. */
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
    }
    return found.sort((one, two) => this.mostUsed(one, two)).slice(0, limit);
  }

  /** The words whose beginning is a few slips away from what is written. */
  nearStart(
    start: string,
    limit = MOST_NEAR,
  ): Array<{ word: string; slips: number }> {
    const most = Math.min(1, mostMistakes(start.length));
    if (!most) return [];
    const found: Array<{ word: string; slips: number }> = [];
    for (const word of this.byLength.ofMoreThan(start.length)) {
      // The first letter is right nearly always, and it saves the rest.
      if (word[0] !== start[0]) continue;
      let slips = Infinity;
      for (let end = start.length - 1; end <= start.length + 1; end += 1)
        slips = Math.min(
          slips,
          mistakesBetween(start, word.slice(0, end), most),
        );
      if (slips <= most) found.push({ word, slips: slips + 0.25 });
    }
    return found
      .sort(
        (one, two) =>
          one.slips - two.slips || this.mostUsed(one.word, two.word),
      )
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
/** Of a word nobody is sure of, how many guesses help with the others. */
const MOST_GUESSED = 5;
/** How many times more a word is used than the slip that is taken for it. */
const MUCH_MORE_USED = 20;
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

export interface QueryReading {
  /** The question with its slips corrected; the same when it had none. */
  query: string;
  corrections: WordCorrection[];
  /** Offered and not applied: words that are real but not in the documents. */
  suggestion: {
    query: string;
    corrections: WordCorrection[];
    /** The same with the next likeliest words, the likeliest first. */
    others?: string[];
  } | null;
  terms: QueryTerm[];
}

export interface QueryUnderstanding {
  vocabulary: SearchVocabulary;
  /** Which of these words what the person may read has. */
  wordsInReach: (words: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Which of these words only build a sentence, as "which" or "cuando". */
  emptyWords: (words: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Whether a dictionary has the word, folded. */
  isRealWord: (word: string) => boolean;
  /**
   * How common the words of each language are, and the languages of the
   * documents: a question in another is corrected in its own.
   */
  languages?:
    { words: KnownLanguages; ofTheDocuments: readonly string[] } | undefined;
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

interface Near {
  word: string;
  slips: number;
}

/** What a mistake takes off, against how much the word is used. */
const WORTH_OF_A_MISTAKE = 4;
/** With mistakes that cost no more than this, there is nothing to ask. */
const PLAIN_MISTAKES = (length: number): number => (length < 8 ? 1 : 2);
/**
 * What is worth offering when it is not sure. Of a word of four letters, or of
 * one with this much wrong in each letter, almost anything may have been
 * meant: of 1,852 offers on random mistakes those were right 1 in 5 times.
 */
const LONG_ENOUGH = 5;
const MISTAKES_IN_A_LETTER = 0.3;
const worthOffering = (written: string, slips: number): boolean =>
  written.length >= LONG_ENOUGH &&
  slips <= MISTAKES_IN_A_LETTER * written.length;

/** Other ways of reading what is not sure, besides the likeliest. */
const MOST_OTHERS = 2;
/** The next likeliest words, each of them another one and not another form. */
function nextLikeliest(
  written: string,
  ranked: ReadonlyArray<{ word: string; slips: number }>,
): string[] {
  const kept = ranked.slice(0, 1);
  for (const one of ranked.slice(1)) {
    if (kept.length > MOST_OTHERS) break;
    if (
      worthOffering(written, one.slips) &&
      !kept.some(({ word }) => sameRoot(word, one.word))
    )
      kept.push(one);
  }
  return kept.slice(1).map(({ word }) => word);
}

/** How much likelier than any other word it has to be, to be taken for it. */
const CLEARLY = 1.5;

/**
 * The likeliest word: by its mistakes, by how much it is used, and above all
 * by how much it is used beside the others of the question. It is sure when
 * the mistakes are few, or when the rest of the question leaves no other.
 */
export function bestNear(
  written: string,
  near: readonly Near[],
  uses: ReadonlyMap<string, WordUse>,
): { word: string; slips: number; sure: boolean; others: string[] } | null {
  const ranked = near
    .flatMap(({ word, slips }) => {
      const use = uses.get(word);
      return use?.passages
        ? [
            {
              word,
              slips,
              beside: use.beside,
              weight:
                Math.log(1 + use.passages) +
                2 * Math.log(1 + use.beside) -
                WORTH_OF_A_MISTAKE * slips,
            },
          ]
        : [];
    })
    .sort((one, two) => two.weight - one.weight);
  const [best] = ranked;
  if (!best) return null;
  const next = ranked.find(({ word }) => !sameRoot(word, best.word));
  return {
    word: best.word,
    slips: best.slips,
    others: nextLikeliest(written, ranked),
    sure:
      best.slips <= PLAIN_MISTAKES(written.length) ||
      (best.beside > 0 && best.weight - (next?.weight ?? 0) >= CLEARLY),
  };
}

/**
 * The form that was written: the documents may have only "fallidos" of what
 * somebody writes as "fayido". It is found the same, and read as it was meant.
 */
function formMeant(
  typed: string,
  found: string,
  isRealWord: (word: string) => boolean,
): Near {
  const cost = mistakesBetween(typed, found, mostMistakes(typed.length));
  const [nearer] = oneMistakeAway(typed)
    .filter(
      ([word, slips]) =>
        slips < cost && sameRoot(word, found) && isRealWord(word),
    )
    .sort((one, two) => one[1] - two[1]);
  return nearer
    ? { word: nearer[0], slips: nearer[1] }
    : { word: found, slips: cost };
}

/** The likeliest word of a language, sure when no other is about as likely. */
function meantIn(
  typed: string,
  meant: readonly MeantWord[],
): { word: string; slips: number; sure: boolean; others: string[] } | null {
  const [best] = meant;
  if (!best) return null;
  const next = meant.find(({ word }) => !sameRoot(word, best.word));
  return {
    word: best.written,
    slips: best.slips,
    others: nextLikeliest(
      typed,
      meant.map(({ written, slips }) => ({ word: written, slips })),
    ),
    sure:
      best.likely - (next?.likely ?? -Infinity) >= CLEARLY ||
      best.slips <= PLAIN_MISTAKES(typed.length) / 2,
  };
}

/**
 * Words with a space in the middle, put together: "driv en". Only where one
 * of the parts says nothing by itself and together they are a word.
 */
function joined(
  query: string,
  isWord: (word: string) => boolean,
): { query: string; corrections: WordCorrection[] } {
  const words = queryWordsOf(query);
  const changes: Array<{ at: number; from: string; to: string }> = [];
  for (let index = 0; index + 1 < words.length; index += 1) {
    const one = words[index]!;
    const two = words[index + 1]!;
    const between = query.slice(one.at + one.written.length, two.at);
    if (one.exact || two.exact || between !== " ") continue;
    if (isWord(one.word) && isWord(two.word)) continue;
    if (one.word.length + two.word.length < 5) continue;
    if (!isWord(one.word + two.word)) continue;
    changes.push({
      at: one.at,
      from: `${one.written} ${two.written}`,
      to: one.written + two.written,
    });
    index += 1;
  }
  return {
    query: replaceWords(query, changes),
    corrections: changes.map(({ from, to }) => ({ from, to })),
  };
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

/** How many words one that nobody knows is looked for as. */
const MOST_MEANT = 4;
/** From here on, what is near a word may be it; before, almost anything is. */
const SHORTEST_MEANT = 4;

/**
 * The terms of a search, with the words that neither the documents nor a
 * dictionary have looked for as the nearest ones of the documents. Which of
 * them was meant is not known: the passage where several of the words of the
 * question are together says it. Each counts for as little as all of them
 * are common.
 */
export async function termsAsMeant(
  terms: readonly QueryTerm[],
  vocabulary: SearchVocabulary,
  /** Asked for only when some word is not in the documents: it takes seconds. */
  lexicon: () => Promise<(word: string) => boolean>,
): Promise<QueryTerm[]> {
  const unknown = ({ term, forms }: QueryTerm) =>
    term.length >= SHORTEST_MEANT &&
    /^\p{L}+$/u.test(term) &&
    !forms.some((form) => vocabulary.has(form));
  if (!vocabulary.size || !terms.some(unknown)) return [...terms];
  const isRealWord = await lexicon();
  return terms.map((one) => {
    if (!unknown(one) || isRealWord(one.term)) return one;
    const meant = vocabulary.near(one.term).slice(0, MOST_MEANT);
    return meant.length
      ? { term: one.term, forms: [one.term, ...meant.map(({ word }) => word)] }
      : one;
  });
}

/** How much likelier a language no document is in has to be to read it so. */
const APART = 2;
/** So near to that, it may as well be the other way. */
const NEARLY = 3;

/** The language of the question that no document is in, and how likely it is. */
function languageApart(
  query: string,
  { languages }: QueryUnderstanding,
): { apart: LanguageWords | undefined; likelier: number } {
  const others = (["es", "en"] as const).filter(
    (language) => !languages?.ofTheDocuments.includes(language),
  );
  const [other] = others;
  // With documents in both, or in neither, there is nothing to choose.
  if (!languages || !other || others.length > 1)
    return { apart: undefined, likelier: -Infinity };
  const spanish = spanishRatherThanEnglish(
    queryWordsOf(query)
      .filter(({ exact }) => !exact)
      .map(({ word }) => word),
    languages.words,
  );
  return {
    apart: languages.words[other],
    likelier: other === "es" ? spanish : -spanish,
  };
}

/** Reads a question: its slips, and what each word is looked for as. */
export async function understandQuery(
  query: string,
  reading: QueryUnderstanding,
): Promise<QueryReading> {
  const whole = joined(
    query,
    (word) => reading.vocabulary.has(word) || reading.isRealWord(word),
  );
  const { apart, likelier } = languageApart(whole.query, reading);
  const [read, other] = await Promise.all([
    readWords(whole.query, reading, likelier >= APART ? apart : undefined),
    Math.abs(likelier - APART) < NEARLY
      ? readWords(whole.query, reading, likelier >= APART ? undefined : apart)
      : null,
  ]);
  // It could be read in either language: the other reading is offered, when
  // it does not leave more words without understanding.
  if (
    other?.corrections.length &&
    read.corrections.length &&
    other.corrections.length >= read.corrections.length &&
    !read.suggestion &&
    other.query !== read.query
  )
    read.suggestion = { query: other.query, corrections: other.corrections };
  return {
    ...read,
    corrections: [...whole.corrections, ...read.corrections],
    suggestion: read.suggestion && {
      ...read.suggestion,
      corrections: [...whole.corrections, ...read.suggestion.corrections],
    },
  };
}

async function readWords(
  query: string,
  reading: QueryUnderstanding,
  /** The question is in this language, and no document is. */
  apartLanguage?: LanguageWords,
): Promise<QueryReading> {
  const { vocabulary } = reading;
  const words = queryWordsOf(query);
  const open = words.filter(
    ({ word, exact }) => !exact && mostMistakes(word.length) > 0,
  );
  const formsOf = new Map(
    open.map(({ word }) => [word, vocabulary.formsOf(word)] as const),
  );
  const inReach = await reading.wordsInReach([
    ...new Set([...formsOf.values()].flat()),
  ]);
  const notThere = open.filter(
    ({ word }) => !formsOf.get(word)!.some((form) => inReach.has(form)),
  );
  // Documents that lack a "which" lack nothing: no other word is offered.
  const empty = notThere.length
    ? await reading.emptyWords(notThere.map(({ word }) => word))
    : new Set<string>();
  const missing = notThere.filter(({ word }) => !empty.has(word));
  // A slip that some document has too, as those read from a scan do: it is
  // found as it is, and the word it is taken for is offered.
  const doubtful = open.filter(
    (each) =>
      !missing.includes(each) &&
      // A name is in few documents and in no dictionary.
      !/^\p{Lu}/u.test(each.written) &&
      !reading.isRealWord(each.word),
  );
  if (!missing.length && !doubtful.length)
    return {
      query,
      corrections: [],
      suggestion: null,
      terms: queryTerms(query, vocabulary),
    };

  const near = new Map([
    ...missing.map(
      ({ word }) =>
        [
          word,
          apartLanguage
            ? []
            : [
                ...vocabulary.near(word).filter(
                  // For a word that exists, only what is plainly beside it.
                  ({ slips }) =>
                    slips <= PLAIN_MISTAKES(word.length) ||
                    !reading.isRealWord(word),
                ),
                // Left halfway: "inscrip".
                ...vocabulary.startingWith(word).map((whole) => ({
                  word: whole,
                  slips: unfinished(word.length, whole.length),
                })),
              ],
        ] as const,
    ),
    ...doubtful.map(
      ({ word }) =>
        [
          word,
          vocabulary
            .near(word)
            .filter(
              (other) =>
                other.slips <= 1 &&
                !sameRoot(word, other.word) &&
                reading.isRealWord(other.word),
            ),
        ] as const,
    ),
  ]);
  const apart = new Map(
    missing.map(({ word }) => [word, vocabulary.apart(word)] as const),
  );
  const known = words
    .filter((each) => !missing.includes(each) && each.word.length > 3)
    .map(({ word }) => word);
  const candidates = [
    ...new Set([
      ...[...near.values()].flat().map(({ word }) => word),
      ...doubtful
        .filter(({ word }) => near.get(word)!.length)
        .map(({ word }) => word),
      ...[...apart.values()].flatMap((parts) => parts ?? []),
    ]),
  ];
  let uses = candidates.length
    ? await reading.usesOf(candidates, known)
    : new Map<string, WordUse>();
  // Several words badly written say what each other is: those that are plain
  // go first, and with none, what each one may be.
  const plain = missing.flatMap(({ word }) => {
    const best = bestNear(word, near.get(word)!, uses);
    return best?.sure ? [best.word] : [];
  });
  if (missing.length > 1 && plain.length < missing.length) {
    const others = plain.length
      ? plain
      : missing.flatMap(({ word }) =>
          near
            .get(word)!
            .filter((other) => uses.has(other.word))
            .slice(0, MOST_GUESSED)
            .map((other) => other.word),
        );
    for (const { word } of missing) {
      const own = near.get(word)!.map((other) => other.word);
      const beside = others.filter((other) => !own.includes(other));
      if (own.some((other) => plain.includes(other)) || !beside.length)
        continue;
      uses = new Map([
        ...uses,
        ...(await reading.usesOf(own, [...known, ...beside])),
      ]);
    }
  }
  const unusual = doubtful.flatMap((each) => {
    const nearest = bestNear(each.word, near.get(each.word)!, uses)?.word;
    return nearest &&
      uses.get(nearest)!.passages >=
        MUCH_MORE_USED * (uses.get(each.word)?.passages ?? 0)
      ? [{ ...each, to: [nearest], real: true, others: [] }]
      : [];
  });
  const found = missing.flatMap((each) => {
    const real = reading.isRealWord(each.word);
    if (apartLanguage) {
      if (real) return [];
      const meant = meantIn(each.word, apartLanguage.meant(each.word));
      return meant &&
        meant.word !== each.word &&
        (meant.sure || worthOffering(each.word, meant.slips))
        ? [
            {
              ...each,
              to: [meant.word],
              real: !meant.sure,
              others: meant.others,
            },
          ]
        : [];
    }
    const nearest = bestNear(each.word, near.get(each.word)!, uses);
    const parts = apart.get(each.word);
    if (
      !nearest?.sure &&
      parts?.every((part) => (uses.get(part)?.passages ?? 0) > 0)
    )
      return [{ ...each, to: parts, real, others: [] }];
    // Another form of the word that the documents have is no mistake.
    if (nearest && sameRoot(each.word, nearest.word)) return [];
    // What is not sure is offered, and what was written is searched.
    if (!nearest) return [];
    const offered = worthOffering(each.word, nearest.slips);
    const { others } = nearest;
    if (real)
      return offered ? [{ ...each, to: [nearest.word], real, others }] : [];
    const form = formMeant(each.word, nearest.word, reading.isRealWord);
    const sure = nearest.sure || form.slips <= PLAIN_MISTAKES(each.word.length);
    return sure || offered
      ? [{ ...each, to: [form.word], real: !sure, others }]
      : [];
  });
  found.push(...unusual);
  if (!found.length)
    return {
      query,
      corrections: [],
      suggestion: null,
      terms: queryTerms(query, vocabulary),
    };
  const spelled = await reading.spellingsOf([
    ...new Set(found.flatMap(({ to, others }) => [...to, ...others])),
  ]);
  const change = ({ at, written, to }: (typeof found)[number]) => {
    const text = to
      .map((word) => spelled.get(foldWord(word)) ?? word)
      .join(" ");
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
  // The second of each word that is not sure, and then the third.
  const unsure = found.filter(({ real }) => real);
  const others = Array.from({ length: MOST_OTHERS }, (_, next) =>
    unsure.flatMap((one) => {
      const word = one.others[next];
      return word
        ? [
            replaceWords(
              query,
              found.map((each) =>
                change(each === one ? { ...one, to: [word] } : each),
              ),
            ),
          ]
        : [];
    }),
  )
    .flat()
    .slice(0, MOST_OTHERS);
  return {
    query: corrected,
    corrections: applied.map(pair),
    suggestion:
      offered.length > applied.length
        ? {
            query: replaceWords(query, offered),
            corrections: offered.map(pair),
            ...(others.length ? { others } : {}),
          }
        : null,
    terms: queryTerms(corrected, vocabulary),
  };
}

/**
 * The words of a question that nobody knows after reading it: neither the
 * documents a person may read nor a dictionary have them.
 */
export async function wordsLeft(
  query: string,
  reading: QueryUnderstanding,
): Promise<QueryWord[]> {
  const words = queryWordsOf(query).filter(
    ({ word, exact }) =>
      !exact && mostMistakes(word.length) > 0 && !reading.isRealWord(word),
  );
  const known = words.length
    ? await reading.wordsInReach(words.map(({ word }) => word))
    : new Set<string>();
  return words.filter(({ word }) => !known.has(word));
}

/** How far from what was written a proposed word may be, for its length. */
const FARTHEST = 0.6;

/**
 * Fills the words that were left with what a model proposed for the whole
 * question. It only fills them: a word that was understood is not touched,
 * and what is proposed has to exist and to look like what was written.
 */
export async function fillWordsLeft(
  read: QueryReading,
  left: readonly QueryWord[],
  proposal: string,
  reading: QueryUnderstanding,
): Promise<QueryReading> {
  const proposed = wordsOf(proposal).slice(0, MOST_WORDS);
  const inReach = await reading.wordsInReach(proposed.map(({ word }) => word));
  const real = proposed.filter(
    ({ word }) => inReach.has(word) || reading.isRealWord(word),
  );
  const changes = left.flatMap(({ word, written, at }) => {
    const most = Math.max(2, word.length * FARTHEST);
    const [best] = real
      .map((other) => ({
        ...other,
        cost: Math.min(
          mistakesBetween(word, other.word, most),
          other.word.startsWith(word)
            ? unfinished(word.length, other.word.length)
            : Infinity,
        ),
      }))
      .filter(({ cost }) => cost <= most)
      .sort((one, two) => one.cost - two.cost);
    return best ? [{ at, from: written, to: best.written }] : [];
  });
  if (!changes.length) return read;
  const query = replaceWords(read.query, changes);
  return {
    query,
    corrections: [
      ...read.corrections,
      ...changes.map(({ from, to }) => ({ from, to })),
    ],
    suggestion: read.suggestion,
    terms: queryTerms(query, reading.vocabulary),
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

export interface QueryCompletions {
  phrases: Array<{ text: string; corrected: boolean }>;
  /** What a title has to have to be offered, folded. */
  titleWords: string[];
}

/** A beginning this short begins too many words. */
const LEAST_START = 2;
/** The candidates whose use is looked up for a word being written. */
const MOST_COMPLETIONS = 16;

/**
 * How a question that is being written may go on: its last word completed or
 * corrected, with the slips of the words before it corrected too.
 */
export async function completeQuery(
  text: string,
  limit: number,
  reading: QueryUnderstanding,
): Promise<QueryCompletions> {
  const { vocabulary } = reading;
  const words = queryWordsOf(text);
  const last = words.at(-1);
  if (!last) return { phrases: [], titleWords: [] };
  const writing = !/\s$/u.test(text) && !last.exact;
  const before = writing ? text.slice(0, last.at) : text;
  const read = before.trim()
    ? await understandQuery(before, reading)
    : { query: before, corrections: [], suggestion: null, terms: [] };
  const head = read.suggestion?.query ?? read.query;
  const headChanged = head !== before;
  const headWords = queryWordsOf(head).map(({ word }) => word);
  const beside = headWords.filter((word) => word.length > 3);
  if (!writing || last.word.length < LEAST_START)
    return {
      phrases: headChanged ? [{ text: head.trim(), corrected: true }] : [],
      titleWords: headWords,
    };

  const starts = vocabulary.startingWith(last.word, MOST_COMPLETIONS);
  let uses = starts.length
    ? await reading.usesOf(starts, beside)
    : new Map<string, WordUse>();
  // While it begins some word that can be read, it is not a slip yet.
  const slipsOf = new Map<string, number>();
  if (!uses.size) {
    for (const { word, slips } of [
      ...vocabulary.near(last.word, MOST_COMPLETIONS),
      ...vocabulary.nearStart(last.word, MOST_COMPLETIONS),
    ])
      slipsOf.set(word, Math.min(slips, slipsOf.get(word) ?? slips));
    if (slipsOf.size) uses = await reading.usesOf([...slipsOf.keys()], beside);
  }
  const weight = (word: string) => {
    const use = uses.get(word)!;
    return (
      Math.log(1 + use.passages) +
      2 * Math.log(1 + use.beside) -
      4 * (slipsOf.get(word) ?? 0) +
      (word === last.word ? 1 : 0)
    );
  };
  const best = [...uses.keys()]
    .sort((one, two) => weight(two) - weight(one))
    // Of the forms of a word one is enough.
    .filter(
      (word, index, all) =>
        !all
          .slice(0, index)
          .some((other) =>
            rootsOf(other).some((root) => rootsOf(word).includes(root)),
          ),
    )
    .slice(0, limit);
  const spelled = await reading.spellingsOf(best);
  const phrases = best.map((word) => ({
    text: `${head}${spelled.get(word) ?? word}`.replace(/\s+/gu, " ").trim(),
    corrected: headChanged || slipsOf.has(word),
  }));
  const already = text.trim().toLowerCase();
  return {
    phrases: phrases.filter(
      ({ text: phrase }) => phrase.toLowerCase() !== already,
    ),
    titleWords: [...headWords, starts.length || !best[0] ? last.word : best[0]],
  };
}
