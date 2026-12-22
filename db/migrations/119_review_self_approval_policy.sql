-- Deciding reviews and approving one's own proposal are separate team
-- policies: REVIEW_SELF_APPROVAL (default DENY, in application code) says
-- whether an agent principal may approve a proposal written by itself, its
-- owner or another agent of the same owner. No stored rule changes, so a
-- vault that allowed REVIEW_DECISION starts with self-approval denied.
alter table team_governance_policies
  drop constraint team_governance_policies_action_check;
alter table team_governance_policies
  add constraint team_governance_policies_action_check
  check (action in (
    'COMMENT','TRANSITION','CLOSE','CREATE_ISSUE','REQUEST_REVIEWERS',
    'MERGE_PULL_REQUEST','CLOSE_PULL_REQUEST','REVIEW_DECISION',
    'REVIEW_SELF_APPROVAL','PERSON_TOKEN_GOVERNANCE'
  ));

alter table team_governance_policies
  drop constraint team_governance_policies_grant_decisions;
alter table team_governance_policies
  add constraint team_governance_policies_grant_decisions
  check (
    action not in ('REVIEW_DECISION','REVIEW_SELF_APPROVAL','PERSON_TOKEN_GOVERNANCE')
    or decision in ('ALLOW','DENY')
  );
