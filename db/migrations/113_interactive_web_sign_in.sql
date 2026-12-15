-- Web (human) sessions are created only by interactive human sign-in: a local
-- account password or an OIDC identity provider. An API token can no longer be
-- exchanged for a Web session (owner decision 2026-12-14).
--
-- 1. Every open session was created by exchanging an API token. That route is
--    removed, so the sessions it issued are revoked once here; rows are kept
--    for audit. New sessions record how the person signed in and their idle
--    timeout, and the database refuses an active session of any other kind.
update web_sessions
   set revoked_at = now()
 where revoked_at is null;

alter table web_sessions
  add column authentication_method text not null default 'TOKEN_EXCHANGE',
  add column idle_timeout_minutes integer not null default 30
    check (idle_timeout_minutes between 5 and 720);

alter table web_sessions
  alter column authentication_method drop default,
  add constraint web_sessions_interactive_sign_in
    check (
      authentication_method in ('PASSWORD', 'OIDC')
      or (authentication_method = 'TOKEN_EXCHANGE' and revoked_at is not null)
    );

-- 2. Local account passwords use the existing users.password_hash column,
--    which no release has written. New values must be the self-describing
--    scrypt format; existing values are left untouched (NOT VALID).
alter table users
  add column password_updated_at timestamptz;

alter table users
  add constraint users_password_hash_format
    check (
      password_hash is null
      or password_hash ~ '^scrypt\$ln=[0-9]+,r=[0-9]+,p=[0-9]+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$'
    ) not valid;

-- 3. Failed sign-in attempts per account (hash of the normalized e-mail, so an
--    unknown address is throttled exactly like a known one) and per client
--    address. Lockout grows exponentially and decays after a quiet period.
create table sign_in_throttle (
  scope text not null check (scope in ('ACCOUNT', 'ADDRESS')),
  subject_hash text not null check (subject_hash ~ '^[a-f0-9]{64}$'),
  failure_count integer not null check (failure_count >= 0),
  last_failure_at timestamptz not null,
  locked_until timestamptz,
  primary key (scope, subject_hash)
);

-- 4. Every sign-in attempt, successful or not. The account is identified by
--    its hash unless the attempt resolved to a known user.
create table authentication_events (
  id bigserial primary key,
  occurred_at timestamptz not null default now(),
  method text not null
    check (method in ('PASSWORD', 'OIDC', 'TOKEN_EXCHANGE')),
  outcome text not null
    check (outcome in ('SUCCEEDED', 'FAILED', 'THROTTLED', 'REJECTED')),
  reason text,
  user_id uuid references users(id) on delete set null,
  account_hash text check (account_hash is null or account_hash ~ '^[a-f0-9]{64}$'),
  web_session_id uuid references web_sessions(id) on delete set null,
  remote_address text,
  user_agent text
);

create index authentication_events_user_idx
  on authentication_events(user_id, occurred_at desc);
create index authentication_events_occurred_idx
  on authentication_events(occurred_at desc);

-- 5. OIDC authorization requests in flight. The state is stored as a hash;
--    the browser binding (an HttpOnly cookie on the browser that started the
--    sign-in) is stored as a hash; the nonce and PKCE verifier live only until
--    the request is consumed or expires.
create table oidc_sign_in_requests (
  state_hash text primary key check (state_hash ~ '^[a-f0-9]{64}$'),
  browser_binding_hash text not null
    check (browser_binding_hash ~ '^[a-f0-9]{64}$'),
  nonce text not null,
  code_verifier text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);

create index oidc_sign_in_requests_expiry_idx
  on oidc_sign_in_requests(expires_at);

-- 6. An identity provider subject bound to an existing user. Users are never
--    created from an identity provider.
create table user_identity_links (
  issuer text not null,
  subject text not null,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  last_sign_in_at timestamptz,
  primary key (issuer, subject)
);

create index user_identity_links_user_idx on user_identity_links(user_id);
