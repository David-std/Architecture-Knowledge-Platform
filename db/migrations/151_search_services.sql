-- A base may give two parts of its search to a hosted service: turning text
-- into vectors and putting the first results in order.

-- The key a base uses with each service. It goes only to that address, and it
-- stays while the settings or the index in use need it.
create table vault_service_keys (
  vault_id uuid not null references vaults(id) on delete cascade,
  base_url text not null check (base_url ~ '^https://'),
  credential_ref text not null check (credential_ref ~ '^STORED_[0-9A-F]{32}$'),
  primary key (vault_id, base_url)
);

-- How the last call of each part went, for whoever chose it.
create table vault_service_uses (
  vault_id uuid not null references vaults(id) on delete cascade,
  task text not null check (task in ('EMBEDDING','RERANKER')),
  model text not null,
  last_ok_at timestamptz,
  last_failed_at timestamptz,
  last_error text check (length(last_error) <= 100),
  primary key (vault_id, task)
);

-- Documents with some evidence from a source that only allows processing here
-- or no paid model: their text is not sent to any service.
create view documents_kept_here as
  select de.document_id
    from document_evidence de
    join evidence e on e.id=de.evidence_id
    join sources s on s.id=e.source_id
   where s.model_residency<>'EXTERNAL_ALLOWED' or s.model_cost_policy='NO_PAID'
  union
  select d.id
    from knowledge_documents d
    join sources s
      on s.vault_id=d.vault_id and s.id::text=d.frontmatter->>'source_id'
   where s.model_residency<>'EXTERNAL_ALLOWED' or s.model_cost_policy='NO_PAID';

-- An index made by a service is whole without them: they are found by words.
create or replace function akp_embedding_generation_is_complete(
  p_generation_id uuid
)
returns boolean
language sql
stable
as $function$
  with target as (
    select id,space_id,vault_id,corpus_revision,dimensions,input_strategy,
           configuration_version
      from embedding_generations
     where id=p_generation_id
  ),
  eligible as (
    select u.id,u.content_hash,
           akp_embedding_unit_input_hash(t.input_strategy,u.id,d.title,u.heading_path,u.body,u.locator) input_hash
      from target t
      join knowledge_units u
        on u.space_id=t.space_id
       and u.vault_id=t.vault_id
       and u.corpus_revision=t.corpus_revision
      join knowledge_documents d on d.id=u.document_id
     where u.embedding_eligible=true
       and u.lifecycle in ('ACTIVE','DISPUTED','SUPERSEDED')
       and d.lifecycle in ('ACTIVE','DISPUTED','SUPERSEDED')
       and d.refresh_status not in ('STALE_BLOCKED','INVALID')
       and (t.configuration_version not like 'service-v1@%'
            or not exists (select 1 from documents_kept_here k
                            where k.document_id=d.id))
  ),
  counts as (
    select
      (select count(*) from target) target_count,
      (select count(*) from eligible) expected,
      (
        select count(*)
          from target t
          join unit_embeddings e on e.generation_id=t.id
          join eligible u
            on u.id=e.unit_id and u.content_hash=e.content_hash
           and u.input_hash=e.input_hash
         where e.embedding_dimensions=t.dimensions
      ) matching,
      (
        select count(*)
          from target t
          join unit_embeddings e on e.generation_id=t.id
      ) stored
  )
  select coalesce(
    target_count=1 and expected=matching and expected=stored,
    false
  )
    from counts;
$function$;
