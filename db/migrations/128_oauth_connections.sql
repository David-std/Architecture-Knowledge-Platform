-- Applications that sign in through the browser (OAuth 2.1 with PKCE), such as
-- the assistants that speak MCP. They register themselves, which grants
-- nothing: a person still approves each connection at the console.
create table oauth_clients (
  id uuid primary key default gen_random_uuid(),
  client_name text not null check (char_length(client_name) between 1 and 120),
  redirect_uris text[] not null
    check (cardinality(redirect_uris) between 1 and 10),
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);
create index oauth_clients_last_used_idx on oauth_clients(last_used_at);

-- The same request a program makes with a code on screen; the person is sent
-- back to the application with a code of its own instead.
alter table device_sign_ins
  add column oauth_client_id uuid references oauth_clients(id) on delete cascade,
  add column redirect_uri text,
  add column code_challenge text check (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  add column oauth_state text check (char_length(oauth_state) <= 2000),
  add column authorization_code_hash text unique
    check (authorization_code_hash ~ '^[a-f0-9]{64}$'),
  add constraint device_sign_ins_oauth_whole check (
    (oauth_client_id is null and redirect_uri is null
      and code_challenge is null and oauth_state is null
      and authorization_code_hash is null)
    or (oauth_client_id is not null and redirect_uri is not null
      and code_challenge is not null and kind='AGENT')
  );
