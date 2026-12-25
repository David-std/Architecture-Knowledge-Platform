-- Model work that a person's connected assistant does instead of a model of
-- the server. A space chooses it for a role like any other provider; each
-- call becomes a task that waits here until an assistant answers it.
alter table space_model_roles drop constraint if exists space_model_roles_provider_kind_check;
alter table space_model_roles
  add constraint space_model_roles_provider_kind_check
  check (provider_kind in ('OLLAMA_LOCAL','ANTHROPIC','OPENAI_COMPATIBLE','ASSISTANT'));
alter table source_screenings drop constraint if exists source_screenings_provider_kind_check;
alter table source_screenings
  add constraint source_screenings_provider_kind_check
  check (provider_kind in ('OLLAMA_LOCAL','ANTHROPIC','ASSISTANT'));
alter table source_classifications drop constraint if exists source_classifications_provider_kind_check;
alter table source_classifications
  add constraint source_classifications_provider_kind_check
  check (provider_kind in ('OLLAMA_LOCAL','ANTHROPIC','ASSISTANT'));

create table model_tasks (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references spaces(id) on delete cascade,
  vault_id uuid not null references vaults(id) on delete cascade,
  role text not null,
  -- The exact request: the same call finds the answer it already has.
  request_hash text not null check (request_hash ~ '^[a-f0-9]{64}$'),
  title text not null check (char_length(title) between 1 and 300),
  instructions text not null,
  material text not null,
  answer_schema jsonb not null,
  -- A question of a person, which only an assistant of theirs answers. Null
  -- is work of the vault, for any assistant allowed to do it.
  requested_by uuid references users(id) on delete cascade,
  taken_by uuid references principals(id) on delete set null,
  taken_until timestamptz,
  answer jsonb,
  -- What the assistant says it is. Declared, never verified.
  declared_model text check (char_length(declared_model) <= 100),
  answered_by uuid references principals(id) on delete set null,
  answered_at timestamptz,
  created_at timestamptz not null default now(),
  asked_at timestamptz not null default now(),
  check ((answer is null) = (answered_at is null))
);
create unique index model_tasks_request_idx on model_tasks(
  vault_id, role, request_hash,
  coalesce(requested_by, '00000000-0000-0000-0000-000000000000'::uuid)
);
create index model_tasks_waiting_idx on model_tasks(vault_id, created_at)
  where answer is null;
