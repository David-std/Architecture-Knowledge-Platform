-- What was done in a project and why: what a person asked for, what was
-- tried, what came out, what was decided and what was left aside. The
-- assistant writes it as it works and the next one finds it. It is not
-- approved knowledge and never goes to Git by itself.
create table history_conversations (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references spaces(id) on delete cascade,
  vault_id uuid not null references vaults(id) on delete cascade,
  principal_id uuid not null references principals(id) on delete cascade,
  title text not null check (length(title) between 1 and 200),
  -- [{"by":"PERSON"|"AGENT","at":null|"…","text":"…"}], without credentials.
  messages jsonb not null check (jsonb_typeof(messages)='array'),
  -- A whole conversation is of whoever had it until they share it.
  visibility text not null default 'ME' check (visibility in ('ME','TEAM')),
  -- Its first message, by which the same one is known when it has grown.
  beginning text not null,
  -- The code its client gives it, which knows it better when there is one.
  session text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index history_conversations_beginning_idx
  on history_conversations(vault_id,beginning);
create index history_conversations_session_idx
  on history_conversations(vault_id,session) where session is not null;
create index history_conversations_vault_idx
  on history_conversations(vault_id,created_at desc);

create table history_entries (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references spaces(id) on delete cascade,
  vault_id uuid not null references vaults(id) on delete cascade,
  principal_id uuid not null references principals(id) on delete cascade,
  title text not null check (length(title) between 1 and 200),
  -- asked, done, results, decisions, pending and references.
  content jsonb not null check (jsonb_typeof(content)='object'),
  -- What its writer asked AKP on the way and what it found, noted by AKP.
  consulted jsonb not null default '[]'::jsonb
    check (jsonb_typeof(consulted)='array'),
  visibility text not null default 'TEAM' check (visibility in ('ME','TEAM')),
  conversation_id uuid references history_conversations(id) on delete set null,
  happened_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  search_text text not null default '',
  search_vector tsvector
    generated always as (akp_search_vector(search_text)) stored
);
create index history_entries_vault_idx
  on history_entries(vault_id,happened_at desc);
create index history_entries_search_idx
  on history_entries using gin(search_vector);

-- An entry can be corrected; what it said before is not lost.
create table history_entry_versions (
  entry_id uuid not null references history_entries(id) on delete cascade,
  version integer not null,
  principal_id uuid references principals(id) on delete set null,
  title text not null,
  content jsonb not null,
  replaced_at timestamptz not null default now(),
  primary key (entry_id,version)
);

-- The decisions of an entry that were proposed as approved knowledge, with
-- what was compared before.
create table history_proposals (
  review_id uuid not null references reviews(id) on delete cascade,
  entry_id uuid not null references history_entries(id) on delete cascade,
  decision integer not null check (decision >= 0),
  kind text not null check (kind in ('decision','policy')),
  evaluation jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  primary key (review_id,decision)
);
create index history_proposals_entry_idx on history_proposals(entry_id);

-- Until when each person is up to date with a base, they and their agents.
create table history_news_seen (
  principal_id uuid not null references principals(id) on delete cascade,
  vault_id uuid not null references vaults(id) on delete cascade,
  seen_until timestamptz not null,
  primary key (principal_id,vault_id)
);
