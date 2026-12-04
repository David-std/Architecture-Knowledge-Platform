-- A superseded edition stays retrievable while it is published, so a
-- question about that edition can be answered (Search returns it as an
-- exploratory hit, never as admitted evidence). Its units are embedded like
-- current ones: without vectors it was reachable only by lexical match and
-- ranked below unrelated current passages. Generation completeness counts the
-- same units the embedding index builds.

create or replace function akp_embedding_generation_is_complete(
  p_generation_id uuid
)
returns boolean
language sql
stable
as $function$
  with target as (
    select id,space_id,vault_id,corpus_revision,dimensions,input_strategy
      from embedding_generations
     where id=p_generation_id
  ),
  eligible as (
    select u.id,u.content_hash,
           akp_embedding_passage_input_hash(t.input_strategy,d.title,u.heading_path,u.body) input_hash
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
