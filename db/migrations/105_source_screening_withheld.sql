-- Source screening honours each source's own data boundary, as classification
-- does (migration 104). A document is bound by the strictest boundary of the
-- sources its evidence comes from. A screener that boundary forbids records
-- WITHHELD with the reason instead of reading the document; the document's
-- effective screening stays NOT_SCREENED.
alter table source_screenings
  add column if not exists withheld_reason text;

alter table source_screenings drop constraint if exists source_screenings_outcome_check;
alter table source_screenings
  add constraint source_screenings_outcome_check
  check (outcome in ('CLEAR', 'FLAGGED', 'FAILED', 'WITHHELD'));

alter table source_screenings drop constraint if exists source_screenings_withheld_reason_check;
alter table source_screenings
  add constraint source_screenings_withheld_reason_check
  check (
    (outcome = 'WITHHELD') = (withheld_reason is not null)
    and (withheld_reason is null or withheld_reason in (
      'SOURCE_LOCAL_ONLY', 'SOURCE_ORG_APPROVED', 'SOURCE_NO_PAID'))
  );
