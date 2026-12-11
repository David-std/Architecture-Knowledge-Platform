-- A source may forbid paid model processing (NO_PAID), as it may forbid
-- external processing (model_residency). Like residency, the policy only
-- becomes more restrictive when identical bytes are ingested again, and every
-- model stage that reads the source must honour it.
alter table sources
  add column if not exists model_cost_policy text not null default 'PAID_ALLOWED';

alter table sources drop constraint if exists sources_model_cost_policy_check;
alter table sources
  add constraint sources_model_cost_policy_check
  check (model_cost_policy in ('NO_PAID', 'PAID_ALLOWED'));

-- Preserve NO_PAID intent from document-intelligence jobs created before the
-- policy became a source field.
update sources s
   set model_cost_policy='NO_PAID'
 where exists (
   select 1
     from ingest_jobs j
    where j.stage_outputs->>'sourceId'=s.id::text
      and j.payload #>> '{documentIntelligence,costPolicy}'='NO_PAID'
 );

comment on column sources.model_cost_policy is
  'Whether paid model providers may process this immutable source.';

-- A classifier that the source's data boundary forbids records WITHHELD with
-- the reason instead of receiving the text; a permitted classifier (another
-- key) still classifies the source.
alter table source_classifications
  add column if not exists withheld_reason text;

alter table source_classifications drop constraint if exists source_classifications_outcome_check;
alter table source_classifications
  add constraint source_classifications_outcome_check
  check (outcome in ('CLASSIFIED', 'UNKNOWN', 'FAILED', 'WITHHELD'));

alter table source_classifications drop constraint if exists source_classifications_withheld_reason_check;
alter table source_classifications
  add constraint source_classifications_withheld_reason_check
  check (
    (outcome = 'WITHHELD') = (withheld_reason is not null)
    and (withheld_reason is null or withheld_reason in (
      'SOURCE_LOCAL_ONLY', 'SOURCE_ORG_APPROVED', 'SOURCE_NO_PAID',
      'PROFILE_RESIDENCY'))
  );
