-- Search ignores accents: "politica" finds "Política" and the other way round.
-- People leave accents out when they type, and the words of a question were
-- compared letter by letter with those of the documents.
--
-- Accents are removed from both sides before the 'simple' parser runs, with
-- PostgreSQL's own Unicode normalization, so no extension is needed. Text
-- without accents gives exactly the same vectors as before. The text itself
-- is never changed: only the derived search columns are.

create or replace function akp_search_text(value text)
returns text
language sql
immutable
strict
parallel safe
as $function$
  select pg_catalog.normalize(
    pg_catalog.regexp_replace(
      pg_catalog.normalize(value, 'NFD'), '[\u0300-\u036f]+', '', 'g'
    ),
    'NFC'
  )
$function$;

-- Repeats the expression above instead of calling it: a restore fills the
-- generated columns with an empty search path, where the call would not
-- resolve.
create or replace function akp_search_vector(value text)
returns tsvector
language sql
immutable
strict
parallel safe
as $function$
  select pg_catalog.to_tsvector(
    'pg_catalog.simple'::pg_catalog.regconfig,
    pg_catalog.normalize(
      pg_catalog.regexp_replace(
        pg_catalog.normalize(value, 'NFD'), '[\u0300-\u036f]+', '', 'g'
      ),
      'NFC'
    )
  )
$function$;

comment on function akp_search_text(text) is
  'Text as search compares it: without accents.';
comment on function akp_search_vector(text) is
  'Search vector of a text with the simple configuration and without accents.';

-- Every lexical_* column keeps its own expression, with the function above in
-- place of to_tsvector. One statement per table, so each is rewritten once.
do $migration$
declare
  target record;
  index_definition text;
begin
  for target in
    select attribute.attrelid::regclass as table_name,
           string_agg(
             format('drop column %I', attribute.attname),
             ', ' order by attribute.attnum
           ) as drops,
           string_agg(
             format(
               'add column %I %s generated always as (%s) stored',
               attribute.attname,
               format_type(attribute.atttypid, attribute.atttypmod),
               replace(
                 pg_get_expr(definition.adbin, definition.adrelid),
                 'to_tsvector(''simple''::regconfig, ',
                 'akp_search_vector('
               )
             ),
             ', ' order by attribute.attnum
           ) as additions,
           array_agg(
             format(
               'comment on column %s.%I is %L',
               attribute.attrelid::regclass,
               attribute.attname,
               col_description(attribute.attrelid, attribute.attnum)
             ) order by attribute.attnum
           ) as comments,
           (select array_agg(pg_get_indexdef(entry.indexrelid)
                             order by entry.indexrelid)
              from pg_index entry
             where entry.indrelid = attribute.attrelid
               and entry.indkey::smallint[] && array_agg(attribute.attnum)
           ) as indexes
      from pg_attribute attribute
      join pg_attrdef definition
        on definition.adrelid = attribute.attrelid
       and definition.adnum = attribute.attnum
     where attribute.attrelid in (
             'knowledge_documents'::regclass, 'knowledge_units'::regclass
           )
       and attribute.attgenerated = 's'
       and attribute.attname like 'lexical\_%'
       and not attribute.attisdropped
     group by attribute.attrelid
  loop
    execute format('alter table %s %s', target.table_name, target.drops);
    execute format('alter table %s %s', target.table_name, target.additions);
    foreach index_definition in array target.indexes || target.comments loop
      execute index_definition;
    end loop;
  end loop;
end
$migration$;

drop index if exists source_projection_unit_body_lexical_idx;
create index source_projection_unit_body_lexical_idx
  on source_projection_units using gin (akp_search_vector(body));
