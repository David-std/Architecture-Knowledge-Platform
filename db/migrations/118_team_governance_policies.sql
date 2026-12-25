-- Team governance policies (owner decision 2026-12-20: security is each
-- team's call). Every governed action that used to be a fixed rule becomes a
-- policy an admin can relax or tighten, with audit. AKP keeps secure defaults
-- in application code; a missing row means "use the default".
--
-- One store replaces ticket_write_back_policies:
--   * vault rules (vault_id set, agent_principal_id null),
--   * per-agent rules (vault_id and agent_principal_id set),
--   * space rules (vault_id null, agent_principal_id null), used only by the
--     person API token governance toggle.
-- Existing ticket write-back rules are copied unchanged before the old table
-- is dropped.

create table team_governance_policies (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references spaces(id) on delete cascade,
  vault_id uuid,
  agent_principal_id uuid references principals(id) on delete cascade,
  action text not null check (action in (
    'COMMENT','TRANSITION','CLOSE','CREATE_ISSUE','REQUEST_REVIEWERS',
    'MERGE_PULL_REQUEST','CLOSE_PULL_REQUEST','REVIEW_DECISION',
    'PERSON_TOKEN_GOVERNANCE'
  )),
  decision text not null check (decision in ('ALLOW','REQUIRE_APPROVAL','DENY')),
  updated_by_user_id uuid references users(id) on delete set null,
  updated_by_principal_id uuid references principals(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint team_governance_policies_vault_scope_fk
    foreign key(space_id,vault_id) references vaults(space_id,id)
    on delete cascade,
  -- An agent rule always names the vault it applies in.
  constraint team_governance_policies_agent_needs_vault
    check (agent_principal_id is null or vault_id is not null),
  -- The person-token toggle is a space setting; every other action is a
  -- vault or per-agent setting.
  constraint team_governance_policies_scope_matches_action
    check (
      (action='PERSON_TOKEN_GOVERNANCE' and vault_id is null and agent_principal_id is null)
      or (action<>'PERSON_TOKEN_GOVERNANCE' and vault_id is not null)
    ),
  -- Grants that have no approval step are on or off.
  constraint team_governance_policies_grant_decisions
    check (
      action not in ('REVIEW_DECISION','PERSON_TOKEN_GOVERNANCE')
      or decision in ('ALLOW','DENY')
    )
);

create unique index team_governance_policies_space_rule_uniq
  on team_governance_policies(space_id,action)
  where vault_id is null;
create unique index team_governance_policies_vault_rule_uniq
  on team_governance_policies(vault_id,action)
  where vault_id is not null and agent_principal_id is null;
create unique index team_governance_policies_agent_rule_uniq
  on team_governance_policies(vault_id,agent_principal_id,action)
  where agent_principal_id is not null;

comment on table team_governance_policies is
  'Team-editable decisions for governed actions (ticket write-back, review decisions by agents, person API token governance). A missing row means the secure default in application code.';

insert into team_governance_policies(
  space_id,vault_id,agent_principal_id,action,decision,
  updated_by_user_id,updated_by_principal_id,created_at,updated_at
)
select space_id,vault_id,agent_principal_id,action_type,decision,
       updated_by_user_id,updated_by_principal_id,created_at,updated_at
  from ticket_write_back_policies;

drop table ticket_write_back_policies;

-- Write intents: new governed actions requested by an agent principal.
alter table ticket_write_intents
  drop constraint ticket_write_intents_action_type_check;
alter table ticket_write_intents
  add constraint ticket_write_intents_action_type_check
  check (action_type in (
    'COMMENT','TRANSITION','CLOSE','CREATE_ISSUE','REQUEST_REVIEWERS',
    'MERGE_PULL_REQUEST','CLOSE_PULL_REQUEST'
  ));

alter table ticket_write_intents
  drop constraint ticket_write_intents_reason_check;
alter table ticket_write_intents
  add constraint ticket_write_intents_reason_check
  check (reason in ('CLAIM_ACQUIRED','HANDOFF','VERIFIED_COMPLETION','AGENT_REQUEST'));

-- Typed parameters of an agent-requested action (issue title and body,
-- reviewer logins, expected head commit). Never ticket text.
alter table ticket_write_intents
  add column action_parameters jsonb not null default '{}'::jsonb
    constraint ticket_write_intents_action_parameters_check
    check (jsonb_typeof(action_parameters)='object');

alter table ticket_write_intents
  drop constraint ticket_write_intents_target_matches_action;
alter table ticket_write_intents
  add constraint ticket_write_intents_target_matches_action
  check (
    (action_type='COMMENT' and target_category is null and comment_body is not null)
    or (action_type='TRANSITION' and target_category='IN_PROGRESS' and comment_body is null)
    or (action_type in ('CLOSE','MERGE_PULL_REQUEST','CLOSE_PULL_REQUEST')
        and target_category='DONE' and comment_body is null)
    or (action_type in ('CREATE_ISSUE','REQUEST_REVIEWERS')
        and target_category is null and comment_body is null)
  );

-- Closing no longer always needs a person: a team may ALLOW it. What stays
-- fixed is that an intent the policy held for approval never runs without a
-- recorded decision, whatever the action.
alter table ticket_write_intents
  drop constraint ticket_write_intents_close_requires_decision;
alter table ticket_write_intents
  add constraint ticket_write_intents_approval_requires_decision
  check (
    policy_decision<>'REQUIRE_APPROVAL'
    or status in ('PENDING_APPROVAL','DENIED')
    or decided_by_principal_id is not null
  );

create index ticket_write_intents_request_idx
  on ticket_write_intents(agent_principal_id,created_at desc)
  where reason='AGENT_REQUEST';

-- Per-connector settings of the new actions: allowed issue-creation targets
-- (Jira project keys, Linear team ids, GitHub repositories), the Jira issue
-- type and the GitHub merge method.
alter table ticket_write_back_connectors
  add column action_settings jsonb not null default '{}'::jsonb
    constraint ticket_write_back_connectors_action_settings_check
    check (
      jsonb_typeof(action_settings)='object'
      and (
        not action_settings ? 'mergeMethod'
        or action_settings->>'mergeMethod' in ('merge','squash','rebase')
      )
    );

comment on column ticket_write_back_connectors.action_settings is
  '{"createIssueTargets":[...],"jiraIssueType":"Task","mergeMethod":"merge|squash|rebase"}; validated by the API.';
