-- Advisory screening of ingested documents for attempts to control the AI
-- agents that later read them. Results never delete or block the original:
-- they are signals shown on citations and, when a knowledge base asks for it,
-- keep flagged documents away from the answer Writer.
alter table space_model_roles drop constraint if exists space_model_roles_role_check;
alter table space_model_roles
  add constraint space_model_roles_role_check
  check (role in ('ANSWER_WRITER', 'SOURCE_SCREENING'));

-- One row per document revision (content hash) and screener (provider, model,
-- digest and prompt version). A changed document or screener is screened anew.
create table if not exists source_screenings (
  document_id uuid not null references knowledge_documents(id) on delete cascade,
  content_hash text not null,
  screener_key text not null check (screener_key ~ '^[a-f0-9]{64}$'),
  space_id uuid not null references spaces(id) on delete cascade,
  provider_kind text not null check (provider_kind in ('OLLAMA_LOCAL', 'ANTHROPIC')),
  model text not null,
  prompt_version text not null,
  outcome text not null check (outcome in ('CLEAR', 'FLAGGED', 'FAILED')),
  findings jsonb not null default '[]'::jsonb,
  screened_at timestamptz not null default now(),
  primary key (document_id, content_hash, screener_key)
);
create index if not exists source_screenings_space_idx
  on source_screenings(space_id, screened_at desc);

-- A reviewer's decision for one document revision overrides the screener,
-- for example to clear a security guide that quotes an attack.
create table if not exists source_screening_overrides (
  document_id uuid not null references knowledge_documents(id) on delete cascade,
  content_hash text not null,
  outcome text not null check (outcome in ('CLEAR', 'FLAGGED')),
  note text not null check (length(note) between 1 and 500),
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz not null default now(),
  primary key (document_id, content_hash)
);
