-- BM25 needs each unit's length and the corpus average. Reading them from the
-- unit's tsvector detoasts every authorized unit on every search, so the cost
-- grew with the corpus. The length is stored next to the vector, computed by
-- the same expression, and search reads full vectors only for units the GIN
-- index selects.
alter table knowledge_units
  add column if not exists lexical_bm25_length integer
  generated always as (
    length(to_tsvector('simple', regexp_replace(body, '[^[:alnum:]]+', ' ', 'g')))
  ) stored;
