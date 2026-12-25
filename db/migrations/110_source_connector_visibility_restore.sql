-- Point-read restores of withheld or provider-deleted projections.
--
-- A provider can make an object visible again without a newer version: Linear
-- restores an issue from trash without bumping updatedAt, so the visible
-- version is older than the tombstone's archive timestamp. A restore event is
-- recorded only by the authenticated provider-pull sync when a point read
-- proves the object visible, and names the projection sequence it restores.
-- It applies only while that exact WITHHELD or DELETED_TOMBSTONE projection is
-- still current; an ordinary stale observation can never resurrect a
-- tombstone.
alter table source_connector_events
  add column if not exists restores_source_sequence bigint;

alter table source_connector_events
  drop constraint if exists source_connector_events_restore_check;

alter table source_connector_events
  add constraint source_connector_events_restore_check
  check (
    restores_source_sequence is null
    or (restores_source_sequence > 0 and operation='UPSERT')
  );

comment on column source_connector_events.restores_source_sequence is
  'Projection sequence a point-read restore supersedes; null for ordinary observations.';
