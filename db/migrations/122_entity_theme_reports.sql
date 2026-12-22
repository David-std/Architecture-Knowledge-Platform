-- Themes of a knowledge base (beta): communities over its entity graph at two
-- levels, and the short report a model wrote for each. They replace the
-- document community index, which held only projections of Git-derived rows
-- (056: lifecycle DERIVED_INDEX, citable=false) that any index rebuild wrote
-- again; nothing authoritative is dropped.
drop table if exists community_index_memberships;
drop table if exists community_index_communities;
drop table if exists community_index_revisions;

-- A space may choose the model that writes theme reports.
alter table space_model_roles drop constraint if exists space_model_roles_role_check;
alter table space_model_roles
  add constraint space_model_roles_role_check
  check (role in ('ANSWER_WRITER', 'SOURCE_SCREENING', 'DOCUMENT_CLASSIFIER', 'RELATION_EXTRACTOR', 'EVIDENCE_READER', 'COMMUNITY_SUMMARY'));

create table knowledge_entity_themes (
  vault_id uuid not null references vaults(id) on delete cascade,
  space_id uuid not null references spaces(id),
  -- The graph revision the themes were detected at.
  graph_revision text not null,
  -- Hash of the level and the member names: stable across rebuilds.
  theme_key text not null check (theme_key <> ''),
  level text not null check (level in ('BROAD','SUB')),
  parent_key text,
  ordinal integer not null check (ordinal >= 0),
  -- Normalized entity names, most connected first.
  entity_keys text[] not null,
  -- What the report would be written from; null until a summary model is
  -- chosen. The report with this hash, if any, is the theme's current one.
  content_hash text,
  lifecycle text not null default 'DERIVED_INDEX'
    check (lifecycle = 'DERIVED_INDEX'),
  primary key (vault_id, theme_key),
  check ((level = 'BROAD') = (parent_key is null))
);

-- Reports outlive a detection: a theme whose members, passages and model did
-- not change finds its report again by hash. A report is never evidence and
-- never cited; its statements only name the passages an answer may read.
create table knowledge_theme_reports (
  vault_id uuid not null references vaults(id) on delete cascade,
  space_id uuid not null references spaces(id),
  content_hash text not null check (content_hash <> ''),
  -- EMPTY: no statement survived validation. WITHHELD: a source, space or
  -- profile policy forbids the space's model from reading the passages.
  status text not null check (status in ('READY','EMPTY','FAILED','WITHHELD')),
  title text,
  -- [{"text","support":[{"documentId","unitKey","bodySha256"}]}]
  statements jsonb not null default '[]'::jsonb
    check (jsonb_typeof(statements) = 'array'),
  model text not null,
  prompt_version text not null,
  attempts integer not null default 1 check (attempts > 0),
  error_code text,
  lifecycle text not null default 'DERIVED_INDEX'
    check (lifecycle = 'DERIVED_INDEX'),
  citable boolean not null default false check (citable = false),
  written_at timestamptz not null default now(),
  primary key (vault_id, content_hash),
  check ((status = 'READY') = (title is not null and statements <> '[]'::jsonb))
);

-- One row per vault: progress an operator can read.
create table knowledge_theme_builds (
  vault_id uuid primary key references vaults(id) on delete cascade,
  space_id uuid not null references spaces(id),
  graph_revision text not null,
  theme_count integer not null default 0 check (theme_count >= 0),
  detected_at timestamptz not null default now(),
  -- Held by the worker that is writing reports for the vault.
  lease_owner text,
  lease_expires_at timestamptz
);
