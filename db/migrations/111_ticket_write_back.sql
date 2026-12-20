-- Governed ticket write-back to Jira Cloud and Linear.
--
-- Write-back is off unless an operator enables it for one provider connector
-- with a write credential reference separate from the read credential. Every
-- write is a durable intent planned from AKP's own coordination records,
-- decided by a per-vault/per-principal policy, re-checked against the ticket
-- before it is sent and recorded with its provider outcome.

create table ticket_write_back_connectors (
  connector_id uuid primary key
    references source_connector_registrations(id) on delete cascade,
  enabled boolean not null default false,
  mode text not null default 'DRY_RUN'
    check (mode in ('DRY_RUN','LIVE')),
  write_credential_ref text not null
    check (write_credential_ref ~ '^[A-Z][A-Z0-9_]{1,127}$'),
  authorization_scheme text not null
    check (authorization_scheme in ('RAW','BASIC','BEARER')),
  configured_by_user_id uuid references users(id) on delete set null,
  configured_by_principal_id uuid references principals(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table ticket_write_back_connectors is
  'Operator opt-in to bounded ticket write-back for one provider connector. The write credential is a reference; secret bytes are never persisted.';

create table ticket_write_back_policies (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null,
  vault_id uuid not null,
  agent_principal_id uuid references principals(id) on delete cascade,
  action_type text not null
    check (action_type in ('COMMENT','TRANSITION','CLOSE')),
  decision text not null
    check (decision in ('ALLOW','REQUIRE_APPROVAL','DENY')),
  updated_by_user_id uuid references users(id) on delete set null,
  updated_by_principal_id uuid references principals(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ticket_write_back_policies_vault_scope_fk
    foreign key(space_id,vault_id) references vaults(space_id,id)
    on delete cascade,
  -- Closing a ticket always needs a human decision in this version.
  constraint ticket_write_back_policies_close_requires_approval
    check (not (action_type='CLOSE' and decision='ALLOW'))
);

create unique index ticket_write_back_policies_vault_rule_uniq
  on ticket_write_back_policies(vault_id,action_type)
  where agent_principal_id is null;
create unique index ticket_write_back_policies_principal_rule_uniq
  on ticket_write_back_policies(vault_id,agent_principal_id,action_type)
  where agent_principal_id is not null;

create table ticket_write_intents (
  id uuid primary key,
  space_id uuid not null,
  vault_id uuid not null,
  connector_id uuid not null
    references source_connector_registrations(id) on delete cascade,
  provider text not null check (provider in ('jira','linear')),
  object_id text not null check (char_length(object_id) between 1 and 512),
  ticket_key text not null check (char_length(ticket_key) between 1 and 512),
  external_ref_id uuid references external_object_refs(id) on delete set null,
  action_type text not null
    check (action_type in ('COMMENT','TRANSITION','CLOSE')),
  target_category text
    check (target_category is null or target_category in ('IN_PROGRESS','DONE')),
  comment_body text
    check (comment_body is null or char_length(comment_body) <= 4000),
  session_id uuid references agent_sessions(id) on delete set null,
  claim_id uuid references workspace_claims(id) on delete set null,
  workspace_event_id bigint,
  evidence_refs jsonb not null default '[]'::jsonb
    check (jsonb_typeof(evidence_refs)='array'),
  agent_user_id uuid references users(id) on delete set null,
  agent_principal_id uuid references principals(id) on delete set null,
  reason text not null
    check (reason in ('CLAIM_ACQUIRED','HANDOFF','VERIFIED_COMPLETION')),
  policy_decision text not null
    check (policy_decision in ('ALLOW','REQUIRE_APPROVAL','DENY')),
  status text not null check (status in (
    'PENDING_APPROVAL','READY','EXECUTING','SUCCEEDED','SKIPPED',
    'CONFLICT','FAILED','DRY_RUN','DENIED','REJECTED'
  )),
  idempotency_key text not null unique
    check (char_length(idempotency_key) between 1 and 800),
  observed jsonb not null default '{}'::jsonb
    check (jsonb_typeof(observed)='object'),
  execution_mode text check (execution_mode is null or execution_mode in ('DRY_RUN','LIVE')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5 check (max_attempts between 1 and 20),
  next_attempt_at timestamptz not null default now(),
  lease_owner text,
  lease_expires_at timestamptz,
  provider_request jsonb
    check (provider_request is null or jsonb_typeof(provider_request)='object'),
  provider_response jsonb
    check (provider_response is null or jsonb_typeof(provider_response)='object'),
  provider_status_code integer,
  outcome_code text check (outcome_code is null or char_length(outcome_code) <= 120),
  decided_by_user_id uuid references users(id) on delete set null,
  decided_by_principal_id uuid references principals(id) on delete set null,
  decision_reason text
    check (decision_reason is null or char_length(decision_reason) <= 2000),
  decided_at timestamptz,
  executed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ticket_write_intents_vault_scope_fk
    foreign key(space_id,vault_id) references vaults(space_id,id)
    on delete cascade,
  constraint ticket_write_intents_target_matches_action
    check (
      (action_type='COMMENT' and target_category is null and comment_body is not null)
      or (action_type='TRANSITION' and target_category='IN_PROGRESS' and comment_body is null)
      or (action_type='CLOSE' and target_category='DONE' and comment_body is null)
    ),
  -- A close can never be executed without a recorded human decision.
  constraint ticket_write_intents_close_requires_decision
    check (
      action_type<>'CLOSE'
      or status in ('PENDING_APPROVAL','DENIED')
      or decided_by_principal_id is not null
    )
);

create index ticket_write_intents_vault_status_idx
  on ticket_write_intents(vault_id,status,created_at desc);
create index ticket_write_intents_due_idx
  on ticket_write_intents(next_attempt_at)
  where status in ('READY','EXECUTING');
create index ticket_write_intents_ticket_idx
  on ticket_write_intents(connector_id,object_id,created_at);

comment on table ticket_write_intents is
  'Durable outbox of governed ticket writes: policy decision, approval, conflict check, provider request and outcome.';

alter table event_outbox
  drop constraint if exists event_outbox_event_type_check;

alter table event_outbox
  add constraint event_outbox_event_type_check
  check (
    event_type in (
      'SourceRegistered',
      'ExtractionRequested',
      'ExtractionCompleted',
      'CompilationRequested',
      'KnowledgeDraftCreated',
      'ValidationRequested',
      'KnowledgePublished',
      'CorpusRevisionPublished',
      'LexicalIndexUpdateRequested',
      'VectorIndexUpdateRequested',
      'GraphIndexUpdateRequested',
      'CodeGraphRefreshRequested',
      'CodeKnowledgeLinkApproved',
      'GraphRevisionBuilt',
      'GraphRevisionActivated',
      'GraphRevisionStale',
      'SourceWithdrawn',
      'EvidenceInvalidated',
      'FactSuperseded',
      'TruthRevisionPublished',
      'DerivedSupportInvalidationRequested',
      'ContextPackInvalidationRequested',
      'ImpactedEvalRunRequested',
      'WorkspaceSessionCreated',
      'WorkspaceSessionUpdated',
      'WorkspaceClaimUpdated',
      'WorkspaceHandoffCreated',
      'WorkspacePromotionRequested',
      'ExternalObjectRefUpserted',
      'OfflineDraftQueued',
      'OfflineDraftReconciled',
      'ContextFabricPeerRegistered',
      'ContextFabricPeerRevoked',
      'PrincipalRevoked',
      'TicketWriteIntentUpdated'
    )
  );
