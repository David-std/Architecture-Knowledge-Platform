-- Entity graph projection (HippoRAG-style retrieval channel). Entities and
-- facts are derived from approved `entity_relations` frontmatter; mentions link
-- each entity to the knowledge units whose text contains its name. All rows are
-- a DERIVED_INDEX rebuilt per vault and graph revision: they rank candidates
-- and are never evidence, support or citation authority.
create table if not exists knowledge_entities (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references spaces(id),
  vault_id uuid not null references vaults(id) on delete cascade,
  graph_revision text not null,
  entity_key text not null check (entity_key <> ''),
  display_name text not null,
  aliases text[] not null default '{}',
  -- Name tokens and their five-character stems; query linking selects by overlap.
  match_keys text[] not null default '{}',
  -- ENTITY is a named thing; CONCEPT a defined idea, method, theory or principle.
  node_kind text not null default 'ENTITY'
    check (node_kind in ('ENTITY','CONCEPT')),
  -- A definition sentence copied verbatim from a document and located in one
  -- of its units. It is shown for navigation and is citable only through
  -- that unit, never as model-written evidence.
  definition_quote text,
  definition_unit_id uuid references knowledge_units(id) on delete set null,
  -- Read only while both locator columns are present.
  definition_document_id uuid references knowledge_documents(id) on delete set null,
  fact_count integer not null default 0 check (fact_count >= 0),
  mention_count integer not null default 0 check (mention_count >= 0),
  lifecycle text not null default 'DERIVED_INDEX'
    check (lifecycle = 'DERIVED_INDEX'),
  created_at timestamptz not null default now(),
  unique (vault_id, graph_revision, entity_key)
);

create index if not exists knowledge_entities_scope_idx
  on knowledge_entities (space_id, vault_id, graph_revision);
create index if not exists knowledge_entities_match_keys_idx
  on knowledge_entities using gin (match_keys);

create table if not exists knowledge_entity_facts (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references spaces(id),
  vault_id uuid not null references vaults(id) on delete cascade,
  graph_revision text not null,
  subject_entity_id uuid not null references knowledge_entities(id) on delete cascade,
  relation text not null,
  object_entity_id uuid not null references knowledge_entities(id) on delete cascade,
  -- Provenance: the approved document whose frontmatter states the fact.
  document_id uuid not null references knowledge_documents(id) on delete cascade,
  document_revision text not null,
  statement text not null,
  lifecycle text not null default 'DERIVED_INDEX'
    check (lifecycle = 'DERIVED_INDEX'),
  check (subject_entity_id <> object_entity_id)
);

create index if not exists knowledge_entity_facts_subject_idx
  on knowledge_entity_facts (subject_entity_id);
create index if not exists knowledge_entity_facts_object_idx
  on knowledge_entity_facts (object_entity_id);
create index if not exists knowledge_entity_facts_document_idx
  on knowledge_entity_facts (document_id);

create table if not exists knowledge_entity_mentions (
  entity_id uuid not null references knowledge_entities(id) on delete cascade,
  unit_id uuid not null references knowledge_units(id) on delete cascade,
  document_id uuid not null references knowledge_documents(id) on delete cascade,
  space_id uuid not null references spaces(id),
  vault_id uuid not null references vaults(id) on delete cascade,
  graph_revision text not null,
  -- The unit's document states a fact about the entity.
  fact_source boolean not null default false,
  primary key (entity_id, unit_id)
);

create index if not exists knowledge_entity_mentions_unit_idx
  on knowledge_entity_mentions (unit_id);
create index if not exists knowledge_entity_mentions_document_idx
  on knowledge_entity_mentions (document_id);

-- One row per vault: the graph revision the entity graph was last built at.
create table if not exists knowledge_entity_graph_builds (
  vault_id uuid primary key references vaults(id) on delete cascade,
  space_id uuid not null references spaces(id),
  graph_revision text not null,
  entity_count integer not null default 0,
  fact_count integer not null default 0,
  mention_count integer not null default 0,
  built_at timestamptz not null default now()
);
