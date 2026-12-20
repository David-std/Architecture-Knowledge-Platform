/**
 * Live sandbox check for governed ticket write-back (S4.10).
 *
 * Runs the product's Jira/Linear write adapters, conflict rules and comment
 * builder against ONE sandbox ticket, in journey order: transition to the
 * in-progress category, handoff comment (then a re-read proving the
 * idempotency marker is found), close to the done category. Without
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
 * Jira BASIC expects the variable to hold `email:api-token`; Linear RAW
 * expects a personal API key. Use a sandbox project only: --execute changes
 * the ticket's status and adds a comment.
 */
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import {
  buildTicketHandoffComment,
  evaluateTicketWriteConflict,
  ticketWriteMarker,
  type TicketObservation,
  type TicketWriteAction,
} from "../packages/contracts/src/index.js";
import { providerAuthorizationHeader } from "../apps/worker/src/provider-source-sync.js";
import {
  JiraTicketWritePort,
  LinearTicketWritePort,
  TicketProviderError,
  type TicketWritePort,
} from "../apps/worker/src/ticket-write-providers.js";

const { values } = parseArgs({
  options: {
    provider: { type: "string" },
    ticket: { type: "string" },
    "base-url": { type: "string" },
    endpoint: { type: "string" },
    "credential-env": { type: "string" },
    scheme: { type: "string" },
    steps: { type: "string", default: "transition,comment,close" },
    execute: { type: "boolean", default: false },
  },
});

function fail(code: string): never {
  process.stdout.write(`${JSON.stringify({ status: "FAILED", code })}\n`);
  process.exit(1);
}

const provider = values.provider;
if (provider !== "jira" && provider !== "linear") fail("PROVIDER_REQUIRED");
const ticket = values.ticket?.trim();
if (!ticket) fail("TICKET_REQUIRED");
const credentialEnv = values["credential-env"]?.trim();
if (!credentialEnv || !/^[A-Z][A-Z0-9_]{1,127}$/u.test(credentialEnv)) {
  fail("CREDENTIAL_ENV_NAME_REQUIRED");
}
const secret = process.env[credentialEnv]?.trim();
if (!secret) fail("CREDENTIAL_ENV_EMPTY");
const scheme = (
  values.scheme ?? (provider === "jira" ? "BASIC" : "RAW")
).toUpperCase();
const authorizationHeader = providerAuthorizationHeader(
  secret,
  scheme,
  provider,
);
let port: TicketWritePort;
if (provider === "jira") {
  const baseUrl = values["base-url"]?.trim();
  if (!baseUrl || !/^https:\/\/[a-z0-9-]+\.atlassian\.net\/?$/iu.test(baseUrl))
    fail("JIRA_BASE_URL_REQUIRED");
  port = new JiraTicketWritePort({ baseUrl, authorizationHeader });
} else {
  const endpoint = values.endpoint?.trim();
  port = new LinearTicketWritePort({
    authorizationHeader,
    ...(endpoint ? { endpoint } : {}),
  });
}

const STEP_ACTIONS: Record<string, TicketWriteAction> = {
  transition: "TRANSITION",
  comment: "COMMENT",
  close: "CLOSE",
};
const steps = values
  .steps!.split(",")
  .map((step) => step.trim().toLowerCase())
  .filter(Boolean);
for (const step of steps) if (!STEP_ACTIONS[step]) fail(`UNKNOWN_STEP_${step}`);

function emit(record: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

async function main(): Promise<void> {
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
    assigned: Boolean(initial.assigneeId),
    updatedAt: initial.updatedAt,
  });
  const akpStatuses: string[] = [];
  const results: Array<Record<string, unknown>> = [];
  for (const step of steps) {
    const action = STEP_ACTIONS[step]!;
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
    const current = await port.readTicket(ticket!, marker);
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
    });
    if (check.kind !== "PROCEED" || !current) {
      const record = { step, action, outcome: check.kind, ...check };
      emit(record);
      results.push(record);
      continue;
    }
    const request = await port.planRequest(
      {
        actionType: action,
        // Linear comment input takes the issue's canonical id.
        objectId: current.id ?? ticket!,
        commentBody,
        targetCategory:
          action === "TRANSITION"
            ? "IN_PROGRESS"
            : action === "CLOSE"
              ? "DONE"
              : null,
      },
      current,
    );
    const shown = {
      method: request.method,
      url: request.url,
      body: request.body,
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
  );
});
