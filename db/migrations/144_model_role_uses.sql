-- Whether the model chosen for a task of a space really does it: when it last
-- answered, and when and why it last failed. One row for each task, of the
-- model in use; nothing of what was asked or answered.
create table model_role_uses (
  space_id uuid not null references spaces(id) on delete cascade,
  role text not null check (role ~ '^[A-Z_]{1,40}$'),
  model text not null,
  last_ok_at timestamptz,
  last_failed_at timestamptz,
  last_error text check (length(last_error) <= 100),
  primary key (space_id, role)
);
