-- Causal ordering looks up a delivery's parent event and the parent's delivery
-- by `event_id::text = causation_id` (causation ids are text). Without an
-- expression index each lookup scans the outbox, so claiming and summarising
-- deliveries grew with the whole delivery history (about 75 s per summary at
-- 30,000 deliveries). These indexes make each lookup an index probe.
create index if not exists event_outbox_event_id_text_idx
  on event_outbox ((event_id::text));

create index if not exists event_deliveries_event_id_text_consumer_idx
  on event_deliveries ((event_id::text), consumer_name, status);
