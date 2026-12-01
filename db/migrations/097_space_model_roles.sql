-- Which model provider each team space uses for a model role (for example the
-- answer Writer). Credentials are never stored: credential_env names the
-- server environment variable that holds the key, restricted by the API to
-- provider-key names. Local providers are limited to loopback addresses.
create table if not exists space_model_roles (
  space_id uuid not null references spaces(id) on delete cascade,
  role text not null check (role in ('ANSWER_WRITER')),
  provider_kind text not null check (provider_kind in ('OLLAMA_LOCAL', 'ANTHROPIC')),
  model text not null,
  model_digest text,
  base_url text,
  credential_env text,
  options jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references users(id) on delete set null,
  primary key (space_id, role)
);
