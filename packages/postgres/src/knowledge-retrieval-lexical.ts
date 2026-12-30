import type { Postgres } from "./index.js";
import {
  knowledgeRetrievalScopeSql,
  type KnowledgeRetrievalScope,
} from "./knowledge-retrieval-scope.js";

/** A document matched by identifier, alias, title, path or query acronym. */
export interface ExactCandidateRow {
  id: string;
  document_revision: string;
  match_reason: string;
}

/** A document, with its best unit when one matched, from a lexical query. */
export interface LexicalCandidateRow {
  id: string;
  unit_id: string | null;
  unit_type: string | null;
  document_revision: string;
  score: number;
  match_reason: string;
}

/** A word of a question in all the forms it is looked for. */
export interface SearchTerm {
  forms: readonly string[];
}

/**
 * Documents whose identifier, alias, title or path equals the query, or whose
 * identifier suffix or alias is one of the query's acronyms; best match first.
 */
export async function searchExactKnowledgeDocuments(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  input: { query: string; acronyms: readonly string[]; limit: number },
): Promise<ExactCandidateRow[]> {
  const {
    vaultFilter,
    lifecycleClause,
    trustClause,
    documentScopeClause,
    modeClause,
    rawAuthorizationClause,
  } = knowledgeRetrievalScopeSql(scope);
  const result = await db.pool.query<ExactCandidateRow>(
    `
        select d.id,d.current_revision document_revision,
               case
                 when lower(d.external_id)=lower($2) then 'exact:external-id'
                 when exists (
                   select 1 from unnest(d.aliases) alias
                    where lower(alias)=lower($2)
                 ) then 'exact:alias'
                 when lower(d.title)=lower($2) then 'exact:title'
                 when exists (
                   select 1 from unnest($5::text[]) acronym
                    where lower(d.external_id) like '%-' || lower(acronym)
                       or exists (
                         select 1 from unnest(d.aliases) alias
                          where lower(alias)=lower(acronym)
                       )
                 ) then 'exact:query-acronym'
                 else 'exact:path'
               end match_reason
          from knowledge_documents d
         where d.space_id=$1
           ${vaultFilter("d.")}
           and d.lifecycle ${lifecycleClause}
           and ${trustClause("d.")}
           and d.refresh_status not in ('STALE_BLOCKED','INVALID')
           ${documentScopeClause("d.", 6)}
           and (
             lower(d.external_id)=lower($2)
             or exists (
               select 1 from unnest(d.aliases) alias
                where lower(alias)=lower($2)
             )
             or lower(d.title)=lower($2)
             or lower(d.path)=lower($2)
             or exists (
               select 1 from unnest($5::text[]) acronym
                where lower(d.external_id) like '%-' || lower(acronym)
                   or exists (
                     select 1 from unnest(d.aliases) alias
                      where lower(alias)=lower(acronym)
                   )
             )
           )
           ${modeClause("d.")}
           ${rawAuthorizationClause("d.", 4)}
         order by
           case
             when lower(d.external_id)=lower($2) then 0
             when exists (
               select 1 from unnest(d.aliases) alias
                where lower(alias)=lower($2)
             ) then 1
             when lower(d.title)=lower($2) then 2
             when lower(d.path)=lower($2) then 3
             else 4
           end,
           d.id
         limit $3
        `,
    [
      scope.spaceId,
      input.query,
      input.limit,
      scope.rawAuthorizationJson,
      input.acronyms,
      scope.documentScopeJson,
    ],
  );
  return result.rows;
}

/** The tsquery text that asks for every term, each in any of its forms. */
const everyTerm = (terms: readonly SearchTerm[]): string =>
  terms
    .map(
      ({ forms }) =>
        `(${forms.map((form) => `'${form.replaceAll("'", "''")}'`).join(" | ")})`,
    )
    .join(" & ");

/**
 * The current passages a scope may read, as `unit_id`, `unit_type`,
 * `document_id`, `document_revision` and `unit_length`. The numbers are those
 * of the parameters with the raw-source grants and the document paths.
 */
export function scopedUnitsSql(
  scope: KnowledgeRetrievalScope,
  parameters: { raw: number; documents: number },
): string {
  const {
    vaultFilter,
    lifecycleClause,
    trustClause,
    documentScopeClause,
    modeClause,
    rawAuthorizationClause,
  } = knowledgeRetrievalScopeSql(scope);
  return `
        select u.id unit_id,u.unit_type,u.document_id,
               d.current_revision document_revision,
               u.lexical_bm25_length unit_length
          from knowledge_documents d
          join vault_index_revisions i
            on i.space_id=d.space_id and i.vault_id=d.vault_id
           and i.lexical_revision=i.corpus_revision
          join knowledge_units u
            on u.document_id=d.id and u.space_id=d.space_id
           and u.vault_id=d.vault_id and u.corpus_revision=i.lexical_revision
         where d.space_id=$1
           ${vaultFilter("d.")}
           and d.lifecycle ${lifecycleClause}
           and ${trustClause("d.")}
           and d.refresh_status not in ('STALE_BLOCKED','INVALID')
           ${documentScopeClause("d.", parameters.documents)}
           ${modeClause("d.")}
           ${rawAuthorizationClause("d.", parameters.raw)}
           and u.lifecycle ${lifecycleClause}
           and ${trustClause("u.")}`;
}

/**
 * The current documents a scope may read, as `d`; more conditions can follow.
 * The numbers are those of `scopedUnitsSql`.
 */
export function scopedDocumentsSql(
  scope: KnowledgeRetrievalScope,
  parameters: { raw: number; documents: number },
): string {
  const {
    vaultFilter,
    lifecycleClause,
    trustClause,
    documentScopeClause,
    modeClause,
    rawAuthorizationClause,
  } = knowledgeRetrievalScopeSql(scope);
  return `
        select d.id
          from knowledge_documents d
         where d.space_id=$1
           ${vaultFilter("d.")}
           and d.lifecycle ${lifecycleClause}
           and ${trustClause("d.")}
           and d.refresh_status not in ('STALE_BLOCKED','INVALID')
           ${documentScopeClause("d.", parameters.documents)}
           ${modeClause("d.")}
           ${rawAuthorizationClause("d.", parameters.raw)}`;
}

/**
 * Okapi BM25 (k1=1.2, b=0.75) over authorized, current knowledge units. The
 * question comes as terms, each one with the forms of a word the documents
 * have (contrato, contratos), which count as one word: `queryTerms`. Terms
 * are OR-ed, so a unit needs only some of them. Document frequency, unit
 * count and average length come from the same authorized scope, so ranking
 * never depends on unauthorized text.
 * A term found in more than half of the scoped units still scores, but
 * does not select candidates: its weight is at most ln 2, while unpacking
 * every unit it matches makes the query grow with the corpus. With no
 * selective term, every term selects, as before. Unit lengths come from a
 * stored column and document frequency and selection from the GIN index,
 * so only the selected units' vectors are unpacked.
 */
export async function searchBm25KnowledgeUnits(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  input: { terms: readonly SearchTerm[]; limit: number },
): Promise<LexicalCandidateRow[]> {
  if (!input.terms.length) return [];
  const { vaultFilter } = knowledgeRetrievalScopeSql(scope);
  const result = await db.pool.query<LexicalCandidateRow>(
    `
      with query_forms as (
        select distinct entry.ordinal::integer term,form
          from jsonb_array_elements($2::jsonb) with ordinality entry(forms,ordinal)
          cross join lateral jsonb_array_elements_text(entry.forms) form
      ), query_terms as (
        select term,
               to_tsquery('simple', string_agg(quote_literal(form), ' | ')) tsq
          from query_forms
         group by term
      ), scoped_units as (
        ${scopedUnitsSql(scope, { raw: 4, documents: 5 })}
      ), corpus as (
        select count(*)::float8 n,
               greatest(avg(unit_length),1)::float8 average_length
          from scoped_units
      ), matches as materialized (
        -- Found by the index before the scope is looked at: the planner takes
        -- the scope for one row, and would read it again for each term.
        select t.term,u.id unit_id
          from query_terms t
          join knowledge_units u on u.lexical_bm25_vector @@ t.tsq
         where u.space_id=$1 ${vaultFilter("u.")}
      ), scoped_matches as materialized (
        select m.term,s.*
          from matches m
          join scoped_units s on s.unit_id=m.unit_id
      ), document_frequency as (
        select term,count(*)::float8 df from scoped_matches group by term
      ), selective_terms as (
        select f.term
          from document_frequency f cross join corpus c
         where f.df <= c.n * 0.5
      ), selected as materialized (
        select distinct m.unit_id,m.unit_type,m.document_id,
               m.document_revision,m.unit_length
          from scoped_matches m
         where not exists (select 1 from selective_terms)
            or m.term in (select term from selective_terms)
      ), matching as (
        select s.unit_id,s.unit_type,s.document_id,s.document_revision,
               s.unit_length::float8 unit_length,u.lexical_bm25_vector v
          from selected s
          join knowledge_units u on u.id=s.unit_id
      ), term_frequency as (
        -- Each matched unit's columns travel with its term counts, so scoring
        -- never joins the matched set back to itself: planner estimates for
        -- these CTEs are poor, and a nested-loop self join grew quadratically.
        select m.unit_id,m.document_id,m.unit_type,m.document_revision,
               m.unit_length,t.term,
               sum(coalesce(array_length(entry.positions,1),1))::float8 tf
          from matching m
          cross join lateral unnest(m.v) entry
          join query_forms t on t.form=entry.lexeme
         group by m.unit_id,m.document_id,m.unit_type,m.document_revision,
                  m.unit_length,t.term
      ), scored as (
        select f.unit_id,f.document_id,f.unit_type,f.document_revision,
               sum(ln(1+(c.n-df.df+0.5)/(df.df+0.5)) * f.tf * 2.2 /
                   (f.tf + 1.2*(0.25 + 0.75*f.unit_length/c.average_length))) score
          from term_frequency f
          join document_frequency df using (term)
          cross join corpus c
         group by f.unit_id,f.document_id,f.unit_type,f.document_revision
      )
      select s.document_id id,s.unit_id,s.unit_type,s.document_revision,
             s.score,'lexical:bm25-unit-terms' match_reason
        from scored s
        join knowledge_units u on u.id=s.unit_id
       -- Of equal passages of a document, the one that comes first in it.
       order by s.score desc,s.document_id,u.structural_order,s.unit_id
       limit $3
      `,
    [
      scope.spaceId,
      JSON.stringify(input.terms.map(({ forms }) => forms)),
      input.limit,
      scope.rawAuthorizationJson,
      scope.documentScopeJson,
    ],
  );
  return result.rows;
}

/**
 * Weighted full-text ranking of documents and their best unit that have every
 * term of the question, in any of its forms. With `orTerms` the query is that
 * tsquery instead; claims
 * and rules only, unless `unitOnly` asks for up to `unitsPerDocument`
 * matching units of any document.
 */
export async function searchLexicalKnowledgeDocuments(
  db: Postgres,
  scope: KnowledgeRetrievalScope,
  input: {
    query: string;
    terms: readonly SearchTerm[];
    limit: number;
    orTerms: string | null;
    unitOnly: boolean;
    unitsPerDocument: number;
    /** Ranks TABLE_ROW structured context; an experimental library option. */
    structuredRowContext: boolean;
  },
): Promise<LexicalCandidateRow[]> {
  const {
    vaultFilter,
    lifecycleClause,
    trustClause,
    documentScopeClause,
    modeClause,
    rawAuthorizationClause,
  } = knowledgeRetrievalScopeSql(scope);
  const structuredRowLexicalContext = input.structuredRowContext;
  const unitLexicalSearchVector = (alias: string) =>
    structuredRowLexicalContext
      ? `${alias}.lexical_augmented_search_vector`
      : `${alias}.lexical_search_vector`;
  const structuredRowContextScoreSql = structuredRowLexicalContext
    ? " + ts_rank_cd(u.lexical_context_vector,d.terms)"
    : "";
  const structuredRowContextMatchSql = structuredRowLexicalContext
    ? "u.lexical_context_vector @@ d.terms"
    : "false";
  const result = await db.pool.query<LexicalCandidateRow>(
    `
          with query as (
            -- As it was typed, so that a hyphenated identifier or a version is
            -- read as it was in the documents, or by its words in any form.
            select case when $6::text is null
                        then plainto_tsquery('simple', akp_search_text($2))
                             || to_tsquery('simple', $9)
                        else to_tsquery('simple', akp_search_text($6))
                   end terms,
                   plainto_tsquery(
                     'simple',
                     akp_search_text(akp_lexical_symbol_text($2))
                   ) symbol_terms
          ), eligible_documents as (
            select d.id,d.current_revision,d.lexical_external_id_vector,
                   d.lexical_alias_vector,d.lexical_title_vector,
                   d.lexical_path_vector,d.lexical_body_vector,
                   d.lexical_search_vector,d.lexical_symbol_vector,
                   i.lexical_revision index_revision,
                   query.terms,query.symbol_terms
              from knowledge_documents d
              join vault_index_revisions i
                on i.space_id=d.space_id and i.vault_id=d.vault_id
               and i.lexical_revision=i.corpus_revision
              cross join query
             where d.space_id=$1
               ${vaultFilter("d.")}
               and d.lifecycle ${lifecycleClause}
               and ${trustClause("d.")}
               and d.refresh_status not in ('STALE_BLOCKED','INVALID')
               and ($6::text is null or $7::boolean or d.type in ('claim','rule','decision-rule'))
               ${documentScopeClause("d.", 5)}
               ${modeClause("d.")}
               ${rawAuthorizationClause("d.", 4)}
               and (
                 d.lexical_search_vector @@ query.terms
                 or d.lexical_symbol_vector @@ query.symbol_terms
                 or exists (
                   select 1
                     from knowledge_units matching_unit
                    where matching_unit.document_id=d.id
                      and matching_unit.space_id=d.space_id
                      and matching_unit.vault_id=d.vault_id
                      and matching_unit.corpus_revision=i.lexical_revision
                      and matching_unit.lifecycle ${lifecycleClause}
                      and ${trustClause("matching_unit.")}
                      and (
                        ${unitLexicalSearchVector("matching_unit")} @@ query.terms
                        or matching_unit.lexical_symbol_vector @@ query.symbol_terms
                      )
                 )
               )
          ), scored as (
            select d.id,best_unit.unit_id,best_unit.unit_type,
                   d.current_revision document_revision,
                   32 * ts_rank_cd(d.lexical_external_id_vector,d.terms) +
                   28 * ts_rank_cd(d.lexical_alias_vector,d.terms) +
                   20 * ts_rank_cd(d.lexical_title_vector,d.terms) +
                   24 * ts_rank_cd(d.lexical_path_vector,d.terms) +
                    2 * ts_rank_cd(d.lexical_body_vector,d.terms) +
                   case
                     when not (d.lexical_search_vector @@ d.terms)
                      and d.lexical_symbol_vector @@ d.symbol_terms
                     then 26 * ts_rank_cd(
                       d.lexical_symbol_vector,
                       d.symbol_terms
                     )
                     else 0
                   end +
                   coalesce(best_unit.unit_score,0) score,
                   case
                     when d.lexical_external_id_vector @@ d.terms
                       then 'lexical:external-id-terms'
                     when d.lexical_alias_vector @@ d.terms
                       then 'lexical:alias-terms'
                     when d.lexical_path_vector @@ d.terms
                       then 'lexical:path-terms'
                     when d.lexical_title_vector @@ d.terms
                       then 'lexical:title-terms'
                     when d.lexical_symbol_vector @@ d.symbol_terms
                      and not (d.lexical_search_vector @@ d.terms)
                       then 'lexical:symbol-terms'
                     when best_unit.heading_match
                       then 'lexical:heading-terms'
                     when best_unit.unit_match
                       then 'lexical:unit-terms'
                     when best_unit.context_match
                       then 'lexical:structured-context-terms'
                     when best_unit.symbol_match
                       then 'lexical:symbol-terms'
                     else 'lexical:body-terms'
                   end match_reason
              from eligible_documents d
              left join lateral (
                select u.id unit_id,u.unit_type,
                       12 * ts_rank_cd(u.lexical_heading_vector,d.terms) +
                        8 * ts_rank_cd(u.lexical_unit_vector,d.terms) +
                            ts_rank_cd(u.lexical_body_vector,d.terms)${structuredRowContextScoreSql} +
                       case
                         when not (${unitLexicalSearchVector("u")} @@ d.terms)
                          and u.lexical_symbol_vector @@ d.symbol_terms
                         then 10 * ts_rank_cd(
                           u.lexical_symbol_vector,
                           d.symbol_terms
                         )
                         else 0
                       end unit_score,
                       u.lexical_heading_vector @@ d.terms heading_match,
                       u.lexical_unit_vector @@ d.terms unit_match,
                       ${structuredRowContextMatchSql} context_match,
                       u.lexical_symbol_vector @@ d.symbol_terms symbol_match
                  from knowledge_units u
                 where u.document_id=d.id
                   and u.corpus_revision=d.index_revision
                   and u.lifecycle ${lifecycleClause}
                   and ${trustClause("u.")}
                   and (
                     not $7::boolean
                     or ${unitLexicalSearchVector("u")} @@ d.terms
                   )
                  order by u.container_only,unit_score desc,u.structural_order,u.id
                 -- Strict and claim-only lexical retrieval keep their original
                 -- one-unit/document behavior. Only the opt-in 2-of-N unit
                 -- recall may expose a second, distinct unit from the same
                 -- authorized SOURCE document for downstream admission.
                 limit case when $7::boolean then $8::integer else 1 end
              ) best_unit on true
             where not $7::boolean or best_unit.unit_id is not null
          )
          select id,unit_id,unit_type,document_revision,score,match_reason
            from scored
           order by score desc,id,unit_id nulls last
           limit $3
          `,
    [
      scope.spaceId,
      input.query,
      input.limit,
      scope.rawAuthorizationJson,
      scope.documentScopeJson,
      input.orTerms,
      input.unitOnly,
      input.unitsPerDocument,
      everyTerm(input.terms),
    ],
  );
  return result.rows;
}
