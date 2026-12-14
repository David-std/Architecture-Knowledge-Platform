-- Withhold provider projections whose authenticated point read no longer
-- returns them.
--
-- A missing point read can mean deletion, archival or lost visibility for the
-- connector credential. The projection is retained for a later recheck but
-- must not be served while the credential cannot see it. Explicit provider
-- deletions still become DELETED_TOMBSTONE through the sequenced inbox.
alter table source_connector_objects
  drop constraint if exists source_connector_objects_lifecycle_check;

alter table source_connector_objects
  add constraint source_connector_objects_lifecycle_check
  check (lifecycle in ('ACTIVE','WITHHELD','DELETED_TOMBSTONE'));

-- Identifies one withholding episode so the restore event that returns the
-- object to ACTIVE is idempotent per episode. Any applied provider event
-- clears it.
alter table source_connector_objects
  add column if not exists provider_withheld_at timestamptz;

alter table source_connector_objects
  drop constraint if exists source_connector_objects_withheld_at_check;

alter table source_connector_objects
  add constraint source_connector_objects_withheld_at_check
  check ((lifecycle='WITHHELD') = (provider_withheld_at is not null));

-- Withheld projections stay in the bounded recheck rotation.
drop index if exists source_connector_objects_provider_recheck_idx;

create index if not exists source_connector_objects_provider_recheck_idx
  on source_connector_objects(
    connector_id,
    provider_last_checked_at nulls first,
    updated_at,
    object_id
  )
  where lifecycle in ('ACTIVE','WITHHELD');

comment on column source_connector_objects.provider_withheld_at is
  'Start of the current withholding episode; set only while lifecycle is WITHHELD.';
