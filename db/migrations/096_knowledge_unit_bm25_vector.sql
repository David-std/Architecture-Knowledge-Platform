-- Okapi BM25 ranking of knowledge units for natural-language questions.
-- The body is folded to alphanumeric words before the 'simple' parser runs, so
-- Markdown links, paths and punctuation do not form compound tokens that a
-- question never contains. Generated from the body; never edited directly.
alter table knowledge_units
  add column if not exists lexical_bm25_vector tsvector
  generated always as (
    to_tsvector('simple', regexp_replace(body, '[^[:alnum:]]+', ' ', 'g'))
  ) stored;

create index if not exists knowledge_units_lexical_bm25_vector_idx
  on knowledge_units using gin (lexical_bm25_vector);
