-- Visual page retrieval (ADR 0008): one embedding per rendered page of a PDF
-- or per image source, in the image-text space of a SigLIP-family encoder.
-- Page images live in the object store; rows carry the source's scope so
-- retrieval enforces the same vault and permissions as every other channel.
create table if not exists visual_page_embeddings (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references spaces(id),
  vault_id uuid not null references vaults(id),
  source_id uuid not null references sources(id),
  source_sha256 text not null,
  page integer not null check (page >= 1),
  width integer not null check (width > 0),
  height integer not null check (height > 0),
  image_sha256 text not null,
  image_object_key text not null,
  provider text not null,
  model text not null,
  model_revision text not null,
  dimensions integer not null check (dimensions between 1 and 2000),
  embedding vector not null,
  created_at timestamptz not null default now(),
  unique (source_id, page, model, model_revision)
);

create index if not exists visual_page_embeddings_scope_idx
  on visual_page_embeddings (space_id, vault_id, model, model_revision);
