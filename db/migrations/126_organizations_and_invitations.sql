-- People of an organization. The role is about the organization itself
-- (creating spaces, managing its people); it gives no access to what its
-- spaces hold, which stays with space and base memberships.
create table organization_memberships (
  organization_id uuid not null references organizations(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('OWNER','ADMIN','MEMBER')),
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);
create index organization_memberships_user_idx
  on organization_memberships(user_id);

-- Whoever administers every space of an organization already runs it.
insert into organization_memberships(organization_id, user_id, role)
select s.organization_id, m.user_id,
       case when count(distinct m.space_id)
                   filter (where m.role='ADMIN' and m.path_prefix is null)
                 = (select count(*) from spaces every
                     where every.organization_id=s.organization_id)
            then 'OWNER' else 'MEMBER' end
  from memberships m
  join spaces s on s.id=m.space_id
 where m.role<>'SERVICE_ACCOUNT'
 group by s.organization_id, m.user_id;

-- An invitation is a link that works once. Only its hash is kept.
create table invitations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  space_id uuid not null references spaces(id) on delete cascade,
  email text not null check (email = lower(email) and position('@' in email) > 1),
  space_role text not null
    check (space_role in ('VIEWER','CONTRIBUTOR','CURATOR','REVIEWER','ARCHITECT','ADMIN')),
  -- [{"vaultId": uuid, "role": role}]: bases the person gets of their own.
  vault_grants jsonb not null default '[]'::jsonb
    check (jsonb_typeof(vault_grants)='array'),
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  created_by_user_id uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by_user_id uuid references users(id) on delete set null,
  revoked_at timestamptz,
  check (accepted_at is null or revoked_at is null)
);
create index invitations_space_idx on invitations(space_id, created_at desc);
-- One open invitation per person and space; a new one replaces it.
create unique index invitations_open_uniq on invitations(space_id, email)
  where accepted_at is null and revoked_at is null;

-- Belonging to a space is belonging to its organization, however the
-- membership was created.
create function memberships_join_organization() returns trigger
language plpgsql as $$
begin
  if new.role <> 'SERVICE_ACCOUNT' then
    insert into organization_memberships(organization_id, user_id, role)
    select s.organization_id, new.user_id, 'MEMBER'
      from spaces s where s.id = new.space_id
    on conflict do nothing;
  end if;
  return new;
end $$;
create trigger memberships_join_organization
  after insert on memberships
  for each row execute function memberships_join_organization();
