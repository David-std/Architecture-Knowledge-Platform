import { randomUUID } from "node:crypto";
import type { Postgres, PostgresPoolClient } from "./index.js";
import { appendOutboxEvent, type OutboxEventRecord } from "./outbox.js";
import {
  vaultGovernancePolicyRules,
  type GovernanceDecisionName,
  type StoredGovernancePolicyRule,
} from "./team-governance-policies.js";

/**
 * Persistence for governed ticket write-back: operator configuration and the
 * durable write intents planned from coordination events or requested by a
 * principal. Each intent is decided by the team governance policy
 * (`team-governance-policies.ts`). The decision rules live in
 * `@akp/contracts` and reach this module through `TicketWritePlanningRules`,
 * so persistence stays structurally compatible without importing them; this
 * module keeps the decisions transactional and audited.
 */

export type TicketWriteAction =
  | "COMMENT"
  | "TRANSITION"
  | "CLOSE"
  | "CREATE_ISSUE"
  | "REQUEST_REVIEWERS"
  | "MERGE_PULL_REQUEST"
  | "CLOSE_PULL_REQUEST";
export type RequestedTicketWriteAction = Extract<
  TicketWriteAction,
  | "CREATE_ISSUE"
  | "REQUEST_REVIEWERS"
  | "MERGE_PULL_REQUEST"
  | "CLOSE_PULL_REQUEST"
>;
type TicketWriteDecision = GovernanceDecisionName;
export type TicketWriteIntentStatus =
  | "PENDING_APPROVAL"
  | "READY"
  | "EXECUTING"
  | "SUCCEEDED"
  | "SKIPPED"
  | "CONFLICT"
  | "FAILED"
  | "DRY_RUN"
  | "DENIED"
  | "REJECTED";
export type TicketWriteMode = "DRY_RUN" | "LIVE";
export type TicketWriteProvider = "jira" | "linear" | "github";

/** GitHub work-state labels of a write-back connector. */
export interface TicketWorkStateLabels {
  inProgress: string;
  completed: string;
}

/** Per-connector settings of the requested actions. */
export interface TicketActionSettingsRecord {
  createIssueTargets: string[];
  createIssueTargetNames: Record<string, string>;
  jiraIssueType: string;
  mergeMethod: "merge" | "squash" | "rebase";
}

/** The pure write-back rules the planner applies (from `@akp/contracts`). */
export interface TicketWritePlanningRules {
  resolveDecision(
    rules: readonly StoredGovernancePolicyRule[],
    action: TicketWriteAction,
    agentPrincipalId: string | null,
  ): TicketWriteDecision;
  initialStatus(
    decision: TicketWriteDecision,
  ): "READY" | "PENDING_APPROVAL" | "DENIED";
  targetCategory(action: TicketWriteAction): "IN_PROGRESS" | "DONE" | null;
  idempotencyKey(input: {
    action: TicketWriteAction;
    workspaceEventId: string;
    connectorId: string;
    objectId: string;
  }): string;
  handoffComment(input: {
    handoff: {
      summary: string;
      completed: readonly string[];
      remaining: readonly string[];
      blockers: readonly string[];
      testOutcomes: readonly string[];
    };
    agentPrincipalLabel: string;
    intentId: string;
  }): string;
  requestedIssue(input: {
    title: string;
    body: string;
    requesterLabel: string;
    intentId: string;
  }): { title: string; body: string };
  supportsAction(action: TicketWriteAction, provider: string): boolean;
  allowedCreateTargets(input: {
    provider: TicketWriteProvider;
    settings: TicketActionSettingsRecord;
    repositories: readonly string[];
  }): string[];
}

export type TicketWriteReason =
  "CLAIM_ACQUIRED" | "HANDOFF" | "VERIFIED_COMPLETION" | "AGENT_REQUEST";

export interface TicketWriteBackConfig {
  connectorId: string;
  enabled: boolean;
  mode: TicketWriteMode;
  writeCredentialRef: string;
  authorizationScheme: "RAW" | "BASIC" | "BEARER";
  /** GitHub connectors only; null for Jira and Linear. */
  workStateLabels: TicketWorkStateLabels | null;
  actionSettings: TicketActionSettingsRecord;
  updatedAt: Date;
}

export interface TicketWriteIntentRecord {
  id: string;
  spaceId: string;
  vaultId: string;
  connectorId: string;
  provider: TicketWriteProvider;
  objectId: string;
  ticketKey: string;
  externalRefId: string | null;
  actionType: TicketWriteAction;
  targetCategory: "IN_PROGRESS" | "DONE" | null;
  commentBody: string | null;
  /** Typed parameters of a requested action; empty for planned ones. */
  actionParameters: Record<string, unknown>;
  sessionId: string | null;
  claimId: string | null;
  workspaceEventId: string | null;
  evidenceRefs: unknown[];
  agentUserId: string | null;
  agentPrincipalId: string | null;
  reason: TicketWriteReason;
  policyDecision: TicketWriteDecision;
  status: TicketWriteIntentStatus;
  idempotencyKey: string;
  observed: Record<string, unknown>;
  executionMode: TicketWriteMode | null;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  providerRequest: Record<string, unknown> | null;
  providerResponse: Record<string, unknown> | null;
  providerStatusCode: number | null;
  outcomeCode: string | null;
  decidedByUserId: string | null;
  decidedByPrincipalId: string | null;
  decisionReason: string | null;
  decidedAt: Date | null;
  executedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function ticketWriteError(code: string, statusCode: number): Error {
  return Object.assign(new Error(code), { code, statusCode });
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function nullableDate(value: unknown): Date | null {
  return value ? new Date(String(value)) : null;
}

export function normalizeTicketWriteIntent(
  row: Record<string, unknown>,
): TicketWriteIntentRecord {
  return {
    id: String(row.id),
    spaceId: String(row.space_id),
    vaultId: String(row.vault_id),
    connectorId: String(row.connector_id),
    provider: String(row.provider) as TicketWriteProvider,
    objectId: String(row.object_id),
    ticketKey: String(row.ticket_key),
    externalRefId: text(row.external_ref_id),
    actionType: String(row.action_type) as TicketWriteAction,
    targetCategory: (text(row.target_category) ?? null) as
      "IN_PROGRESS" | "DONE" | null,
    commentBody: typeof row.comment_body === "string" ? row.comment_body : null,
    actionParameters: record(row.action_parameters),
    sessionId: text(row.session_id),
    claimId: text(row.claim_id),
    workspaceEventId:
      row.workspace_event_id === null || row.workspace_event_id === undefined
        ? null
        : String(row.workspace_event_id),
    evidenceRefs: Array.isArray(row.evidence_refs) ? row.evidence_refs : [],
    agentUserId: text(row.agent_user_id),
    agentPrincipalId: text(row.agent_principal_id),
    reason: String(row.reason) as TicketWriteReason,
    policyDecision: String(row.policy_decision) as TicketWriteDecision,
    status: String(row.status) as TicketWriteIntentStatus,
    idempotencyKey: String(row.idempotency_key),
    observed: record(row.observed),
    executionMode: (text(row.execution_mode) ?? null) as TicketWriteMode | null,
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? 5),
    nextAttemptAt: new Date(String(row.next_attempt_at)),
    providerRequest: row.provider_request ? record(row.provider_request) : null,
    providerResponse: row.provider_response
      ? record(row.provider_response)
      : null,
    providerStatusCode:
      row.provider_status_code === null ||
      row.provider_status_code === undefined
        ? null
        : Number(row.provider_status_code),
    outcomeCode: text(row.outcome_code),
    decidedByUserId: text(row.decided_by_user_id),
    decidedByPrincipalId: text(row.decided_by_principal_id),
    decisionReason: text(row.decision_reason),
    decidedAt: nullableDate(row.decided_at),
    executedAt: nullableDate(row.executed_at),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

function workStateLabelsOf(value: unknown): TicketWorkStateLabels | null {
  const labels = record(value);
  const inProgress = text(labels.inProgress);
  const completed = text(labels.completed);
  return inProgress && completed ? { inProgress, completed } : null;
}

export function actionSettingsOf(value: unknown): TicketActionSettingsRecord {
  const settings = record(value);
  const mergeMethod = text(settings.mergeMethod);
  return {
    createIssueTargets: stringArray(settings.createIssueTargets),
    createIssueTargetNames: Object.fromEntries(
      Object.entries(record(settings.createIssueTargetNames)).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
    jiraIssueType: text(settings.jiraIssueType) ?? "Task",
    mergeMethod:
      mergeMethod === "squash" || mergeMethod === "rebase"
        ? mergeMethod
        : "merge",
  };
}

function normalizeConfig(row: Record<string, unknown>): TicketWriteBackConfig {
  return {
    connectorId: String(row.connector_id),
    enabled: row.enabled === true,
    mode: String(row.mode) as TicketWriteMode,
    writeCredentialRef: String(row.write_credential_ref),
    authorizationScheme: String(row.authorization_scheme) as
      "RAW" | "BASIC" | "BEARER",
    workStateLabels: workStateLabelsOf(row.work_state_labels),
    actionSettings: actionSettingsOf(row.action_settings),
    updatedAt: new Date(String(row.updated_at)),
  };
}

async function auditTicketWrite(
  client: PostgresPoolClient,
  input: {
    spaceId: string;
    vaultId: string;
    actorUserId: string | null;
    actorPrincipalId: string | null;
    action: string;
    resourceType: string;
    resourceId: string;
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  const inserted = await client.query(
    `insert into audit_events(
       organization_id,space_id,actor_id,principal_id,action,resource_type,
       resource_id,metadata,vault_id
     )
     select s.organization_id,s.id,$2,$3,$4,$5,$6,$7::jsonb,$8
       from spaces s where s.id=$1`,
    [
      input.spaceId,
      input.actorUserId,
      input.actorPrincipalId,
      input.action,
      input.resourceType,
      input.resourceId,
      JSON.stringify({ vaultId: input.vaultId, ...input.metadata }),
      input.vaultId,
    ],
  );
  if (!inserted.rowCount) {
    throw ticketWriteError("AUDIT_ORGANIZATION_UNRESOLVED", 500);
  }
}

async function emitIntentUpdated(
  client: PostgresPoolClient,
  intent: TicketWriteIntentRecord,
): Promise<void> {
  const organization = await client.query<{ organization_id: string }>(
    "select organization_id from spaces where id=$1",
    [intent.spaceId],
  );
  await appendOutboxEvent(client, {
    eventType: "TicketWriteIntentUpdated",
    resourceId: `ticket-write-intent:${intent.id}:${intent.status}:${intent.attempts}`,
    organizationId: organization.rows[0]?.organization_id ?? null,
    spaceId: intent.spaceId,
    vaultId: intent.vaultId,
    correlationId: intent.sessionId,
    causationId: intent.claimId,
    payload: {
      intentId: intent.id,
      connectorId: intent.connectorId,
      provider: intent.provider,
      ticketKey: intent.ticketKey,
      actionType: intent.actionType,
      reason: intent.reason,
      status: intent.status,
      policyDecision: intent.policyDecision,
      outcomeCode: intent.outcomeCode,
      sessionId: intent.sessionId,
      agentPrincipalId: intent.agentPrincipalId,
    },
  });
}

// --- Operator configuration -----------------------------------------------

const TICKET_WRITE_PROVIDERS = ["jira", "linear", "github"];

/**
 * Enables or disables bounded write-back for one provider connector. The
 * write credential reference must differ from the read credential reference:
 * the read path stays read-only. The connector's declared capability moves
 * between `NONE` and `BOUNDED_ACTIONS` with the configuration. A GitHub
 * connector writes with a Bearer fine-grained token and carries its
 * work-state labels (already resolved and validated by the caller); the
 * other providers take no labels.
 */
export async function configureTicketWriteBack(
  db: Postgres,
  input: {
    connectorId: string;
    enabled: boolean;
    mode: TicketWriteMode;
    writeCredentialRef: string;
    authorizationScheme: "RAW" | "BASIC" | "BEARER";
    workStateLabels?: TicketWorkStateLabels | null;
    /** Already validated by the caller (`resolveTicketActionSettings`). */
    actionSettings: TicketActionSettingsRecord;
    /** Actions the provider supports, for the connector descriptor. */
    supportedActions: readonly TicketWriteAction[];
    actorUserId: string;
    actorPrincipalId: string | null;
  },
): Promise<{
  config: TicketWriteBackConfig;
  descriptor: Record<string, unknown>;
}> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const registration = await client.query<{
      id: string;
      space_id: string;
      vault_id: string;
      source_system: string;
      connector_mode: string;
      credential_ref: string | null;
      descriptor: Record<string, unknown>;
    }>(
      `select id,space_id,vault_id,source_system,connector_mode,
              credential_ref,descriptor
         from source_connector_registrations
        where id=$1
        for update`,
      [input.connectorId],
    );
    const row = registration.rows[0];
    if (
      !row ||
      row.connector_mode !== "PROVIDER_PULL" ||
      !TICKET_WRITE_PROVIDERS.includes(row.source_system)
    ) {
      throw ticketWriteError("TICKET_WRITE_CONNECTOR_UNSUPPORTED", 404);
    }
    if (row.credential_ref === input.writeCredentialRef) {
      throw ticketWriteError("TICKET_WRITE_CREDENTIAL_MUST_DIFFER", 422);
    }
    const github = row.source_system === "github";
    if (github && input.authorizationScheme !== "BEARER") {
      throw ticketWriteError("TICKET_WRITE_GITHUB_BEARER_REQUIRED", 422);
    }
    if (github && !input.workStateLabels) {
      throw ticketWriteError("TICKET_WRITE_LABELS_REQUIRED", 422);
    }
    if (!github && input.workStateLabels) {
      throw ticketWriteError("TICKET_WRITE_LABELS_GITHUB_ONLY", 422);
    }
    const workStateLabels = github ? input.workStateLabels! : null;
    const saved = await client.query<Record<string, unknown>>(
      `insert into ticket_write_back_connectors(
         connector_id,enabled,mode,write_credential_ref,authorization_scheme,
         configured_by_user_id,configured_by_principal_id,work_state_labels,
         action_settings
       ) values($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)
       on conflict(connector_id) do update
         set enabled=excluded.enabled,
             mode=excluded.mode,
             write_credential_ref=excluded.write_credential_ref,
             authorization_scheme=excluded.authorization_scheme,
             work_state_labels=excluded.work_state_labels,
             action_settings=excluded.action_settings,
             configured_by_user_id=excluded.configured_by_user_id,
             configured_by_principal_id=excluded.configured_by_principal_id,
             updated_at=now()
       returning *`,
      [
        input.connectorId,
        input.enabled,
        input.mode,
        input.writeCredentialRef,
        input.authorizationScheme,
        input.actorUserId,
        input.actorPrincipalId,
        workStateLabels ? JSON.stringify(workStateLabels) : null,
        JSON.stringify(input.actionSettings),
      ],
    );
    const { writeBackActions: _previousActions, ...baseDescriptor } = record(
      row.descriptor,
    );
    const descriptor: Record<string, unknown> = {
      ...baseDescriptor,
      writeBack: input.enabled ? "BOUNDED_ACTIONS" : "NONE",
      ...(input.enabled
        ? { writeBackActions: [...input.supportedActions] }
        : {}),
    };
    await client.query(
      `update source_connector_registrations
          set descriptor=$2::jsonb,updated_at=now()
        where id=$1`,
      [input.connectorId, JSON.stringify(descriptor)],
    );
    await auditTicketWrite(client, {
      spaceId: row.space_id,
      vaultId: row.vault_id,
      actorUserId: input.actorUserId,
      actorPrincipalId: input.actorPrincipalId,
      action: "ticket_write_back.configure",
      resourceType: "source_connector",
      resourceId: input.connectorId,
      metadata: {
        provider: row.source_system,
        enabled: input.enabled,
        mode: input.mode,
        writeCredentialRef: input.writeCredentialRef,
        writeBack: descriptor.writeBack,
        actionSettings: input.actionSettings,
        ...(workStateLabels ? { workStateLabels } : {}),
      },
    });
    await client.query("commit");
    return { config: normalizeConfig(saved.rows[0]!), descriptor };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

// --- Planning ---------------------------------------------------------------

type LinkedTicket = {
  external_ref_id: string;
  ticket_key: string;
  connector_id: string;
  object_id: string;
  provider: TicketWriteProvider;
  source_version: string;
  metadata: Record<string, unknown>;
};

async function linkedWritableTickets(
  client: PostgresPoolClient,
  vaultId: string,
  externalRefIds: string[],
): Promise<LinkedTicket[]> {
  if (!externalRefIds.length) return [];
  // Only server-established provider links qualify: an agent-relayed
  // REFERENCE has no provider link and is never written to.
  const result = await client.query<LinkedTicket>(
    `select r.id external_ref_id,r.external_id ticket_key,l.connector_id,
            l.object_id,reg.source_system provider,o.source_version,o.metadata
       from external_object_refs r
       join external_object_provider_links l on l.external_ref_id=r.id
       join source_connector_registrations reg on reg.id=l.connector_id
       join source_connector_objects o
         on o.connector_id=l.connector_id and o.object_id=l.object_id
       join ticket_write_back_connectors w on w.connector_id=l.connector_id
      where r.id=any($1::uuid[])
        and r.vault_id=$2
        and reg.vault_id=$2
        and reg.state='ACTIVE'
        and reg.connector_mode='PROVIDER_PULL'
        and reg.source_system in ('jira','linear','github')
        and w.enabled
        and o.lifecycle='ACTIVE'
      order by r.id`,
    [externalRefIds, vaultId],
  );
  return result.rows;
}

function observationOf(ticket: LinkedTicket): Record<string, unknown> {
  // Only the conflict-detection fields are kept; ticket text is not.
  const metadata = record(ticket.metadata);
  // GitHub lists several assignees: the sorted, comma-joined ids.
  const assignees = stringArray(metadata.assigneeIds).sort();
  return {
    sourceVersion: ticket.source_version,
    status: text(metadata.status),
    assigneeId:
      text(metadata.assigneeAccountId) ??
      text(metadata.assigneeId) ??
      (assignees.length ? assignees.join(",") : null),
    // GitHub: whether the object is an issue or a pull request.
    ...(text(metadata.kind) ? { kind: text(metadata.kind) } : {}),
  };
}

async function principalLabel(
  client: PostgresPoolClient,
  principalId: string | null,
): Promise<string> {
  if (!principalId) return "unknown principal";
  const result = await client.query<{ display_name: string; kind: string }>(
    "select display_name,kind from principals where id=$1",
    [principalId],
  );
  const row = result.rows[0];
  if (!row) return `principal ${principalId.slice(0, 8)}`;
  return `${row.display_name} (${row.kind.toLowerCase()} ${principalId.slice(0, 8)})`;
}

async function completionEvidence(
  client: PostgresPoolClient,
  sessionId: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await client.query<{
    id: string;
    event_type: string;
    payload: Record<string, unknown>;
  }>(
    `select id::text id,event_type,payload
       from workspace_events
      where session_id=$1
        and event_type in ('FINDING','ARTIFACT','CLAIM_HANDOFF')
      order by session_version`,
    [sessionId],
  );
  const evidence: Array<Record<string, unknown>> = [];
  for (const row of result.rows) {
    if (row.event_type === "CLAIM_HANDOFF") {
      const payload = record(row.payload);
      const refs = stringArray(payload.evidenceRefs);
      const tests = stringArray(payload.testOutcomes);
      if (refs.length || tests.length) {
        evidence.push({
          kind: "HANDOFF",
          workspaceEventId: row.id,
          evidenceRefs: refs.slice(0, 20),
          testOutcomes: tests.length,
        });
      }
    } else {
      evidence.push({ kind: row.event_type, workspaceEventId: row.id });
    }
  }
  return evidence.slice(0, 50);
}

interface PlannedWrite {
  action: TicketWriteAction;
  reason: TicketWriteReason;
  externalRefIds: string[];
  handoff?: {
    summary: string;
    completed: string[];
    remaining: string[];
    blockers: string[];
    testOutcomes: string[];
  };
}

async function plannedWrite(
  client: PostgresPoolClient,
  event: Pick<OutboxEventRecord, "eventType" | "payload">,
  sessionId: string,
  claimId: string | null,
): Promise<PlannedWrite | null> {
  const payload = record(event.payload);
  const data = record(payload.data);
  const workspaceEventType = text(payload.workspaceEventType);
  const claimRef = async (): Promise<string[]> => {
    if (!claimId) return [];
    const claim = await client.query<{ object_ref_id: string | null }>(
      "select object_ref_id from workspace_claims where id=$1 and session_id=$2",
      [claimId, sessionId],
    );
    const ref = claim.rows[0]?.object_ref_id;
    return ref ? [ref] : [];
  };
  if (
    event.eventType === "WorkspaceClaimUpdated" &&
    workspaceEventType === "CLAIM_ACQUIRED"
  ) {
    return {
      action: "TRANSITION",
      reason: "CLAIM_ACQUIRED",
      externalRefIds: await claimRef(),
    };
  }
  if (
    event.eventType === "WorkspaceHandoffCreated" &&
    workspaceEventType === "CLAIM_HANDOFF"
  ) {
    // Only a structured handoff produces a comment; a legacy free-text note
    // is not posted anywhere.
    const summary = text(data.summary);
    if (!summary) return null;
    return {
      action: "COMMENT",
      reason: "HANDOFF",
      externalRefIds: await claimRef(),
      handoff: {
        summary,
        completed: stringArray(data.completed),
        remaining: stringArray(data.remaining),
        blockers: stringArray(data.blockers),
        testOutcomes: stringArray(data.testOutcomes),
      },
    };
  }
  if (
    event.eventType === "WorkspaceSessionUpdated" &&
    workspaceEventType === "WORK_CONTEXT_UPDATED" &&
    data.status === "COMPLETED" &&
    data.previousStatus !== "COMPLETED"
  ) {
    const refs = await client.query<{ object_ref_id: string }>(
      `select distinct object_ref_id
         from workspace_claims
        where session_id=$1 and object_ref_id is not null`,
      [sessionId],
    );
    return {
      action: "CLOSE",
      reason: "VERIFIED_COMPLETION",
      externalRefIds: refs.rows.map((row) => row.object_ref_id),
    };
  }
  return null;
}

/**
 * Plans write intents for one coordination event delivered from the outbox:
 * a claim on linked work plans a transition to in progress, a structured
 * handoff plans a comment, and a completed work context with evidence plans
 * a close. Each intent is decided by policy and stored idempotently, so a
 * redelivered event plans nothing new. Ticket content is never read here.
 */
export async function planTicketWriteIntentsForWorkspaceEvent(
  db: Postgres,
  event: Pick<OutboxEventRecord, "eventType" | "payload">,
  planning: TicketWritePlanningRules,
): Promise<TicketWriteIntentRecord[]> {
  const payload = record(event.payload);
  const sessionId = text(payload.sessionId);
  const workspaceEventId = text(payload.workspaceEventId);
  if (!sessionId || !workspaceEventId) return [];
  const claimId = text(payload.claimId);
  const agentUserId = text(payload.actorId);
  const agentPrincipalId = text(payload.actorPrincipalId);
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const session = await client.query<{ space_id: string; vault_id: string }>(
      "select space_id,vault_id from agent_sessions where id=$1",
      [sessionId],
    );
    const scope = session.rows[0];
    if (!scope?.vault_id) {
      await client.query("commit");
      return [];
    }
    const planned = await plannedWrite(client, event, sessionId, claimId);
    if (!planned || !planned.externalRefIds.length) {
      await client.query("commit");
      return [];
    }
    const tickets = await linkedWritableTickets(
      client,
      scope.vault_id,
      planned.externalRefIds,
    );
    if (!tickets.length) {
      await client.query("commit");
      return [];
    }
    const rules = await vaultGovernancePolicyRules(client, scope.vault_id);
    const decision = planning.resolveDecision(
      rules,
      planned.action,
      agentPrincipalId,
    );
    const evidence =
      planned.action === "CLOSE"
        ? await completionEvidence(client, sessionId)
        : [];
    const label =
      planned.action === "COMMENT"
        ? await principalLabel(client, agentPrincipalId)
        : "";
    const created: TicketWriteIntentRecord[] = [];
    for (const ticket of tickets) {
      const id = randomUUID();
      let status: TicketWriteIntentStatus = planning.initialStatus(decision);
      let outcomeCode: string | null =
        status === "DENIED" ? "POLICY_DENIED" : null;
      if (planned.action === "CLOSE" && !evidence.length) {
        // A completion without recorded evidence is not verified.
        status = "DENIED";
        outcomeCode = "COMPLETION_EVIDENCE_REQUIRED";
      }
      const commentBody =
        planned.action === "COMMENT" && planned.handoff
          ? planning.handoffComment({
              handoff: planned.handoff,
              agentPrincipalLabel: label,
              intentId: id,
            })
          : null;
      const inserted = await client.query<Record<string, unknown>>(
        `insert into ticket_write_intents(
           id,space_id,vault_id,connector_id,provider,object_id,ticket_key,
           external_ref_id,action_type,target_category,comment_body,
           session_id,claim_id,workspace_event_id,evidence_refs,
           agent_user_id,agent_principal_id,reason,policy_decision,status,
           idempotency_key,observed,outcome_code
         ) values(
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,
           $18,$19,$20,$21,$22::jsonb,$23
         )
         on conflict(idempotency_key) do nothing
         returning *`,
        [
          id,
          scope.space_id,
          scope.vault_id,
          ticket.connector_id,
          ticket.provider,
          ticket.object_id,
          ticket.ticket_key,
          ticket.external_ref_id,
          planned.action,
          planning.targetCategory(planned.action),
          commentBody,
          sessionId,
          claimId,
          workspaceEventId,
          JSON.stringify(evidence),
          agentUserId,
          agentPrincipalId,
          planned.reason,
          decision,
          status,
          planning.idempotencyKey({
            action: planned.action,
            workspaceEventId,
            connectorId: ticket.connector_id,
            objectId: ticket.object_id,
          }),
          JSON.stringify(observationOf(ticket)),
          outcomeCode,
        ],
      );
      const row = inserted.rows[0];
      if (!row) continue;
      const intent = normalizeTicketWriteIntent(row);
      await auditTicketWrite(client, {
        spaceId: intent.spaceId,
        vaultId: intent.vaultId,
        actorUserId: agentUserId,
        actorPrincipalId: agentPrincipalId,
        action: "ticket_write_intent.plan",
        resourceType: "ticket_write_intent",
        resourceId: intent.id,
        metadata: {
          provider: intent.provider,
          ticketKey: intent.ticketKey,
          actionType: intent.actionType,
          reason: intent.reason,
          policyDecision: intent.policyDecision,
          status: intent.status,
          outcomeCode: intent.outcomeCode,
          sessionId,
          workspaceEventId,
          claimId,
        },
      });
      await emitIntentUpdated(client, intent);
      created.push(intent);
    }
    await client.query("commit");
    return created;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

// --- Requested actions --------------------------------------------------------

export interface RequestTicketActionInput {
  sessionId: string;
  connectorId: string;
  action: RequestedTicketWriteAction;
  /** Pull request actions: the linked external reference to act on. */
  externalRefId: string | null;
  /** CREATE_ISSUE: Jira project key, Linear team id or GitHub owner/repo. */
  target: string | null;
  /** Typed parameters, already validated (`parseTicketActionParameters`). */
  parameters: Record<string, unknown>;
  /** The requester's own key; a repeated request returns the first intent. */
  clientKey: string;
  actorUserId: string;
  actorPrincipalId: string | null;
  /** The agent principal the policy resolves for; null for a person. */
  agentPrincipalId: string | null;
}

/**
 * Records a principal's explicit request for a governed ticket action
 * (create an issue; on GitHub request reviewers, merge or close a pull
 * request) as a write intent decided by the team policy. The target must be
 * a configured creation target of an enabled write-back connector in the
 * session's vault, or a server-established provider link of that connector;
 * nothing is read from ticket text. A repeated request with the same client
 * key returns the first intent.
 */
export async function requestTicketAction(
  db: Postgres,
  input: RequestTicketActionInput,
  planning: TicketWritePlanningRules,
): Promise<{ intent: TicketWriteIntentRecord; replayed: boolean }> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const session = await client.query<{ space_id: string; vault_id: string }>(
      "select space_id,vault_id from agent_sessions where id=$1",
      [input.sessionId],
    );
    const scope = session.rows[0];
    if (!scope?.vault_id) throw ticketWriteError("SESSION_NOT_FOUND", 404);
    const connector = await client.query<Record<string, unknown>>(
      `select r.id,r.source_system,r.provider_config,w.connector_id,w.enabled,
              w.mode,w.write_credential_ref,w.authorization_scheme,
              w.work_state_labels,w.action_settings,w.updated_at
         from source_connector_registrations r
         join ticket_write_back_connectors w on w.connector_id=r.id
        where r.id=$1 and r.vault_id=$2 and r.state='ACTIVE'
          and r.connector_mode='PROVIDER_PULL'
          and r.source_system in ('jira','linear','github')`,
      [input.connectorId, scope.vault_id],
    );
    const connectorRow = connector.rows[0];
    if (!connectorRow || connectorRow.enabled !== true) {
      throw ticketWriteError("TICKET_WRITE_CONNECTOR_NOT_ENABLED", 404);
    }
    const provider = String(connectorRow.source_system) as TicketWriteProvider;
    if (!planning.supportsAction(input.action, provider)) {
      throw ticketWriteError("TICKET_ACTION_NOT_SUPPORTED_BY_PROVIDER", 422);
    }
    let objectId: string;
    let ticketKey: string;
    let externalRefId: string | null = null;
    let observed: Record<string, unknown> = {};
    if (input.action === "CREATE_ISSUE") {
      const settings = actionSettingsOf(connectorRow.action_settings);
      const providerConfig = record(connectorRow.provider_config);
      const target =
        provider === "github"
          ? (input.target ?? "").trim().toLowerCase()
          : (input.target ?? "").trim();
      const allowed = planning.allowedCreateTargets({
        provider,
        settings,
        repositories: stringArray(providerConfig.repositories),
      });
      if (!target || !allowed.includes(target)) {
        throw ticketWriteError("TICKET_CREATE_TARGET_NOT_ALLOWED", 422);
      }
      objectId = target;
      ticketKey = target;
    } else {
      if (!input.externalRefId) {
        throw ticketWriteError("TICKET_ACTION_TARGET_REQUIRED", 400);
      }
      const ticket = (
        await linkedWritableTickets(client, scope.vault_id, [
          input.externalRefId,
        ])
      ).find((candidate) => candidate.connector_id === input.connectorId);
      if (!ticket)
        throw ticketWriteError("TICKET_ACTION_TARGET_NOT_FOUND", 404);
      observed = observationOf(ticket);
      if (observed.kind !== undefined && observed.kind !== "PULL_REQUEST") {
        throw ticketWriteError("TICKET_ACTION_REQUIRES_PULL_REQUEST", 422);
      }
      objectId = ticket.object_id;
      ticketKey = ticket.ticket_key;
      externalRefId = ticket.external_ref_id;
    }
    const idempotencyKey = planning.idempotencyKey({
      action: input.action,
      workspaceEventId: `request:${input.actorPrincipalId ?? input.actorUserId}:${input.clientKey}`,
      connectorId: input.connectorId,
      objectId,
    });
    const existing = await client.query<Record<string, unknown>>(
      "select * from ticket_write_intents where idempotency_key=$1",
      [idempotencyKey],
    );
    if (existing.rows[0]) {
      await client.query("commit");
      return {
        intent: normalizeTicketWriteIntent(existing.rows[0]),
        replayed: true,
      };
    }
    const rules = await vaultGovernancePolicyRules(client, scope.vault_id);
    const decision = planning.resolveDecision(
      rules,
      input.action,
      input.agentPrincipalId,
    );
    const status = planning.initialStatus(decision);
    const id = randomUUID();
    let actionParameters: Record<string, unknown> = { ...input.parameters };
    delete actionParameters.action;
    if (input.action === "CREATE_ISSUE") {
      const issue = planning.requestedIssue({
        title: String(input.parameters.title ?? ""),
        body: String(input.parameters.body ?? ""),
        requesterLabel: await principalLabel(client, input.actorPrincipalId),
        intentId: id,
      });
      actionParameters = { title: issue.title, body: issue.body };
    }
    const inserted = await client.query<Record<string, unknown>>(
      `insert into ticket_write_intents(
         id,space_id,vault_id,connector_id,provider,object_id,ticket_key,
         external_ref_id,action_type,target_category,comment_body,
         session_id,agent_user_id,agent_principal_id,reason,policy_decision,
         status,idempotency_key,observed,outcome_code,action_parameters
       ) values(
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,null,$11,$12,$13,'AGENT_REQUEST',$14,
         $15,$16,$17::jsonb,$18,$19::jsonb
       )
       returning *`,
      [
        id,
        scope.space_id,
        scope.vault_id,
        input.connectorId,
        provider,
        objectId,
        ticketKey,
        externalRefId,
        input.action,
        planning.targetCategory(input.action),
        input.sessionId,
        input.actorUserId,
        input.actorPrincipalId,
        decision,
        status,
        idempotencyKey,
        JSON.stringify(observed),
        status === "DENIED" ? "POLICY_DENIED" : null,
        JSON.stringify(actionParameters),
      ],
    );
    const intent = normalizeTicketWriteIntent(inserted.rows[0]!);
    await auditTicketWrite(client, {
      spaceId: intent.spaceId,
      vaultId: intent.vaultId,
      actorUserId: input.actorUserId,
      actorPrincipalId: input.actorPrincipalId,
      action: "ticket_write_intent.request",
      resourceType: "ticket_write_intent",
      resourceId: intent.id,
      metadata: {
        provider: intent.provider,
        ticketKey: intent.ticketKey,
        actionType: intent.actionType,
        reason: intent.reason,
        policyDecision: intent.policyDecision,
        status: intent.status,
        outcomeCode: intent.outcomeCode,
        sessionId: intent.sessionId,
        ...(input.action === "REQUEST_REVIEWERS"
          ? { reviewers: actionParameters.reviewers }
          : {}),
      },
    });
    await emitIntentUpdated(client, intent);
    await client.query("commit");
    return { intent, replayed: false };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

// --- Operator reads and decisions ---------------------------------------------

export async function listTicketWriteIntents(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: string;
    statuses?: TicketWriteIntentStatus[];
    limit?: number;
  },
): Promise<TicketWriteIntentRecord[]> {
  const limit = Math.max(1, Math.min(200, input.limit ?? 50));
  const result = await db.pool.query<Record<string, unknown>>(
    `select *
       from ticket_write_intents
      where space_id=$1 and vault_id=$2
        and ($3::text[] is null or status=any($3::text[]))
      order by created_at desc,id
      limit $4`,
    [
      input.spaceId,
      input.vaultId,
      input.statuses?.length ? input.statuses : null,
      limit,
    ],
  );
  return result.rows.map(normalizeTicketWriteIntent);
}

export async function getTicketWriteIntent(
  db: Postgres,
  intentId: string,
): Promise<TicketWriteIntentRecord | null> {
  const result = await db.pool.query<Record<string, unknown>>(
    "select * from ticket_write_intents where id=$1",
    [intentId],
  );
  return result.rows[0] ? normalizeTicketWriteIntent(result.rows[0]) : null;
}

/**
 * Records a human decision on a pending intent. Approval makes it ready for
 * the worker; rejection is final. Only PENDING_APPROVAL intents change.
 */
export async function decideTicketWriteIntent(
  db: Postgres,
  input: {
    intentId: string;
    decision: "APPROVE" | "REJECT";
    reason: string;
    actorUserId: string;
    actorPrincipalId: string;
  },
): Promise<TicketWriteIntentRecord> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const current = await client.query<Record<string, unknown>>(
      "select * from ticket_write_intents where id=$1 for update",
      [input.intentId],
    );
    const row = current.rows[0];
    if (!row) throw ticketWriteError("TICKET_WRITE_INTENT_NOT_FOUND", 404);
    if (row.status !== "PENDING_APPROVAL") {
      throw ticketWriteError("TICKET_WRITE_INTENT_NOT_PENDING", 409);
    }
    const nextStatus = input.decision === "APPROVE" ? "READY" : "REJECTED";
    const updated = await client.query<Record<string, unknown>>(
      `update ticket_write_intents
          set status=$2,
              decided_by_user_id=$3,
              decided_by_principal_id=$4,
              decision_reason=$5,
              decided_at=now(),
              outcome_code=case when $2='REJECTED' then 'REJECTED_BY_OPERATOR'
                                else outcome_code end,
              next_attempt_at=now(),
              updated_at=now()
        where id=$1
        returning *`,
      [
        input.intentId,
        nextStatus,
        input.actorUserId,
        input.actorPrincipalId,
        input.reason.slice(0, 2000),
      ],
    );
    const intent = normalizeTicketWriteIntent(updated.rows[0]!);
    await auditTicketWrite(client, {
      spaceId: intent.spaceId,
      vaultId: intent.vaultId,
      actorUserId: input.actorUserId,
      actorPrincipalId: input.actorPrincipalId,
      action:
        input.decision === "APPROVE"
          ? "ticket_write_intent.approve"
          : "ticket_write_intent.reject",
      resourceType: "ticket_write_intent",
      resourceId: intent.id,
      metadata: {
        provider: intent.provider,
        ticketKey: intent.ticketKey,
        actionType: intent.actionType,
        reason: input.reason.slice(0, 500),
        sessionId: intent.sessionId,
      },
    });
    await emitIntentUpdated(client, intent);
    await client.query("commit");
    return intent;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

// --- Execution ----------------------------------------------------------------

export interface LeasedTicketWriteIntent {
  intent: TicketWriteIntentRecord;
  leaseOwner: string;
  connector: {
    providerConfig: Record<string, unknown>;
    state: string;
  };
  writeBack: TicketWriteBackConfig | null;
}

/**
 * Leases due READY intents (and EXECUTING ones whose lease expired) for one
 * worker. Each lease counts as an attempt.
 */
export async function leaseDueTicketWriteIntents(
  db: Postgres,
  input: { workerId: string; limit?: number; leaseSeconds?: number },
): Promise<LeasedTicketWriteIntent[]> {
  const limit = Math.max(1, Math.min(50, input.limit ?? 10));
  const leaseSeconds = Math.max(15, Math.min(600, input.leaseSeconds ?? 120));
  const leased = await db.pool.query<Record<string, unknown>>(
    `with due as (
       select id
         from ticket_write_intents
        where (
                status='READY' and next_attempt_at<=now()
              ) or (
                status='EXECUTING' and lease_expires_at<=now()
              )
        order by next_attempt_at,created_at,id
        limit $2
        for update skip locked
     )
     update ticket_write_intents t
        set status='EXECUTING',
            lease_owner=$1,
            lease_expires_at=now()+make_interval(secs => $3),
            attempts=t.attempts+1,
            updated_at=now()
       from due
      where t.id=due.id
      returning t.*`,
    [input.workerId, limit, leaseSeconds],
  );
  if (!leased.rows.length) return [];
  const connectorIds = [
    ...new Set(leased.rows.map((row) => String(row.connector_id))),
  ];
  const connectors = await db.pool.query<Record<string, unknown>>(
    `select r.id,r.state,r.provider_config,w.connector_id w_connector_id,
            w.enabled,w.mode,w.write_credential_ref,w.authorization_scheme,
            w.work_state_labels,w.updated_at
       from source_connector_registrations r
       left join ticket_write_back_connectors w on w.connector_id=r.id
      where r.id=any($1::uuid[])`,
    [connectorIds],
  );
  const byId = new Map(connectors.rows.map((row) => [String(row.id), row]));
  return leased.rows.map((row) => {
    const connector = byId.get(String(row.connector_id)) ?? {};
    return {
      intent: normalizeTicketWriteIntent(row),
      leaseOwner: input.workerId,
      connector: {
        providerConfig: record(connector.provider_config),
        state: String(connector.state ?? "DISABLED"),
      },
      writeBack: connector.w_connector_id
        ? normalizeConfig({ ...connector, connector_id: connector.id })
        : null,
    };
  });
}

/**
 * Status names AKP's own successful state changes left this ticket in, so a
 * later conflict check does not mistake AKP's transition for someone else's.
 */
export async function akpResultingTicketStatuses(
  db: Postgres,
  input: { connectorId: string; objectId: string },
): Promise<string[]> {
  const result = await db.pool.query<{ status: string }>(
    `select distinct provider_response->>'resultingStatus' status
       from ticket_write_intents
      where connector_id=$1 and object_id=$2
        and status='SUCCEEDED'
        and action_type in ('TRANSITION','CLOSE','MERGE_PULL_REQUEST','CLOSE_PULL_REQUEST')
        and provider_response ? 'resultingStatus'`,
    [input.connectorId, input.objectId],
  );
  return result.rows.map((row) => row.status).filter(Boolean);
}

export type TicketWriteExecutionOutcome =
  | {
      status: "SUCCEEDED" | "SKIPPED" | "CONFLICT" | "FAILED" | "DRY_RUN";
      outcomeCode: string;
    }
  | { status: "RETRY"; outcomeCode: string; retryAfterSeconds: number };

/**
 * Records the result of one leased execution. A retry returns the intent to
 * READY with a later attempt time until its attempts are exhausted.
 */
export async function finishTicketWriteIntent(
  db: Postgres,
  input: {
    intentId: string;
    leaseOwner: string;
    outcome: TicketWriteExecutionOutcome;
    executionMode: TicketWriteMode | null;
    providerRequest?: Record<string, unknown> | null;
    providerResponse?: Record<string, unknown> | null;
    providerStatusCode?: number | null;
  },
): Promise<TicketWriteIntentRecord | null> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const current = await client.query<Record<string, unknown>>(
      `select * from ticket_write_intents
        where id=$1 and status='EXECUTING' and lease_owner=$2
        for update`,
      [input.intentId, input.leaseOwner],
    );
    const row = current.rows[0];
    if (!row) {
      await client.query("commit");
      return null;
    }
    const attempts = Number(row.attempts ?? 0);
    const maxAttempts = Number(row.max_attempts ?? 5);
    let status: TicketWriteIntentStatus;
    let retryAfterSeconds = 0;
    if (input.outcome.status === "RETRY") {
      if (attempts >= maxAttempts) {
        status = "FAILED";
      } else {
        status = "READY";
        retryAfterSeconds = input.outcome.retryAfterSeconds;
      }
    } else {
      status = input.outcome.status;
    }
    const updated = await client.query<Record<string, unknown>>(
      `update ticket_write_intents
          set status=$2,
              outcome_code=$3,
              execution_mode=$4,
              provider_request=coalesce($5::jsonb,provider_request),
              provider_response=coalesce($6::jsonb,provider_response),
              provider_status_code=coalesce($7,provider_status_code),
              next_attempt_at=now()+make_interval(secs => $8),
              lease_owner=null,
              lease_expires_at=null,
              executed_at=case when $2 in ('SUCCEEDED','SKIPPED','CONFLICT','FAILED','DRY_RUN')
                               then now() else executed_at end,
              updated_at=now()
        where id=$1
        returning *`,
      [
        input.intentId,
        status,
        input.outcome.outcomeCode.slice(0, 120),
        input.executionMode,
        input.providerRequest ? JSON.stringify(input.providerRequest) : null,
        input.providerResponse ? JSON.stringify(input.providerResponse) : null,
        input.providerStatusCode ?? null,
        retryAfterSeconds,
      ],
    );
    const intent = normalizeTicketWriteIntent(updated.rows[0]!);
    await auditTicketWrite(client, {
      spaceId: intent.spaceId,
      vaultId: intent.vaultId,
      actorUserId: null,
      actorPrincipalId: null,
      action: "ticket_write_intent.execute",
      resourceType: "ticket_write_intent",
      resourceId: intent.id,
      metadata: {
        provider: intent.provider,
        ticketKey: intent.ticketKey,
        actionType: intent.actionType,
        status: intent.status,
        outcomeCode: intent.outcomeCode,
        executionMode: intent.executionMode,
        attempts: intent.attempts,
        providerStatusCode: intent.providerStatusCode,
        agentPrincipalId: intent.agentPrincipalId,
        decidedByPrincipalId: intent.decidedByPrincipalId,
        sessionId: intent.sessionId,
      },
    });
    await emitIntentUpdated(client, intent);
    await client.query("commit");
    return intent;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** The scope and write-back state of one provider connector. */
export async function readTicketWriteConnector(
  db: Postgres,
  connectorId: string,
): Promise<{
  id: string;
  spaceId: string;
  vaultId: string;
  provider: string;
  connectorMode: string;
  state: string;
  writeBack: string;
  config: TicketWriteBackConfig | null;
} | null> {
  const result = await db.pool.query<Record<string, unknown>>(
    `select r.id,r.space_id,r.vault_id,r.source_system,r.connector_mode,
            r.state,r.descriptor->>'writeBack' write_back,
            w.connector_id w_connector_id,w.enabled,w.mode,
            w.write_credential_ref,w.authorization_scheme,
            w.work_state_labels,w.updated_at
       from source_connector_registrations r
       left join ticket_write_back_connectors w on w.connector_id=r.id
      where r.id=$1`,
    [connectorId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: String(row.id),
    spaceId: String(row.space_id),
    vaultId: String(row.vault_id),
    provider: String(row.source_system),
    connectorMode: String(row.connector_mode),
    state: String(row.state),
    writeBack: text(row.write_back) ?? "NONE",
    config: row.w_connector_id
      ? normalizeConfig({ ...row, connector_id: row.id })
      : null,
  };
}
