-- One-time rename of persisted identifiers that carried a delivery-stage
-- label. Rows are kept and counted before and after; nothing is deleted.
--
-- 1. The retired reviewed-proposition table (no longer read or written) keeps
--    its rows under a neutral name, with its constraints and indexes renamed.
-- 2. Query traces written by the bounded question-candidate transformer carry
--    its current id, so readers match only `bounded-question-candidate-probes-v2`.
do $$
declare
  rows_before bigint;
  rows_after bigint;
  item record;
begin
  if to_regclass('public.s2_reviewed_source_propositions') is not null then
    if to_regclass('public.reviewed_source_propositions') is not null then
      raise exception 'REVIEWED_SOURCE_PROPOSITIONS_RENAME_TARGET_EXISTS';
    end if;
    select count(*) into rows_before from s2_reviewed_source_propositions;
    alter table s2_reviewed_source_propositions
      rename to reviewed_source_propositions;
    for item in
      select conname from pg_constraint
      where conrelid = 'public.reviewed_source_propositions'::regclass
        and conname like 's2\_%'
    loop
      execute format(
        'alter table reviewed_source_propositions rename constraint %I to %I',
        item.conname,
        regexp_replace(
          regexp_replace(item.conname, '^s2_reviewed_source_propositions', 'reviewed_source_propositions'),
          '^s2_', 'reviewed_source_propositions_'
        )
      );
    end loop;
    for item in
      select indexname from pg_indexes
      where schemaname = 'public'
        and tablename = 'reviewed_source_propositions'
        and indexname like 's2\_%'
    loop
      execute format(
        'alter index %I rename to %I',
        item.indexname,
        regexp_replace(item.indexname, '^s2_', '')
      );
    end loop;
    select count(*) into rows_after from reviewed_source_propositions;
    if rows_after <> rows_before then
      raise exception 'REVIEWED_SOURCE_PROPOSITIONS_ROW_COUNT_CHANGED';
    end if;
  end if;

  select count(*) into rows_before from retrieval_query_traces;
  update retrieval_query_traces
    set transformer_id = 'bounded-question-candidate-probes-v2'
    where transformer_id = 's2-bounded-question-candidate-probes-v1';
  select count(*) into rows_after from retrieval_query_traces;
  if rows_after <> rows_before
    or exists (
      select 1 from retrieval_query_traces
      where transformer_id = 's2-bounded-question-candidate-probes-v1'
    )
  then
    raise exception 'RETRIEVAL_QUERY_TRACE_TRANSFORMER_RENAME_INCOMPLETE';
  end if;
end $$;

comment on table reviewed_source_propositions is
  'Retired two-human-reviewed proposition rows, kept for audit. Not read or written by the application; dropping them needs a separate migration.';
