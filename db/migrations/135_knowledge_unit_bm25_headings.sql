-- A question often names the document or the section that holds its answer,
-- while the unit with the answer (a table cell, a short paragraph) does not
-- repeat that name. BM25 therefore counts the words of a unit's heading path,
-- which starts with the document title, together with those of its body.
-- Both columns stay generated from the same expression.
drop index if exists knowledge_units_lexical_bm25_vector_idx;

alter table knowledge_units
  drop column if exists lexical_bm25_vector,
  drop column if exists lexical_bm25_length;

alter table knowledge_units
  add column lexical_bm25_vector tsvector
  generated always as (
    to_tsvector('simple', regexp_replace(
      akp_lexical_array_text(heading_path) || ' ' || body,
      '[^[:alnum:]]+', ' ', 'g'))
  ) stored,
  add column lexical_bm25_length integer
  generated always as (
    length(to_tsvector('simple', regexp_replace(
      akp_lexical_array_text(heading_path) || ' ' || body,
      '[^[:alnum:]]+', ' ', 'g')))
  ) stored;

create index knowledge_units_lexical_bm25_vector_idx
  on knowledge_units using gin (lexical_bm25_vector);
