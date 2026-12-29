import type { SearchRequest } from "@akp/contracts";
import {
  loadLexicon,
  SearchVocabulary,
  understandQuery,
  usualSpelling,
  type UnderstoodQuery,
} from "@akp/retrieval";
import {
  readLexicalRevisions,
  readTextsWithWords,
  readVaultWords,
  readWordsInScope,
  readWordUses,
  type KnowledgeRetrievalScope,
  type Postgres,
} from "@akp/postgres";
import type { AuthorizedRetrievalScope } from "./scoped-retrieval.js";
import { TRUST_RANK } from "./document-policy.js";
import { telemetry } from "./telemetry.js";

interface KeptWords {
  revision: string;
  words: string[];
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
  if (known?.revision === revision)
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

/** Reads the words of a question against what the person may read. */
export async function understandSearch(
  db: Postgres,
  authority: AuthorizedRetrievalScope,
  request: Pick<SearchRequest, "query" | "mode" | "minimumTrust">,
): Promise<UnderstoodQuery> {
  const scope = wordScope(authority, request);
  const [vocabulary, isRealWord] = await Promise.all([
    vocabularyOf(db, authority.vaultIds),
    loadLexicon(),
  ]);
  return understandQuery(request.query, {
    vocabulary,
    isRealWord,
    wordsInReach: (words) => readWordsInScope(db, scope, words),
    usesOf: (words, beside) => readWordUses(db, scope, words, beside),
    spellingsOf: (words) => spellingsOf(db, scope, words),
  });
}
