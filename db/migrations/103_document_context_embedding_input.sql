-- Opt-in `document-context-v1` embedding input. Each passage is prefixed with
-- its document title, the document's opening text, the source place recorded
-- by the renderer (page, slide, sheet, table, row) and its section. A passage
-- extracted from page 7 thereby keeps the party, product or site that page 1
-- introduces. Existing body-v1 and title-heading-v1 generations keep exactly
-- the same input text and fingerprints; only the per-unit dispatch is new.
-- `packages/retrieval/src/embedding-input.ts` mirrors these functions.
-- The completeness check counts superseded editions, as migration 102 does.

create or replace function akp_embedding_locator_number(p_locator jsonb,p_key text)
returns text language sql immutable parallel safe as $function$
  select case when jsonb_typeof(p_locator->p_key)='number' then
    case when (p_locator->>p_key)::numeric>0
          and (p_locator->>p_key)::numeric=trunc((p_locator->>p_key)::numeric)
          and (p_locator->>p_key)::numeric<=9007199254740991
      then ((p_locator->>p_key)::numeric)::bigint::text end
  end;
$function$;

create or replace function akp_embedding_locator_text(p_locator jsonb)
returns text language sql immutable parallel safe as $function$
  select array_to_string(array[
    'page '||akp_embedding_locator_number(p_locator,'page'),
    'slide '||akp_embedding_locator_number(p_locator,'slide'),
    case when jsonb_typeof(p_locator->'sheet')='string' and p_locator->>'sheet'<>''
      then 'sheet '||left(p_locator->>'sheet',64) end,
    'table '||akp_embedding_locator_number(p_locator,'table'),
    'row '||akp_embedding_locator_number(p_locator,'row')
  ],', ');
$function$;

-- The first embeddable paragraph of the unit's document revision, ASCII
-- whitespace folded and capped at 200 code points. The unit that supplies the
-- lead does not repeat it.
create or replace function akp_embedding_document_lead(p_unit_id uuid)
returns text language sql stable parallel safe as $function$
  select coalesce((
    select case when l.id=u.id then ''
      else left(btrim(regexp_replace(l.body,
        '['||chr(9)||chr(10)||chr(11)||chr(12)||chr(13)||' ]+',' ','g')),200) end
      from knowledge_units u
      join knowledge_units l
        on l.document_id=u.document_id and l.corpus_revision=u.corpus_revision
     where u.id=p_unit_id and l.unit_type='PARAGRAPH' and l.embedding_eligible
     order by l.structural_order,l.id
     limit 1),'');
$function$;

create or replace function akp_embedding_strategy_is_contextual(p_strategy text)
returns boolean language sql immutable parallel safe as $function$
  select right(p_strategy,length('+title-heading-v1'))='+title-heading-v1'
      or right(p_strategy,length('+document-context-v1'))='+document-context-v1';
$function$;

-- Takes the already joined unit and document columns, so body-v1 and
-- title-heading-v1 rows cost no extra lookup; only the new recipe reads the
-- document lead.
create or replace function akp_embedding_unit_input_text(
  p_strategy text,p_unit_id uuid,p_title text,p_headings text[],p_body text,
  p_locator jsonb
) returns text language sql stable parallel safe as $function$
  select case
    when right(p_strategy,length('+document-context-v1'))='+document-context-v1' then
      'Document: '||left(coalesce(p_title,''),160)
      ||coalesce(E'\nAbout: '||nullif(akp_embedding_document_lead(p_unit_id),''),'')
      ||coalesce(E'\nLocation: '||nullif(akp_embedding_locator_text(p_locator),''),'')
      ||coalesce(E'\nSection: '||nullif(right(array_to_string(
          case when p_headings[1]=p_title then p_headings[2:]
               else p_headings end,' > '),240),''),'')
      ||E'\n\n'||p_body
    else akp_embedding_passage_input_text(p_strategy,p_title,p_headings,p_body)
  end;
$function$;

create or replace function akp_embedding_unit_input_hash(
  p_strategy text,p_unit_id uuid,p_title text,p_headings text[],p_body text,
  p_locator jsonb
) returns text language sql stable parallel safe as $function$
  select encode(digest(convert_to(akp_embedding_unit_input_text(
    p_strategy,p_unit_id,p_title,p_headings,p_body,p_locator),'UTF8'),'sha256'),'hex');
$function$;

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

create or replace function akp_validate_unit_embedding_statement()
returns trigger
language plpgsql
as $function$
declare
  violation text;
begin
  with checked as (
    select
      n.id,
      case
        when g.id is null then 'EMBEDDING_GENERATION_NOT_FOUND'
        when g.status <> 'BUILDING' then 'GENERATION_NOT_BUILDING'
        when u.id is null then 'KNOWLEDGE_UNIT_NOT_FOUND'
        when u.space_id is distinct from g.space_id
          or u.vault_id is distinct from g.vault_id
          or u.corpus_revision is distinct from g.corpus_revision
          then 'EMBEDDING_SCOPE_MISMATCH'
        when n.content_hash is distinct from u.content_hash
          then 'EMBEDDING_CONTENT_HASH_MISMATCH'
        when (n.input_hash is not null and n.input_hash is distinct from akp_embedding_unit_input_hash(g.input_strategy,u.id,d.title,u.heading_path,u.body,u.locator)) or (n.input_hash is null and akp_embedding_strategy_is_contextual(g.input_strategy))
          then 'EMBEDDING_INPUT_HASH_MISMATCH'
        when u.embedding_eligible is not true
          then 'EMBEDDING_UNIT_NOT_ELIGIBLE'
        when n.embedding_dimensions is distinct from g.dimensions
          or vector_dims(n.embedding) is distinct from g.dimensions
          then 'EMBEDDING_DIMENSION_MISMATCH'
        when lower(btrim(coalesce(g.normalization,''))) = 'l2'
          and (vector_norm(n.embedding) is null
            or abs(vector_norm(n.embedding) - 1.0) > 1e-4)
          then 'EMBEDDING_NORMALIZATION_MISMATCH'
        else null
      end as violation,
      case
        when g.id is null then 1
        when g.status <> 'BUILDING' then 2
        when u.id is null then 3
        when u.space_id is distinct from g.space_id
          or u.vault_id is distinct from g.vault_id
          or u.corpus_revision is distinct from g.corpus_revision
          then 4
        when n.content_hash is distinct from u.content_hash then 5
        when (n.input_hash is not null and n.input_hash is distinct from akp_embedding_unit_input_hash(g.input_strategy,u.id,d.title,u.heading_path,u.body,u.locator)) or (n.input_hash is null and akp_embedding_strategy_is_contextual(g.input_strategy)) then 6
        when u.embedding_eligible is not true then 7
        when n.embedding_dimensions is distinct from g.dimensions
          or vector_dims(n.embedding) is distinct from g.dimensions
          then 8
        when lower(btrim(coalesce(g.normalization,''))) = 'l2'
          and (vector_norm(n.embedding) is null
            or abs(vector_norm(n.embedding) - 1.0) > 1e-4)
          then 9
        else 99
      end as priority
    from new_unit_embeddings n
    left join embedding_generations g on g.id=n.generation_id
    left join knowledge_units u on u.id=n.unit_id
    left join knowledge_documents d on d.id=u.document_id
  )
  select checked.violation
    into violation
    from checked
   where checked.violation is not null
   order by checked.priority,checked.id
   limit 1;

  if violation is not null then
    raise exception '%', violation;
  end if;

  -- A single set-based compatibility write avoids per-vector metadata lookups.
  -- Its UPDATE trigger sees non-null fingerprints and does not recurse further.
  if exists(select 1 from new_unit_embeddings where input_hash is null) then
    update unit_embeddings e
       set input_hash=akp_embedding_unit_input_hash(g.input_strategy,u.id,d.title,u.heading_path,u.body,u.locator)
      from new_unit_embeddings n
      join embedding_generations g on g.id=n.generation_id
      join knowledge_units u on u.id=n.unit_id
      join knowledge_documents d on d.id=u.document_id
     where e.id=n.id and e.input_hash is null;
  end if;
  return null;
end;
$function$;
