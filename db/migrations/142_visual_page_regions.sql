-- A drawing is lost in the picture of its whole page (ADR 0008): each one is
-- embedded besides on its own, with its place in the page. Region 0 is the
-- page. A page of words is found by its words and has no row.
alter table visual_page_embeddings
  add column region_index integer not null default 0 check (region_index >= 0),
  add column region jsonb;
alter table visual_page_embeddings
  drop constraint visual_page_embeddings_source_id_page_model_model_revision_key;
create unique index visual_page_embeddings_region_key
  on visual_page_embeddings (source_id, page, region_index, model, model_revision);
