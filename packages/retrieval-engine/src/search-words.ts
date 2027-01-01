import type {
  SearchRequest,
  SearchSuggestions,
  UnderstoodQuery,
} from "@akp/contracts";
import {
  languageShares,
  loadDictionaries,
  loadKnownLanguages,
  loadLexicon,
  SearchVocabulary,
  understandQuery,
  usualSpelling,
  completeQuery,
  fillWordsLeft,
  wordsLeft,
  wordsOf,
  type QueryCorrectorPort,
  type QueryReading,
  type QueryUnderstanding,
} from "@akp/retrieval";
import {
  readLexicalRevisions,
  readTextsWithWords,
  readVaultWords,
  readEmptyWords,
  readWordsInScope,
  readWordUses,
  searchTitles,
  type KnowledgeRetrievalScope,
  type Postgres,
} from "@akp/postgres";
import type { AssistedRetrievalQuery } from "./query-variants.js";
import type { AuthorizedRetrievalScope } from "./scoped-retrieval.js";
import { TRUST_RANK } from "./document-policy.js";
import { telemetry } from "./telemetry.js";

interface KeptWords {
  revision: string;
  words: Array<{ word: string; count: number }>;
  readAt: number;
}

/** The words of each vault, by database, until its index changes. */
const KEPT = new WeakMap<Postgres, Map<string, KeptWords>>();
const READING = new WeakMap<Postgres, Map<string, Promise<KeptWords>>>();
const VOCABULARIES = new WeakMap<Postgres, Map<string, SearchVocabulary>>();
const MOST_VAULTS = 50;
const MOST_VOCABULARIES = 20;
/** A base that is published all the time is not read again each time. */
const READ_AGAIN_AFTER_MS = 30_000;

const inside = <Value>(
  kept: WeakMap<Postgres, Map<string, Value>>,
  db: Postgres,
): Map<string, Value> => {
  const found = kept.get(db) ?? new Map<string, Value>();
  kept.set(db, found);
  return found;
};

/** Keeps the map small: the entry used longest ago goes first. */
function remember<Value>(
  kept: Map<string, Value>,
  key: string,
  value: Value,
  most: number,
): Value {
  kept.delete(key);
  kept.set(key, value);
  if (kept.size > most) kept.delete(kept.keys().next().value!);
  return value;
}

async function wordsOfVault(
  db: Postgres,
  vaultId: string,
  revision: string,
): Promise<KeptWords> {
  const kept = inside(KEPT, db);
  const known = kept.get(vaultId);
  if (known && known.revision === revision)
    return remember(kept, vaultId, known, MOST_VAULTS);
  const reading = inside(READING, db);
  let read = reading.get(vaultId);
  if (!read && !(known && Date.now() - known.readAt < READ_AGAIN_AFTER_MS)) {
    const startedAt = performance.now();
    read = readVaultWords(db, vaultId)
      .then((words) => {
        telemetry.histogram(
          "retrieval_vocabulary_read_ms",
          performance.now() - startedAt,
          {},
        );
        return remember(
          kept,
          vaultId,
          { revision, words, readAt: Date.now() },
          MOST_VAULTS,
        );
      })
      .finally(() => reading.delete(vaultId));
    reading.set(vaultId, read);
  }
  // Nearly every word is the same as before: nobody waits for the new ones.
  if (known) {
    read?.catch(() => undefined);
    return known;
  }
  return read!;
}

/** The words of what these vaults have indexed now, or had a moment ago. */
export async function vocabularyOf(
  db: Postgres,
  vaultIds: readonly string[],
): Promise<SearchVocabulary> {
  const revisions = await readLexicalRevisions(db, vaultIds);
  const vaults = await Promise.all(
    [...revisions]
      .sort(([one], [two]) => (one < two ? -1 : 1))
      .map(async ([vaultId, revision]) => ({
        vaultId,
        kept: await wordsOfVault(db, vaultId, revision),
      })),
  );
  const key = vaults
    .map(({ vaultId, kept }) => `${vaultId}@${kept.revision}`)
    .join(",");
  const vocabularies = inside(VOCABULARIES, db);
  const known = vocabularies.get(key);
  return remember(
    vocabularies,
    key,
    known ?? new SearchVocabulary(vaults.flatMap(({ kept }) => kept.words)),
    MOST_VOCABULARIES,
  );
}

/** What a language has to have of the words of some documents to be one of theirs. */
const LEAST_SHARE = 0.1;
const LANGUAGES = new WeakMap<SearchVocabulary, Promise<string[]>>();

/** The languages the documents of these vaults are written in. */
export async function languagesOf(
  db: Postgres,
  vaultIds: readonly string[],
): Promise<string[]> {
  const vocabulary = await vocabularyOf(db, vaultIds);
  const known =
    LANGUAGES.get(vocabulary) ??
    loadDictionaries().then((dictionaries) =>
      Object.entries(languageShares(vocabulary.counted(), dictionaries))
        .filter(([, share]) => share >= LEAST_SHARE)
        .map(([language]) => language),
    );
  LANGUAGES.set(vocabulary, known);
  return known;
}

/** What a way of asking counts in a language the documents are not in. */
const LEAST_VOICE = 0.05;

/**
 * The same ways of asking, each with how much of it is in the languages of
 * the documents. One that is in another is still searched, for its names and
 * its meaning, and does not take the places of the one that is in theirs.
 */
export async function withVoices(
  queries: readonly AssistedRetrievalQuery[],
  languages: readonly string[] | undefined,
): Promise<AssistedRetrievalQuery[]> {
  if (queries.length < 2 || !languages?.length) return [...queries];
  const dictionaries = await loadDictionaries();
  const voices = queries.map(({ query }) => {
    const shares = Object.entries(
      languageShares(
        wordsOf(query).map(({ word }) => ({ word, count: 1 })),
        dictionaries,
      ),
    );
    // Names and identifiers alone are of every language.
    if (shares.every(([, share]) => share === 0)) return 1;
    return Math.max(
      LEAST_VOICE,
      shares.reduce(
        (sum, [language, share]) =>
          sum + (languages.includes(language) ? share : 0),
        0,
      ),
    );
  });
  // Alike, they share the places out by turns.
  return new Set(voices).size === 1
    ? [...queries]
    : queries.map((query, index) => ({ ...query, voice: voices[index]! }));
}

/** The scope in which a person's words are looked up: what they may read. */
export function wordScope(
  authority: AuthorizedRetrievalScope,
  request: Pick<SearchRequest, "mode" | "minimumTrust">,
): KnowledgeRetrievalScope {
  const paths = (scopes: AuthorizedRetrievalScope["graphScopes"]) =>
    JSON.stringify(
      scopes.map(({ vaultId, pathPrefix }) => ({
        vault_id: vaultId,
        path_prefix: pathPrefix,
      })),
    );
  return {
    spaceId: authority.spaceId,
    vaultIds: authority.vaultIds,
    mode: request.mode,
    minimumTrustRank: TRUST_RANK[request.minimumTrust] ?? 1,
    documentScopeJson: paths(authority.graphScopes),
    rawAuthorizationJson: paths(authority.rawScopes),
  };
}

/** The words as the documents this person may read write them. */
export async function spellingsOf(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  words: readonly string[],
): Promise<Map<string, string>> {
  const texts = await readTextsWithWords(db, scope, words);
  return new Map(
    [...texts].flatMap(([word, found]) => {
      const spelling = usualSpelling(word, found);
      return spelling ? [[word, spelling] as const] : [];
    }),
  );
}

/** What the words of a question are read against: what the person may read. */
async function readingFor(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
): Promise<QueryUnderstanding> {
  const [vocabulary, isRealWord, known, ofTheDocuments] = await Promise.all([
    vocabularyOf(db, scope.vaultIds),
    loadLexicon(),
    loadKnownLanguages(),
    languagesOf(db, scope.vaultIds),
  ]);
  return {
    vocabulary,
    isRealWord,
    languages:
      known && ofTheDocuments.length
        ? { words: known, ofTheDocuments }
        : undefined,
    wordsInReach: (words) => readWordsInScope(db, scope, words),
    emptyWords: (words) => readEmptyWords(db, words),
    usesOf: (words, beside) => readWordUses(db, scope, words, beside),
    spellingsOf: (words) => spellingsOf(db, scope, words),
  };
}

/** Reads the words of a question against what the person may read. */
export async function understandSearch(
  db: Postgres,
  authority: AuthorizedRetrievalScope,
  request: Pick<SearchRequest, "query" | "mode" | "minimumTrust">,
): Promise<QueryReading> {
  return understandQuery(
    request.query,
    await readingFor(db, wordScope(authority, request)),
  );
}

/** What a model adds, when some word was left; without it, all stays as read. */
async function withModel(
  read: QueryReading,
  reading: QueryUnderstanding,
  corrector: () => Promise<QueryCorrectorPort | undefined>,
): Promise<QueryReading> {
  try {
    const left = await wordsLeft(read.query, reading);
    const model = left.length ? await corrector() : undefined;
    return model
      ? await fillWordsLeft(
          read,
          left,
          await model.propose(read.query),
          reading,
        )
      : read;
  } catch {
    telemetry.counter("retrieval_corrector_failed", 1, {});
    return read;
  }
}

/**
 * Corrects the question of a request in its place, and says what it did. A
 * failure to do it is no reason not to search: the words stay as typed.
 */
export async function correctSearch(
  db: Postgres,
  authority: AuthorizedRetrievalScope,
  request: Pick<
    SearchRequest,
    "query" | "mode" | "minimumTrust" | "exactWords"
  >,
  /** The model that a space chose for the words nobody else understood. */
  corrector?: () => Promise<QueryCorrectorPort | undefined>,
): Promise<UnderstoodQuery | null> {
  if (request.exactWords) return null;
  const asked = request.query;
  let read: QueryReading;
  try {
    const reading = await readingFor(db, wordScope(authority, request));
    read = await understandQuery(asked, reading);
    if (corrector) read = await withModel(read, reading, corrector);
  } catch {
    telemetry.counter("retrieval_words_not_read", 1, {});
    return null;
  }
  if (!read.corrections.length && !read.suggestion) return null;
  request.query = read.query;
  if (read.corrections.length)
    telemetry.counter("retrieval_words_corrected", read.corrections.length, {});
  return {
    asked,
    query: read.query,
    corrections: read.corrections,
    suggestion: read.suggestion,
  };
}

/** What to offer while somebody writes, only from what they may read. */
export async function suggestSearches(
  db: Postgres,
  authority: AuthorizedRetrievalScope,
  request: Pick<SearchRequest, "mode" | "minimumTrust"> & {
    text: string;
    limit: number;
  },
): Promise<SearchSuggestions> {
  const scope = wordScope(authority, request);
  const found = await completeQuery(
    request.text,
    request.limit,
    await readingFor(db, scope),
  );
  const titles = await searchTitles(db, scope, {
    words: found.titleWords,
    limit: 3,
  });
  const words = found.phrases.slice(0, request.limit - titles.length);
  return {
    suggestions: [
      ...words.map(({ text, corrected }) => ({
        kind: "WORDS" as const,
        text,
        corrected,
      })),
      ...titles.map(({ id, title }) => ({
        kind: "DOCUMENT" as const,
        text: title,
        documentId: id,
      })),
    ],
  };
}
