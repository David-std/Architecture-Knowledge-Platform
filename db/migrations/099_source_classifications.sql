-- Proposed knowledge kinds of ingested sources (ADR 0005 D3). A proposal is
-- advisory organization: it never changes trust, review state, permissions or
-- the original, and the compiler still decides within the profile's allowed
-- kinds. A proposal belongs to one source revision, one classifier and one
-- active profile revision, so a change to any of them classifies again.
alter table space_model_roles drop constraint if exists space_model_roles_role_check;
alter table space_model_roles
  add constraint space_model_roles_role_check
  check (role in ('ANSWER_WRITER', 'SOURCE_SCREENING', 'DOCUMENT_CLASSIFIER'));

create table if not exists source_classifications (
  source_id uuid not null references sources(id) on delete cascade,
  source_hash text not null,
  classifier_key text not null check (classifier_key ~ '^[a-f0-9]{64}$'),
  profile_hash text not null,
  profile_revision_id uuid,
  space_id uuid not null references spaces(id) on delete cascade,
  provider_kind text not null check (provider_kind in ('OLLAMA_LOCAL', 'ANTHROPIC')),
  model text not null,
  prompt_version text not null,
  outcome text not null check (outcome in ('CLASSIFIED', 'UNKNOWN', 'FAILED')),
  -- Every candidate kind the classifier scored, highest first.
  labels jsonb not null default '[]'::jsonb,
  selected text[] not null default '{}',
  language text,
  classified_at timestamptz not null default now(),
  primary key (source_id, source_hash, classifier_key, profile_hash)
);
create index if not exists source_classifications_space_idx
  on source_classifications(space_id, classified_at desc);

-- A reviewer's kinds for one source revision; they win over any proposal.
create table if not exists source_classification_decisions (
  source_id uuid not null references sources(id) on delete cascade,
  source_hash text not null,
  kinds text[] not null,
  note text not null check (length(note) between 1 and 500),
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz not null default now(),
  primary key (source_id, source_hash)
);
