import type { Postgres } from "./index.js";
import { scopedUnitsSql } from "./knowledge-retrieval-lexical.js";
import type { KnowledgeRetrievalScope } from "./knowledge-retrieval-scope.js";

const VAULT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

/** The index revision each vault's passages are searched at. */
export async function readLexicalRevisions(
  db: Postgres,
  vaultIds: readonly string[],
): Promise<Map<string, string>> {
  const { rows } = await db.pool.query<{ vault_id: string; revision: string }>(
    `select vault_id,lexical_revision revision
       from vault_index_revisions
      where vault_id=any($1::uuid[]) and lexical_revision=corpus_revision`,
    [vaultIds],
  );
  return new Map(rows.map((row) => [row.vault_id, row.revision]));
}

/**
 * Every word of the current passages of a vault, as the search index keeps
 * them. It is what the whole vault has, whoever asks: before one of these
 * words is shown, `readWordUses` has to find it in what the person may read.
 */
export async function readVaultWords(
  db: Postgres,
  vaultId: string,
): Promise<string[]> {
  if (!VAULT_ID.test(vaultId)) throw new Error("INVALID_VAULT_ID");
  const { rows } = await db.pool.query<{ word: string }>(
    `select word from ts_stat($q$
       select u.lexical_bm25_vector
         from knowledge_units u
         join vault_index_revisions i
           on i.vault_id=u.vault_id and i.lexical_revision=u.corpus_revision
        where u.vault_id='${vaultId}'::uuid
          and u.lifecycle in ('ACTIVE','DISPUTED')
     $q$) where length(word) <= 60`,
  );
  return rows.map(({ word }) => word);
}

/** Beyond this many passages, a word is simply a common one. */
const MOST_COUNTED = 2_000;

/** Which of these words are in some passage of the scope. */
export async function readWordsInScope(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  words: readonly string[],
): Promise<Set<string>> {
  if (!words.length) return new Set();
  const { rows } = await db.pool.query<{ word: string }>(
    `select w.word
       from unnest($2::text[]) w(word)
      where exists (
        ${scopedUnitsSql(scope, { raw: 3, documents: 4 })}
           and u.lexical_bm25_vector @@ to_tsquery('simple',quote_literal(w.word))
      )`,
    [scope.spaceId, words, scope.rawAuthorizationJson, scope.documentScopeJson],
  );
  return new Set(rows.map(({ word }) => word));
}

/** In how many passages of the scope each word is, and beside others. */
export async function readWordUses(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  words: readonly string[],
  beside: readonly string[],
): Promise<Map<string, { passages: number; beside: number }>> {
  if (!words.length) return new Map();
  const { rows } = await db.pool.query<{
    word: string;
    passages: number;
    beside: number;
  }>(
    `select w.word,uses.passages,uses.beside
       from unnest($2::text[]) w(word)
       cross join lateral (
         select count(*)::integer passages,
                (count(*) filter (
                   where k.lexical_bm25_vector @@ (
                     select to_tsquery('simple',string_agg(quote_literal(each),' | '))
                       from unnest($5::text[]) each
                   )
                ))::integer beside
           from (
             ${scopedUnitsSql(scope, { raw: 3, documents: 4 })}
                and u.lexical_bm25_vector @@ to_tsquery('simple',quote_literal(w.word))
              limit ${String(MOST_COUNTED)}
           ) found
           join knowledge_units k on k.id=found.unit_id
       ) uses
      where uses.passages>0`,
    [
      scope.spaceId,
      words,
      scope.rawAuthorizationJson,
      scope.documentScopeJson,
      beside,
    ],
  );
  return new Map(
    rows.map((row) => [
      row.word,
      { passages: row.passages, beside: row.beside },
    ]),
  );
}

/** Some passages of the scope that have each word, to see how it is written. */
export async function readTextsWithWords(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  words: readonly string[],
): Promise<Map<string, string[]>> {
  if (!words.length) return new Map();
  const { rows } = await db.pool.query<{ word: string; texts: string[] }>(
    `select w.word,array_agg(found.text) texts
       from unnest($2::text[]) w(word)
       cross join lateral (
         select array_to_string(k.heading_path,' ') || ' ' || k.body as text
           from (
             ${scopedUnitsSql(scope, { raw: 3, documents: 4 })}
                and u.lexical_bm25_vector @@ to_tsquery('simple',quote_literal(w.word))
              limit 5
           ) kept
           join knowledge_units k on k.id=kept.unit_id
       ) found
      group by w.word`,
    [scope.spaceId, words, scope.rawAuthorizationJson, scope.documentScopeJson],
  );
  return new Map(rows.map((row) => [row.word, row.texts]));
}

/** Titles the scope may read that have every one of these words. */
export async function searchTitles(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  input: { words: readonly string[]; limit: number },
): Promise<Array<{ id: string; title: string; path: string }>> {
  if (!input.words.length) return [];
  const { rows } = await db.pool.query<{
    id: string;
    title: string;
    path: string;
  }>(
    `with scoped_units as (
       ${scopedUnitsSql(scope, { raw: 3, documents: 4 })}
     )
     select d.id,d.title,d.path
       from knowledge_documents d
      where d.space_id=$1
        and d.id in (select document_id from scoped_units)
        and not exists (
          select 1 from unnest($2::text[]) word
           where ' ' || regexp_replace(
                   lower(akp_search_text(d.title)),'[^[:alnum:]]+',' ','g'
                 ) not like '% ' || word || '%'
        )
      order by length(d.title),d.title,d.id
      limit $5`,
    [
      scope.spaceId,
      input.words,
      scope.rawAuthorizationJson,
      scope.documentScopeJson,
      input.limit,
    ],
  );
  return rows;
}
