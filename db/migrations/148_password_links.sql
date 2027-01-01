-- A link that whoever owns an organization gives, once, to a person of it who
-- forgot their password. Only its hash is kept.
create table password_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  organization_id uuid not null references organizations(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  created_by_user_id uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
-- One open link for each person; a new one takes its place.
create unique index password_links_open_uniq on password_links(user_id)
  where used_at is null;
