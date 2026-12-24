-- Credentials of external tools that a person pastes in the console. Only
-- ciphertext is kept here; the key that opens it lives in the server's
-- environment and never in the database or its backups.
create table provider_credentials (
  id uuid primary key,
  space_id uuid not null references spaces(id) on delete cascade,
  provider text not null check (provider in ('jira','linear','github')),
  sealed bytea not null,
  -- Whose account it is, as the tool itself said when it was checked.
  account text not null check (char_length(account) between 1 and 300),
  created_by uuid references users(id) on delete set null,
  checked_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index provider_credentials_space_idx on provider_credentials(space_id);
