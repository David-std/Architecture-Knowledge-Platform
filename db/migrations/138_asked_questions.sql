-- Every question asked for an answer, from when it starts: writing one costs
-- minutes or money, and whoever asked may leave, or be cut, before it is
-- ready. Only its own person or agent reads it, and only the latest are kept.
create table asked_questions (
  id uuid primary key,
  principal_id uuid not null references principals(id) on delete cascade,
  space_id uuid not null references spaces(id) on delete cascade,
  vault_id uuid references vaults(id) on delete cascade,
  question text not null,
  request jsonb not null,
  state text not null default 'RUNNING'
    check (state in ('RUNNING','WAITING','DONE','FAILED')),
  http_status integer,
  response jsonb,
  started_at timestamptz not null default now(),
  -- Whoever writes the answer says it is alive; silence means it was cut.
  alive_at timestamptz not null default now(),
  finished_at timestamptz
);
create index asked_questions_of_principal_idx
  on asked_questions(principal_id,started_at desc);
