-- Governed write-back to GitHub issues and pull requests.
--
-- GitHub joins Jira Cloud and Linear on the same write intents. GitHub has no
-- workflow states, so a GitHub write-back connector names the labels AKP uses
-- for its work state; Jira and Linear connectors keep none.

alter table ticket_write_intents
  drop constraint ticket_write_intents_provider_check;

alter table ticket_write_intents
  add constraint ticket_write_intents_provider_check
  check (provider in ('jira','linear','github'));

alter table ticket_write_back_connectors
  add column work_state_labels jsonb
    constraint ticket_write_back_connectors_work_state_labels_check
    check (
      work_state_labels is null
      or (
        jsonb_typeof(work_state_labels)='object'
        and work_state_labels->>'inProgress' ~ '^[A-Za-z0-9][A-Za-z0-9:._/-]{0,49}$'
        and work_state_labels->>'completed' ~ '^[A-Za-z0-9][A-Za-z0-9:._/-]{0,49}$'
        and lower(work_state_labels->>'inProgress')
            <> lower(work_state_labels->>'completed')
      )
    );

comment on column ticket_write_back_connectors.work_state_labels is
  'GitHub only: {"inProgress","completed"} label names AKP applies for its work state. Null for Jira and Linear.';
