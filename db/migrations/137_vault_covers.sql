-- The picture that heads a base: one of the console's own drawings, by name,
-- or an image somebody uploaded. Without a row the base has its own drawing.
create table vault_covers (
  vault_id uuid primary key references vaults(id) on delete cascade,
  design text check (design ~ '^[a-z]{3,24}$'),
  image bytea check (octet_length(image) between 1 and 2097152),
  media_type text check (media_type in ('image/png','image/jpeg','image/webp')),
  changed_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint vault_covers_one_kind check (
    (design is not null and image is null and media_type is null)
    or (design is null and image is not null and media_type is not null)
  )
);
