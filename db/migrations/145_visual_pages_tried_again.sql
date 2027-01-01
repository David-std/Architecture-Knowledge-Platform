-- The images of a document that could not be prepared are tried again: what
-- happened the last time is looked up among the few events that say it.
create index ingest_job_events_visual_pages_idx
  on ingest_job_events (job_id, id)
  where event_type in ('VISUAL_PAGES_EMBEDDED', 'VISUAL_PAGES_FAILED');
