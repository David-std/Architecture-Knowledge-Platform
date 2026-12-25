-- A connection is one application of one person (an assistant, a terminal)
-- that signed in once. Its token is long lived and says only who it is; to
-- work in a base it is exchanged for an agent credential of that base that
-- lasts an hour, so every rule about agent principals applies unchanged.
create table agent_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  -- AGENT works as an agent of the person; PERSON holds an API token of theirs.
  kind text not null check (kind in ('AGENT','PERSON')),
  client_name text not null check (char_length(client_name) between 1 and 120),
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  allowed_actions text[] not null default '{}',
  -- Null: every base the person can read, now and later.
  vault_ids uuid[],
  api_token_id uuid references api_tokens(id) on delete cascade,
  -- Days without use after which it stops working; each use starts them over.
  lifetime_days integer not null check (lifetime_days between 1 and 365),
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  revoked_at timestamptz,
  check ((kind='PERSON') = (api_token_id is not null))
);
create index agent_connections_user_idx
  on agent_connections(user_id, created_at desc);

alter table principals
  add column connection_id uuid references agent_connections(id) on delete set null;
create index principals_connection_idx on principals(connection_id, vault_id)
  where connection_id is not null;

-- Signing in from a program that cannot open a browser of its own: it shows a
-- short code, and the person approves it in the console.
create table device_sign_ins (
  id uuid primary key default gen_random_uuid(),
  device_code_hash text not null unique check (device_code_hash ~ '^[a-f0-9]{64}$'),
  user_code text not null unique check (user_code ~ '^[A-Z]{4}-[A-Z]{4}$'),
  kind text not null check (kind in ('AGENT','PERSON')),
  client_name text not null check (char_length(client_name) between 1 and 120),
  remote_address text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  decided_at timestamptz,
  user_id uuid references users(id) on delete cascade,
  approved boolean,
  allowed_actions text[] not null default '{}',
  vault_ids uuid[],
  lifetime_days integer check (lifetime_days between 1 and 365),
  consumed_at timestamptz
);
create index device_sign_ins_expiry_idx on device_sign_ins(expires_at);

-- The longest an agent may go without use in a space, set by who runs it.
alter table spaces add column agent_lifetime_days integer not null default 365
  check (agent_lifetime_days between 1 and 365);

-- Whether agents may add sources is a decision of each base.
alter table team_governance_policies
  drop constraint team_governance_policies_action_check;
alter table team_governance_policies
  add constraint team_governance_policies_action_check check (action in (
    'COMMENT','TRANSITION','CLOSE','CREATE_ISSUE','REQUEST_REVIEWERS',
    'MERGE_PULL_REQUEST','CLOSE_PULL_REQUEST','REVIEW_DECISION',
    'REVIEW_SELF_APPROVAL','REVIEW_PERSON_SELF_APPROVAL',
    'PERSON_TOKEN_GOVERNANCE','AGENT_SOURCE_SUBMISSION'
  ));
alter table team_governance_policies
  drop constraint team_governance_policies_grant_decisions;
alter table team_governance_policies
  add constraint team_governance_policies_grant_decisions check (
    action not in (
      'REVIEW_DECISION','REVIEW_SELF_APPROVAL','REVIEW_PERSON_SELF_APPROVAL',
      'PERSON_TOKEN_GOVERNANCE','AGENT_SOURCE_SUBMISSION'
    )
    or decision in ('ALLOW','DENY')
  );
