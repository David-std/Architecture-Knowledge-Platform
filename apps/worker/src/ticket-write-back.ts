import {
  DEFAULT_GITHUB_WORK_STATE_LABELS,
  TICKET_WRITE_PLANNING_RULES,
  evaluateTicketWriteConflict,
  resolveGovernedActionDecision,
  ticketWriteMarker,
  type TicketObservation,
  type TicketSnapshot,
} from "@akp/contracts";
import {
  akpResultingTicketStatuses,
  finishTicketWriteIntent,
  leaseDueTicketWriteIntents,
  planTicketWriteIntentsForWorkspaceEvent,
  vaultGovernancePolicyRules,
  type LeasedTicketWriteIntent,
  type Postgres,
  type TicketWriteExecutionOutcome,
  withStoredCredentials,
} from "@akp/postgres";
import type { EventHandlers } from "./event-worker.js";
import { providerAuthorizationHeader } from "./provider-source-sync.js";
import {
  GitHubTicketWritePort,
  JiraTicketWritePort,
  LinearTicketWritePort,
  TicketProviderError,
  type PlannedProviderRequest,
  type TicketWritePort,
} from "./ticket-write-providers.js";

/**
 * Coordination events that may plan a ticket write: a claim (transition to
 * in progress), a structured handoff (comment) and a completed work context
 * (close, decided by the team policy). Planning is idempotent per event.
 */
export function createTicketWriteBackEventHandlers(
  db: Postgres,
): Pick<
  EventHandlers,
  | "WorkspaceClaimUpdated"
  | "WorkspaceHandoffCreated"
  | "WorkspaceSessionUpdated"
> {
  const plan = async (
    event: Parameters<NonNullable<EventHandlers["WorkspaceClaimUpdated"]>>[0],
  ): Promise<void> => {
    await planTicketWriteIntentsForWorkspaceEvent(
      db,
      event,
      TICKET_WRITE_PLANNING_RULES,
    );
  };
  return {
    WorkspaceClaimUpdated: plan,
    WorkspaceHandoffCreated: plan,
    WorkspaceSessionUpdated: plan,
  };
}

export type TicketWritePortFactory = (
  leased: LeasedTicketWriteIntent,
  environment: NodeJS.ProcessEnv,
) => TicketWritePort;

/** The adapter for a leased intent, authenticated with the write credential. */
export function defaultTicketWritePort(
  leased: LeasedTicketWriteIntent,
  environment: NodeJS.ProcessEnv,
  fetchImpl?: typeof fetch,
): TicketWritePort {
  const writeBack = leased.writeBack;
  if (!writeBack) throw new TicketProviderError("WRITE_BACK_DISABLED", false);
  const secret = environment[writeBack.writeCredentialRef]?.trim();
  if (!secret) {
    throw new TicketProviderError("WRITE_CREDENTIAL_UNAVAILABLE", true);
  }
  const authorizationHeader = providerAuthorizationHeader(
    secret,
    writeBack.authorizationScheme,
    leased.intent.provider,
  );
  const config = leased.connector.providerConfig;
  if (leased.intent.provider === "github") {
    const repositories = Array.isArray(config.repositories)
      ? config.repositories.filter(
          (repository): repository is string => typeof repository === "string",
        )
      : [];
    if (!repositories.length) {
      throw new TicketProviderError("GITHUB_REPOSITORIES_REQUIRED", false);
    }
    return new GitHubTicketWritePort({
      authorizationHeader,
      repositories,
      labels: writeBack.workStateLabels ?? DEFAULT_GITHUB_WORK_STATE_LABELS,
      mergeMethod: writeBack.actionSettings.mergeMethod,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
  }
  if (leased.intent.provider === "jira") {
    const baseUrl =
      typeof config.baseUrl === "string" ? config.baseUrl : undefined;
    if (!baseUrl)
      throw new TicketProviderError("JIRA_BASE_URL_REQUIRED", false);
    return new JiraTicketWritePort({
      baseUrl,
      authorizationHeader,
      issueType: writeBack.actionSettings.jiraIssueType,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
  }
  const endpoint =
    typeof config.endpoint === "string" ? config.endpoint : undefined;
  return new LinearTicketWritePort({
    authorizationHeader,
    ...(endpoint ? { endpoint } : {}),
    ...(fetchImpl ? { fetchImpl } : {}),
  });
}

function observationOf(observed: Record<string, unknown>): TicketObservation {
  const value = (key: string): string | null =>
    typeof observed[key] === "string" && observed[key]
      ? String(observed[key])
      : null;
  return {
    sourceVersion: value("sourceVersion"),
    status: value("status"),
    assigneeId: value("assigneeId"),
  };
}

const INVISIBLE_TICKET: TicketSnapshot = {
  visible: false,
  updatedAt: null,
  status: null,
  statusCategory: "UNKNOWN",
  assigneeId: null,
  markerPresent: false,
};

function retryDelaySeconds(attempts: number): number {
  return Math.min(900, 30 * 2 ** Math.max(0, attempts - 1));
}

function requestRecord(
  request: PlannedProviderRequest,
): Record<string, unknown> {
  // The recorded request never carries the authorization header.
  const step = (
    item: NonNullable<PlannedProviderRequest["before"]>[number],
  ) => ({
    purpose: item.purpose,
    method: item.method,
    url: item.url,
    ...(item.body ? { body: item.body } : {}),
  });
  return {
    method: request.method,
    url: request.url,
    body: request.body,
    ...(request.before?.length ? { before: request.before.map(step) } : {}),
    ...(request.after?.length ? { after: request.after.map(step) } : {}),
  };
}

export interface TicketWriteExecutionSummary {
  leased: number;
  succeeded: number;
  dryRun: number;
  skipped: number;
  conflicts: number;
  failed: number;
  retried: number;
}

/**
 * Executes due write intents: re-checks the team policy (a rule tightened
 * after planning stops an intent no person approved), re-reads each
 * ticket (or issue-creation target) with the write credential, records a
 * conflict instead of writing when the ticket moved since AKP's observation,
 * and otherwise sends (LIVE) or only records (DRY RUN) the exact provider
 * request.
 */
export async function executeDueTicketWriteIntents(
  db: Postgres,
  options: {
    workerId: string;
    environment?: NodeJS.ProcessEnv;
    portFor?: TicketWritePortFactory;
    /** Transport for the default adapters; tests inject a fake provider. */
    fetchImpl?: typeof fetch;
    limit?: number;
  },
): Promise<TicketWriteExecutionSummary> {
  const environment = options.environment ?? process.env;
  const portFor =
    options.portFor ??
    ((leased: LeasedTicketWriteIntent, env: NodeJS.ProcessEnv) =>
      defaultTicketWritePort(leased, env, options.fetchImpl));
  const summary: TicketWriteExecutionSummary = {
    leased: 0,
    succeeded: 0,
    dryRun: 0,
    skipped: 0,
    conflicts: 0,
    failed: 0,
    retried: 0,
  };
  const leasedIntents = await leaseDueTicketWriteIntents(db, {
    workerId: options.workerId,
    limit: options.limit ?? 10,
  });
  summary.leased = leasedIntents.length;
  for (const leased of leasedIntents) {
    const { intent } = leased;
    let providerRequest: Record<string, unknown> | null = null;
    const finish = async (
      outcome: TicketWriteExecutionOutcome,
      extra: {
        providerResponse?: Record<string, unknown> | null;
        providerStatusCode?: number | null;
      } = {},
    ): Promise<void> => {
      const finished = await finishTicketWriteIntent(db, {
        intentId: intent.id,
        leaseOwner: leased.leaseOwner,
        outcome,
        executionMode: leased.writeBack?.mode ?? null,
        providerRequest,
        ...extra,
      });
      switch (finished?.status) {
        case "SUCCEEDED":
          summary.succeeded += 1;
          break;
        case "DRY_RUN":
          summary.dryRun += 1;
          break;
        case "SKIPPED":
          summary.skipped += 1;
          break;
        case "CONFLICT":
          summary.conflicts += 1;
          break;
        case "FAILED":
          summary.failed += 1;
          break;
        case "READY":
          summary.retried += 1;
          break;
        default:
          break;
      }
    };
    try {
      if (!leased.writeBack?.enabled || leased.connector.state !== "ACTIVE") {
        await finish({ status: "SKIPPED", outcomeCode: "WRITE_BACK_DISABLED" });
        continue;
      }
      // Defence in depth: the database already refuses an intent held for
      // approval that runs without a recorded decision.
      if (
        intent.policyDecision === "REQUIRE_APPROVAL" &&
        !intent.decidedByPrincipalId
      ) {
        await finish({ status: "FAILED", outcomeCode: "APPROVAL_MISSING" });
        continue;
      }
      // A team that tightened its policy after planning stops every intent
      // that was only allowed, not approved by a person.
      if (!intent.decidedByPrincipalId) {
        const decision = resolveGovernedActionDecision(
          await vaultGovernancePolicyRules(db.pool, intent.vaultId),
          intent.actionType,
          intent.agentPrincipalId,
        );
        if (decision !== "ALLOW") {
          await finish({
            status: "SKIPPED",
            outcomeCode: "POLICY_TIGHTENED_BEFORE_EXECUTION",
          });
          continue;
        }
      }
      const port = portFor(
        leased,
        await withStoredCredentials(
          db,
          intent.spaceId,
          [leased.writeBack?.writeCredentialRef],
          environment,
        ),
      );
      const portIntent = {
        intentId: intent.id,
        actionType: intent.actionType,
        objectId: intent.objectId,
        commentBody: intent.commentBody,
        targetCategory: intent.targetCategory,
        parameters: intent.actionParameters,
      };
      if (intent.actionType === "CREATE_ISSUE") {
        const target = await port.readCreateTarget(intent.objectId, intent.id);
        if (!target.visible || target.markerPresent) {
          await finish(
            target.visible
              ? { status: "SKIPPED", outcomeCode: "ALREADY_APPLIED" }
              : { status: "CONFLICT", outcomeCode: "TARGET_NOT_VISIBLE" },
          );
          continue;
        }
        const request = await port.planRequest(portIntent, null);
        providerRequest = requestRecord(request);
        if (leased.writeBack.mode === "DRY_RUN") {
          await finish({ status: "DRY_RUN", outcomeCode: "DRY_RUN_NOT_SENT" });
          continue;
        }
        const created = await port.send(request);
        await finish(
          { status: "SUCCEEDED", outcomeCode: "PROVIDER_ACCEPTED" },
          {
            providerResponse: created.response,
            providerStatusCode: created.statusCode,
          },
        );
        continue;
      }
      const marker =
        intent.actionType === "COMMENT" ? ticketWriteMarker(intent.id) : null;
      const snapshot = await port.readTicket(intent.objectId, marker, {
        pullRequestDetails:
          intent.actionType === "REQUEST_REVIEWERS" ||
          intent.actionType === "MERGE_PULL_REQUEST",
      });
      const parameters = intent.actionParameters;
      const check = evaluateTicketWriteConflict({
        action: intent.actionType,
        observed: observationOf(intent.observed),
        current: snapshot ?? INVISIBLE_TICKET,
        akpResultingStatuses: await akpResultingTicketStatuses(db, {
          connectorId: intent.connectorId,
          objectId: intent.objectId,
        }),
        parameters: {
          reviewers: Array.isArray(parameters.reviewers)
            ? parameters.reviewers.filter(
                (login): login is string => typeof login === "string",
              )
            : [],
          expectedHeadSha:
            typeof parameters.expectedHeadSha === "string"
              ? parameters.expectedHeadSha
              : null,
        },
      });
      const currentState = snapshot
        ? {
            currentStatus: snapshot.status,
            currentStatusCategory: snapshot.statusCategory,
            currentUpdatedAt: snapshot.updatedAt,
            ...(snapshot.pullRequest
              ? {
                  currentMergeableState: snapshot.pullRequest.mergeableState,
                  currentHeadSha: snapshot.pullRequest.headSha,
                }
              : {}),
          }
        : { currentVisible: false };
      if (check.kind === "WAIT") {
        await finish(
          {
            status: "RETRY",
            outcomeCode: check.code,
            retryAfterSeconds: retryDelaySeconds(intent.attempts),
          },
          { providerResponse: currentState },
        );
        continue;
      }
      if (check.kind === "SKIP") {
        await finish(
          { status: "SKIPPED", outcomeCode: check.code },
          { providerResponse: currentState },
        );
        continue;
      }
      if (check.kind === "CONFLICT" || !snapshot) {
        await finish(
          {
            status: "CONFLICT",
            outcomeCode:
              check.kind === "CONFLICT" ? check.code : "TICKET_NOT_VISIBLE",
          },
          { providerResponse: currentState },
        );
        continue;
      }
      const request = await port.planRequest(portIntent, snapshot);
      providerRequest = requestRecord(request);
      if (leased.writeBack.mode === "DRY_RUN") {
        await finish({ status: "DRY_RUN", outcomeCode: "DRY_RUN_NOT_SENT" });
        continue;
      }
      const result = await port.send(request);
      await finish(
        { status: "SUCCEEDED", outcomeCode: "PROVIDER_ACCEPTED" },
        {
          providerResponse: result.response,
          providerStatusCode: result.statusCode,
        },
      );
    } catch (error) {
      const providerError =
        error instanceof TicketProviderError
          ? error
          : new TicketProviderError("TICKET_WRITE_UNEXPECTED_ERROR", true);
      await finish(
        providerError.retryable
          ? {
              status: "RETRY",
              outcomeCode: providerError.code,
              // A provider's own wait (rate limit) is honoured, bounded.
              retryAfterSeconds: Math.max(
                retryDelaySeconds(intent.attempts),
                Math.min(3600, providerError.retryAfterSeconds ?? 0),
              ),
            }
          : { status: "FAILED", outcomeCode: providerError.code },
        {
          providerStatusCode: providerError.statusCode,
          ...(providerError.detail
            ? { providerResponse: providerError.detail }
            : {}),
        },
      );
    }
  }
  return summary;
}
