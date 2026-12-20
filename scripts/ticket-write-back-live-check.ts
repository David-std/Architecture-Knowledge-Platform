/**
 * Live sandbox check for governed ticket write-back (S4.10, S4.11).
 *
 * Runs the product's Jira/Linear/GitHub write adapters, conflict rules and
 * comment builder against ONE sandbox ticket, in journey order: transition to
 * the in-progress category (GitHub: the in-progress label), handoff comment
 * (then a re-read proving the idempotency marker is found), close to the done
 * category (GitHub: close the issue as completed and swap its work-state
 * label; a pull request only gets the completed label). --steps also takes the
 * requested actions: create-issue (--target, default the GitHub repository)
 * and, on a GitHub pull request, request-reviewers (--reviewers), close-pr and
 * merge (--merge-method, only if GitHub reports it mergeable). Without
 * --execute it only prints the exact requests (dry run). The write credential
 * is read from the environment variable NAMED by --credential-env; its value
 * is never printed, logged or written anywhere.
 *
 *   tsx scripts/ticket-write-back-live-check.ts --provider jira \
 *     --base-url https://<site>.atlassian.net --ticket KAN-1 \
 *     --credential-env AKP_JIRA_WRITE_CREDENTIAL [--scheme BASIC] [--execute]
 *
 *   tsx scripts/ticket-write-back-live-check.ts --provider linear \
 *     --ticket WOR-1 --credential-env AKP_LINEAR_WRITE_CREDENTIAL [--execute]
 *
 *   tsx scripts/ticket-write-back-live-check.ts --provider github \
 *     --repository owner/repo --ticket 12 \
 *     --credential-env AKP_GITHUB_WRITE_CREDENTIAL \
 *     [--in-progress-label akp:in-progress] [--completed-label akp:done] [--execute]
 *
 *   tsx scripts/ticket-write-back-live-check.ts --provider github \
 *     --repository owner/repo --ticket 13 \
 *     --credential-env AKP_GITHUB_WRITE_CREDENTIAL \
 *     --steps create-issue,request-reviewers,merge --reviewers some-login \
 *     [--merge-method squash] [--execute]
 *
 * Jira BASIC expects the variable to hold `email:api-token`; Linear RAW
 * expects a personal API key; GitHub BEARER a fine-grained token with Issues
 * and Pull requests read/write on the sandbox repository, plus Contents
 * read/write for merge. Use a sandbox project only: --execute changes the
 * ticket's status, adds a comment and runs every step named.
 */
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import {
  GITHUB_MERGE_METHODS,
  buildRequestedIssue,
  buildTicketHandoffComment,
  evaluateTicketWriteConflict,
  resolveGitHubWorkStateLabels,
  parseTicketActionParameters,
  ticketWriteMarker,
  ticketWriteTargetCategory,
  type GitHubMergeMethod,
  type TicketObservation,
  type TicketWorkStateLabels,
  type TicketWriteAction,
} from "../packages/contracts/src/index.js";
import { providerAuthorizationHeader } from "../apps/worker/src/provider-source-sync.js";
import {
  GitHubTicketWritePort,
  JiraTicketWritePort,
  LinearTicketWritePort,
  TicketProviderError,
  type TicketWritePort,
} from "../apps/worker/src/ticket-write-providers.js";

const { values } = parseArgs({
  options: {
    provider: { type: "string" },
    ticket: { type: "string" },
    repository: { type: "string" },
    "in-progress-label": { type: "string" },
    "completed-label": { type: "string" },
    "base-url": { type: "string" },
    endpoint: { type: "string" },
    "credential-env": { type: "string" },
    scheme: { type: "string" },
    target: { type: "string" },
    reviewers: { type: "string" },
    "jira-issue-type": { type: "string" },
    "merge-method": { type: "string", default: "merge" },
    steps: { type: "string", default: "transition,comment,close" },
    execute: { type: "boolean", default: false },
  },
});

function fail(code: string, detail?: Record<string, unknown> | null): never {
  process.stdout.write(
    `${JSON.stringify({ status: "FAILED", code, ...(detail ? { detail } : {}) })}\n`,
  );
  process.exit(1);
}

const provider = values.provider;
if (provider !== "jira" && provider !== "linear" && provider !== "github") {
  fail("PROVIDER_REQUIRED");
}
const STEP_ACTIONS: Record<string, TicketWriteAction> = {
  transition: "TRANSITION",
  comment: "COMMENT",
  close: "CLOSE",
  "create-issue": "CREATE_ISSUE",
  "request-reviewers": "REQUEST_REVIEWERS",
  merge: "MERGE_PULL_REQUEST",
  "close-pr": "CLOSE_PULL_REQUEST",
};
const steps = values
  .steps!.split(",")
  .map((step) => step.trim().toLowerCase())
  .filter(Boolean);
for (const step of steps) if (!STEP_ACTIONS[step]) fail(`UNKNOWN_STEP_${step}`);
const needsTicket = steps.some((step) => step !== "create-issue");
let ticket = values.ticket?.trim();
if (!ticket && needsTicket) fail("TICKET_REQUIRED");
const mergeMethod = values["merge-method"] as GitHubMergeMethod;
if (!GITHUB_MERGE_METHODS.includes(mergeMethod)) fail("MERGE_METHOD_INVALID");
let repository: string | null = null;
if (provider === "github") {
  repository = values.repository?.trim().toLowerCase() ?? null;
  if (
    !repository ||
    !/^[a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9._-]{1,100}$/u.test(repository)
  ) {
    fail("GITHUB_REPOSITORY_REQUIRED");
  }
  if (ticket) {
    if (!/^[1-9][0-9]{0,9}$/u.test(ticket))
      fail("GITHUB_TICKET_NUMBER_REQUIRED");
    ticket = `${repository}#${ticket}`;
  }
}
const credentialEnv = values["credential-env"]?.trim();
if (!credentialEnv || !/^[A-Z][A-Z0-9_]{1,127}$/u.test(credentialEnv)) {
  fail("CREDENTIAL_ENV_NAME_REQUIRED");
}
const secret = process.env[credentialEnv]?.trim();
if (!secret) fail("CREDENTIAL_ENV_EMPTY");
const scheme = (
  values.scheme ??
  (provider === "jira" ? "BASIC" : provider === "github" ? "BEARER" : "RAW")
).toUpperCase();
if (provider === "github" && scheme !== "BEARER")
  fail("GITHUB_BEARER_REQUIRED");
const authorizationHeader = providerAuthorizationHeader(
  secret,
  scheme,
  provider,
);
let port: TicketWritePort;
if (provider === "github") {
  let labels: TicketWorkStateLabels | undefined;
  try {
    labels = resolveGitHubWorkStateLabels({
      inProgress: values["in-progress-label"],
      completed: values["completed-label"],
    });
  } catch {
    fail("GITHUB_LABEL_INVALID");
  }
  port = new GitHubTicketWritePort({
    authorizationHeader,
    repositories: [repository!],
    labels: labels!,
    mergeMethod,
  });
} else if (provider === "jira") {
  const baseUrl = values["base-url"]?.trim();
  if (!baseUrl || !/^https:\/\/[a-z0-9-]+\.atlassian\.net\/?$/iu.test(baseUrl))
    fail("JIRA_BASE_URL_REQUIRED");
  const issueType = values["jira-issue-type"]?.trim();
  port = new JiraTicketWritePort({
    baseUrl,
    authorizationHeader,
    ...(issueType ? { issueType } : {}),
  });
} else {
  const endpoint = values.endpoint?.trim();
  port = new LinearTicketWritePort({
    authorizationHeader,
    ...(endpoint ? { endpoint } : {}),
  });
}

function emit(record: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

/** Creates (or, without --execute, only shows) one sandbox issue. */
async function createIssueStep(): Promise<Record<string, unknown>> {
  const target = values.target?.trim() ?? repository;
  if (!target) fail("CREATE_TARGET_REQUIRED");
  const intentId = randomUUID();
  const issue = buildRequestedIssue({
    title: "AKP live check: governed issue creation (sandbox)",
    body: "Created by the AKP write-back live check. Safe to close.",
    requesterLabel: "live-check (agent_process)",
    intentId,
  });
  const base = { step: "create-issue", action: "CREATE_ISSUE" };
  if (!(await port.readCreateTarget(target, intentId)).visible)
    return { ...base, outcome: "CONFLICT", code: "TARGET_NOT_VISIBLE" };
  const request = await port.planRequest(
    {
      intentId,
      actionType: "CREATE_ISSUE",
      objectId: target,
      commentBody: null,
      targetCategory: null,
      parameters: issue,
    },
    null,
  );
  const shown = {
    method: request.method,
    url: request.url,
    body: request.body,
  };
  if (!values.execute) return { ...base, outcome: "DRY_RUN", request: shown };
  const sent = await port.send(request);
  return {
    ...base,
    outcome: "SUCCEEDED",
    providerStatusCode: sent.statusCode,
    response: sent.response,
    // The retry rule: a second attempt finds the issue and is skipped. A
    // provider's search index may lag a few seconds behind.
    markerFoundOnReRead: (await port.readCreateTarget(target, intentId))
      .markerPresent,
  };
}

async function main(): Promise<void> {
  if (!needsTicket) {
    const record = await createIssueStep();
    emit(record);
    const failed = record.outcome === "CONFLICT";
    emit({ status: failed ? "CHECK_FAILED" : "PASSED", steps: 1 });
    if (failed) process.exitCode = 1;
    return;
  }
  const initial = await port.readTicket(ticket!, null);
  if (!initial) fail("TICKET_NOT_VISIBLE_TO_WRITE_CREDENTIAL");
  // AKP's observation, as the planner would have recorded it.
  const observed: TicketObservation = {
    sourceVersion: initial.updatedAt,
    status: initial.status,
    assigneeId: initial.assigneeId,
  };
  emit({
    step: "read",
    provider,
    ticket,
    mode: values.execute ? "LIVE" : "DRY_RUN",
    status: initial.status,
    statusCategory: initial.statusCategory,
    ...(initial.isPullRequest !== undefined
      ? { isPullRequest: initial.isPullRequest }
      : {}),
    assigned: Boolean(initial.assigneeId),
    updatedAt: initial.updatedAt,
  });
  const akpStatuses: string[] = [];
  const results: Array<Record<string, unknown>> = [];
  for (const step of steps) {
    const action = STEP_ACTIONS[step]!;
    if (action === "CREATE_ISSUE") {
      const record = await createIssueStep();
      emit(record);
      results.push(record);
      continue;
    }
    const parameters =
      action === "REQUEST_REVIEWERS"
        ? parseTicketActionParameters(action, {
            reviewers: (values.reviewers ?? "")
              .split(",")
              .map((login) => login.trim())
              .filter(Boolean),
          })
        : {};
    const intentId = randomUUID();
    const marker = action === "COMMENT" ? ticketWriteMarker(intentId) : null;
    const commentBody =
      action === "COMMENT"
        ? buildTicketHandoffComment({
            handoff: {
              summary: "AKP live write-back check (sandbox)",
              completed: ["Transition to the in-progress category"],
              remaining: ["Close after human approval"],
              blockers: [],
              testOutcomes: ["live sandbox check"],
            },
            agentPrincipalLabel: "live-check (agent_process)",
            intentId,
          })
        : null;
    const current = await port.readTicket(ticket!, marker, {
      pullRequestDetails: true,
    });
    const check = evaluateTicketWriteConflict({
      action,
      observed,
      current: current ?? {
        visible: false,
        updatedAt: null,
        status: null,
        statusCategory: "UNKNOWN",
        assigneeId: null,
        markerPresent: false,
      },
      akpResultingStatuses: akpStatuses,
      parameters,
    });
    if (check.kind !== "PROCEED" || !current) {
      const record = {
        step,
        action,
        outcome: check.kind,
        ...check,
        ...(current?.pullRequest ? { pullRequest: current.pullRequest } : {}),
      };
      emit(record);
      results.push(record);
      continue;
    }
    const request = await port.planRequest(
      {
        intentId,
        actionType: action,
        parameters,
        // Linear comment input takes the issue's canonical id.
        objectId: current.id ?? ticket!,
        commentBody,
        targetCategory: ticketWriteTargetCategory(action),
      },
      current,
    );
    const shown = {
      method: request.method,
      url: request.url,
      body: request.body,
      ...(request.before?.length ? { before: request.before } : {}),
      ...(request.after?.length ? { after: request.after } : {}),
    };
    if (!values.execute) {
      const record = { step, action, outcome: "DRY_RUN", request: shown };
      emit(record);
      results.push(record);
      continue;
    }
    const sent = await port.send(request);
    if (request.resultingStatus) akpStatuses.push(request.resultingStatus);
    const after = await port.readTicket(ticket!, marker);
    const record: Record<string, unknown> = {
      step,
      action,
      outcome: "SUCCEEDED",
      providerStatusCode: sent.statusCode,
      response: sent.response,
      statusAfter: after?.status ?? null,
      statusCategoryAfter: after?.statusCategory ?? null,
      ...(after?.labels ? { labelsAfter: after.labels } : {}),
    };
    if (action === "COMMENT") {
      // The retry rule: AKP's marker is found, so a second attempt is skipped.
      const retry = evaluateTicketWriteConflict({
        action,
        observed,
        current: after ?? current,
      });
      record.markerFoundOnReRead = after?.markerPresent ?? false;
      record.retryDecision = retry;
    }
    emit(record);
    results.push(record);
  }
  const failed = results.some(
    (result) =>
      result.outcome === "CONFLICT" ||
      (result.action === "COMMENT" &&
        result.outcome === "SUCCEEDED" &&
        result.markerFoundOnReRead !== true),
  );
  emit({ status: failed ? "CHECK_FAILED" : "PASSED", steps: results.length });
  if (failed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  fail(
    error instanceof TicketProviderError
      ? error.code
      : error instanceof Error && /^[A-Z0-9_]+$/u.test(error.message)
        ? error.message
        : "LIVE_CHECK_ERROR",
    error instanceof TicketProviderError ? error.detail : null,
  );
});
