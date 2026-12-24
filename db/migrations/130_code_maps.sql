-- The map of a repository's code, made where the repository is and sent
-- without its source: names, signatures, documentation and who uses what.
alter table projects alter column root_path drop not null;

create table code_maps (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  commit_sha text not null check (commit_sha ~ '^[a-f0-9]{40}$'),
  -- Made with changes that no commit has yet.
  dirty boolean not null default false,
  content_hash text not null check (content_hash ~ '^[a-f0-9]{64}$'),
  -- The map as gzipped JSON; it is read whole or not at all.
  content bytea not null,
  files integer not null check (files >= 0),
  symbols integer not null check (symbols >= 0),
  made_by uuid references principals(id) on delete set null,
  created_at timestamptz not null default now(),
  -- The last time it was sent; the newest is the one in use.
  current_since timestamptz not null default now(),
  unique (project_id, content_hash)
);
create index code_maps_current_idx on code_maps(project_id, current_since desc);
