-- People approving their own work is a team policy of its own (owner decision
-- 2026-12-20): REVIEW_PERSON_SELF_APPROVAL (default ALLOW, in application
-- code) says whether a person may approve a proposal written by themselves or
-- by one of their agents. No stored rule changes, so every vault keeps
-- today's behaviour until an admin denies it.
alter table team_governance_policies
  drop constraint team_governance_policies_action_check;
alter table team_governance_policies
  add constraint team_governance_policies_action_check
  check (action in (
    'COMMENT','TRANSITION','CLOSE','CREATE_ISSUE','REQUEST_REVIEWERS',
    'MERGE_PULL_REQUEST','CLOSE_PULL_REQUEST','REVIEW_DECISION',
    'REVIEW_SELF_APPROVAL','REVIEW_PERSON_SELF_APPROVAL',
    'PERSON_TOKEN_GOVERNANCE'
  ));

alter table team_governance_policies
  drop constraint team_governance_policies_grant_decisions;
alter table team_governance_policies
  add constraint team_governance_policies_grant_decisions
  check (
    action not in (
      'REVIEW_DECISION','REVIEW_SELF_APPROVAL','REVIEW_PERSON_SELF_APPROVAL',
      'PERSON_TOKEN_GOVERNANCE'
    )
    or decision in ('ALLOW','DENY')
  );

-- The rule is about people, so it never names an agent principal.
alter table team_governance_policies
  add constraint team_governance_policies_person_rule_has_no_agent
  check (
    action<>'REVIEW_PERSON_SELF_APPROVAL' or agent_principal_id is null
  );
