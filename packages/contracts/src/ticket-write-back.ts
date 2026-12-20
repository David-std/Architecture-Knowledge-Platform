/**
 * Governed ticket write-back rules.
 *
 * AKP may write to an external tracker (Jira Cloud, Linear, GitHub issues and
 * pull requests) only through a durable write intent derived from its own
 * coordination records: a claim moves the linked ticket to the provider's
 * in-progress category (on GitHub: an AKP work-state label), a structured
 * handoff adds a comment, and a verified completion proposes closing the
 * ticket (on a GitHub pull request: only the completed label; AKP never
 * closes or merges a pull request). Ticket content is untrusted input; nothing in this
 * module reads a ticket title, description or comment as an instruction. The
 * only ticket fields a rule looks at are the conflict-detection fields
 * (visibility, status, status category, assignee and update time) and the
 * presence of AKP's own idempotency marker.
 */
import { credentialKinds } from "./credential-screen.js";

export const TICKET_WRITE_ACTIONS = ["COMMENT", "TRANSITION", "CLOSE"] as const;
export type TicketWriteAction = (typeof TICKET_WRITE_ACTIONS)[number];

export const TICKET_WRITE_DECISIONS = [
  "ALLOW",
  "REQUIRE_APPROVAL",
  "DENY",
] as const;
export type TicketWriteDecision = (typeof TICKET_WRITE_DECISIONS)[number];

export const TICKET_WRITE_INTENT_STATUSES = [
  "PENDING_APPROVAL",
  "READY",
  "EXECUTING",
  "SUCCEEDED",
  "SKIPPED",
  "CONFLICT",
  "FAILED",
  "DRY_RUN",
  "DENIED",
  "REJECTED",
] as const;
export type TicketWriteIntentStatus =
  (typeof TICKET_WRITE_INTENT_STATUSES)[number];

export const TICKET_WRITE_MODES = ["DRY_RUN", "LIVE"] as const;
export type TicketWriteMode = (typeof TICKET_WRITE_MODES)[number];

export const TICKET_WRITE_PROVIDERS = ["jira", "linear", "github"] as const;
export type TicketWriteProvider = (typeof TICKET_WRITE_PROVIDERS)[number];

/**
 * GitHub has no workflow states: AKP marks its own work state on an issue or
 * pull request with labels, configurable per connector.
 */
export interface TicketWorkStateLabels {
  inProgress: string;
  completed: string;
}

export const DEFAULT_GITHUB_WORK_STATE_LABELS: Readonly<TicketWorkStateLabels> =
  Object.freeze({ inProgress: "akp:in-progress", completed: "akp:done" });

/**
 * A work-state label name AKP may apply: 1 to 50 characters (GitHub's limit),
 * starting with a letter or digit, without spaces, commas or markup.
 */
export const GITHUB_WORK_STATE_LABEL_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9:._/-]{0,49}$/u;

/** Resolves and validates the labels for a GitHub write-back connector. */
export function resolveGitHubWorkStateLabels(
  input:
    | { inProgress?: string | undefined; completed?: string | undefined }
    | null
    | undefined,
): TicketWorkStateLabels {
  const labels = {
    inProgress:
      input?.inProgress ?? DEFAULT_GITHUB_WORK_STATE_LABELS.inProgress,
    completed: input?.completed ?? DEFAULT_GITHUB_WORK_STATE_LABELS.completed,
  };
  if (
    !GITHUB_WORK_STATE_LABEL_PATTERN.test(labels.inProgress) ||
    !GITHUB_WORK_STATE_LABEL_PATTERN.test(labels.completed)
  ) {
    throw new TicketWritePolicyError("TICKET_WRITE_LABEL_INVALID");
  }
  if (labels.inProgress.toLowerCase() === labels.completed.toLowerCase()) {
    throw new TicketWritePolicyError("TICKET_WRITE_LABELS_MUST_DIFFER");
  }
  return labels;
}

/** Provider-neutral status category a transition targets. */
export type TicketStatusCategory =
  "NOT_STARTED" | "IN_PROGRESS" | "DONE" | "UNKNOWN";

/** The category each state-changing action moves a ticket to. */
export function ticketWriteTargetCategory(
  action: TicketWriteAction,
): "IN_PROGRESS" | "DONE" | null {
  if (action === "TRANSITION") return "IN_PROGRESS";
  if (action === "CLOSE") return "DONE";
  return null;
}

/**
 * Defaults when no rule matches: every action needs a human decision. A
 * write-back connector is already off until an operator enables it; once on,
 * AKP still asks before each write unless the operator allows an action.
 */
export const DEFAULT_TICKET_WRITE_DECISIONS: Readonly<
  Record<TicketWriteAction, TicketWriteDecision>
> = Object.freeze({
  COMMENT: "REQUIRE_APPROVAL",
  TRANSITION: "REQUIRE_APPROVAL",
  CLOSE: "REQUIRE_APPROVAL",
});

export interface TicketWritePolicyRule {
  actionType: TicketWriteAction;
  decision: TicketWriteDecision;
  /** Null: the rule applies to every principal in the vault. */
  agentPrincipalId: string | null;
}

export class TicketWritePolicyError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "TicketWritePolicyError";
  }
}

/**
 * Validates a rule an operator wants to store. Closing a ticket always
 * requires a human decision in v1: CLOSE cannot be set to ALLOW.
 */
export function assertTicketWritePolicyRule(rule: TicketWritePolicyRule): void {
  if (!TICKET_WRITE_ACTIONS.includes(rule.actionType)) {
    throw new TicketWritePolicyError("TICKET_WRITE_ACTION_INVALID");
  }
  if (!TICKET_WRITE_DECISIONS.includes(rule.decision)) {
    throw new TicketWritePolicyError("TICKET_WRITE_DECISION_INVALID");
  }
  if (rule.actionType === "CLOSE" && rule.decision === "ALLOW") {
    throw new TicketWritePolicyError("TICKET_CLOSE_REQUIRES_APPROVAL");
  }
}

/**
 * The decision for one action by one principal in one vault. A rule for the
 * principal wins over a vault-wide rule; with neither, the default applies.
 * CLOSE is clamped to REQUIRE_APPROVAL even if a stored rule says ALLOW, so a
 * row written around the API cannot make closing unattended.
 */
export function resolveTicketWriteDecision(
  rules: readonly TicketWritePolicyRule[],
  action: TicketWriteAction,
  agentPrincipalId: string | null,
): TicketWriteDecision {
  const forAction = rules.filter((rule) => rule.actionType === action);
  const principalRule = agentPrincipalId
    ? forAction.find((rule) => rule.agentPrincipalId === agentPrincipalId)
    : undefined;
  const vaultRule = forAction.find((rule) => rule.agentPrincipalId === null);
  const decision =
    principalRule?.decision ??
    vaultRule?.decision ??
    DEFAULT_TICKET_WRITE_DECISIONS[action];
  if (action === "CLOSE" && decision === "ALLOW") return "REQUIRE_APPROVAL";
  return decision;
}

/** The intent status a policy decision starts from. */
export function initialTicketWriteIntentStatus(
  decision: TicketWriteDecision,
): Extract<TicketWriteIntentStatus, "READY" | "PENDING_APPROVAL" | "DENIED"> {
  if (decision === "ALLOW") return "READY";
  if (decision === "DENY") return "DENIED";
  return "PENDING_APPROVAL";
}

/**
 * Idempotency key of a write intent: one intent per action, coordination
 * event and ticket, so a redelivered event never plans a second write.
 */
export function ticketWriteIdempotencyKey(input: {
  action: TicketWriteAction;
  workspaceEventId: string;
  connectorId: string;
  objectId: string;
}): string {
  return [
    "ticket-write",
    input.action,
    input.workspaceEventId,
    input.connectorId,
    encodeURIComponent(input.objectId),
  ].join(":");
}

/** Visible marker AKP puts in every comment, used to detect a prior post. */
export function ticketWriteMarker(intentId: string): string {
  return `akp-intent:${intentId}`;
}

// --- Comment body -----------------------------------------------------------

export const TICKET_COMMENT_LIMITS = Object.freeze({
  summaryCharacters: 600,
  itemCharacters: 300,
  itemsPerList: 8,
  totalCharacters: 3000,
});

const ABSOLUTE_PATH =
  /(?:\b[A-Za-z]:[\\/]|\\\\[^\s\\]+\\|file:\/\/|(?<![\w.])\/(?:Users|home|tmp|var|etc|opt|srv|root|mnt|private)\/)[^\s"'<>()]*/g;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const INVISIBLE = /[​-‏‪-‮⁠-⁩﻿]/g;
const HTML_TAG = /<\/?[A-Za-z][^<>]*>/g;
const MARKDOWN_LINK = /!?\[([^\]]*)\]\([^)]*\)/g;
const LEADING_BLOCK_MARKER = /^(?:\s*(?:[-*+>]|#{1,6}|\d+[.)])\s+)+/;

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

/**
 * One line of comment text from AKP's own handoff record. It is flattened to
 * a single line, stripped of HTML, link and block markup, local paths are
 * removed and a credential-shaped value replaces the whole line.
 */
export function sanitizeTicketCommentText(
  value: string,
  limit: number = TICKET_COMMENT_LIMITS.itemCharacters,
): string {
  if (credentialKinds(value).length) return "[removed: possible credential]";
  const flattened = value
    .normalize("NFC")
    .replace(CONTROL, " ")
    .replace(INVISIBLE, "")
    .replace(/\s+/g, " ")
    .replace(HTML_TAG, " ")
    .replace(MARKDOWN_LINK, "$1")
    .replace(ABSOLUTE_PATH, "[local path removed]")
    .replace(LEADING_BLOCK_MARKER, "")
    .replace(/\s+/g, " ")
    .trim();
  return truncate(flattened, limit);
}

export interface TicketHandoffRecord {
  summary: string;
  completed: readonly string[];
  remaining: readonly string[];
  blockers: readonly string[];
  testOutcomes: readonly string[];
}

/**
 * The comment AKP posts for a handoff, as plain text lines. It is built only
 * from the structured handoff AKP stored, never from ticket content, and is
 * attributed to AKP and the agent principal that made the handoff.
 */
export function buildTicketHandoffComment(input: {
  handoff: TicketHandoffRecord;
  agentPrincipalLabel: string;
  intentId: string;
}): string {
  const lines: string[] = [
    "AKP handoff update",
    `Posted by AKP for agent principal: ${sanitizeTicketCommentText(input.agentPrincipalLabel, 120)}`,
    `Summary: ${sanitizeTicketCommentText(input.handoff.summary, TICKET_COMMENT_LIMITS.summaryCharacters)}`,
  ];
  const section = (title: string, items: readonly string[]): void => {
    const cleaned = items
      .map((item) => sanitizeTicketCommentText(item))
      .filter(Boolean);
    if (!cleaned.length) return;
    lines.push(`${title}:`);
    for (const item of cleaned.slice(0, TICKET_COMMENT_LIMITS.itemsPerList)) {
      lines.push(`- ${item}`);
    }
    if (cleaned.length > TICKET_COMMENT_LIMITS.itemsPerList) {
      lines.push(
        `- (${cleaned.length - TICKET_COMMENT_LIMITS.itemsPerList} more in AKP)`,
      );
    }
  };
  section("Completed", input.handoff.completed);
  section("Remaining", input.handoff.remaining);
  section("Blockers", input.handoff.blockers);
  section("Tests", input.handoff.testOutcomes);
  const footer = `Ref: ${ticketWriteMarker(input.intentId)}`;
  const budget =
    TICKET_COMMENT_LIMITS.totalCharacters - footer.length - "\n…\n".length;
  let body = "";
  for (const line of lines) {
    const next = body ? `${body}\n${line}` : line;
    if (next.length > budget) {
      body = `${body}\n…`;
      break;
    }
    body = next;
  }
  return `${body}\n${footer}`;
}

/** Markdown-escaped comment body for providers that render Markdown. */
export function ticketCommentMarkdown(body: string): string {
  return body
    .split("\n")
    .map((line) => {
      const bullet = line.startsWith("- ");
      const text = bullet ? line.slice(2) : line;
      const escaped = text.replace(/[\\`*_{}[\]()#+!|<>~=]/g, "\\$&");
      return bullet ? `- ${escaped}` : escaped;
    })
    .join("\n");
}

// --- Conflict detection -----------------------------------------------------

/** What AKP knew about the ticket when it planned the write. */
export interface TicketObservation {
  sourceVersion: string | null;
  status: string | null;
  assigneeId: string | null;
}

/** The ticket as re-read with the write credential just before writing. */
export interface TicketSnapshot {
  visible: boolean;
  updatedAt: string | null;
  status: string | null;
  statusCategory: TicketStatusCategory;
  assigneeId: string | null;
  /** True when a comment carrying this intent's marker already exists. */
  markerPresent: boolean;
}

export type TicketWriteCheck =
  | { kind: "PROCEED" }
  | { kind: "SKIP"; code: "ALREADY_APPLIED" | "ALREADY_IN_TARGET_STATE" }
  | {
      kind: "CONFLICT";
      code:
        "TICKET_NOT_VISIBLE" | "ALREADY_DONE" | "REASSIGNED" | "STATUS_MOVED";
    };

/**
 * Decides whether a write may proceed against the ticket as it is now.
 *
 * - A ticket the write credential cannot see is a conflict.
 * - A comment whose marker is already present was posted by an earlier
 *   attempt and is skipped; a comment conflicts only with a ticket that
 *   someone other than AKP closed, not with other status or assignee changes.
 * - A transition to in progress is skipped when the ticket is already in
 *   progress and is a conflict when it is already done.
 * - A close is skipped when the ticket is already done.
 * - Otherwise, if the ticket changed since AKP's observation, a different
 *   assignee or a status other than the observed one (or one AKP itself set
 *   through an earlier write) is a conflict.
 */
export function evaluateTicketWriteConflict(input: {
  action: TicketWriteAction;
  observed: TicketObservation;
  current: TicketSnapshot;
  /** Status names AKP's own earlier successful writes left the ticket in. */
  akpResultingStatuses?: readonly string[];
}): TicketWriteCheck {
  const { action, observed, current } = input;
  if (!current.visible) return { kind: "CONFLICT", code: "TICKET_NOT_VISIBLE" };
  if (action === "COMMENT") {
    if (current.markerPresent) return { kind: "SKIP", code: "ALREADY_APPLIED" };
    // A handoff note on a ticket someone else closed no longer describes
    // live work; one AKP closed itself may still be annotated.
    const akpClosed =
      current.status !== undefined &&
      current.status !== null &&
      (input.akpResultingStatuses ?? []).includes(current.status);
    return current.statusCategory === "DONE" && !akpClosed
      ? { kind: "CONFLICT", code: "ALREADY_DONE" }
      : { kind: "PROCEED" };
  }
  if (action === "TRANSITION") {
    if (current.statusCategory === "IN_PROGRESS") {
      return { kind: "SKIP", code: "ALREADY_IN_TARGET_STATE" };
    }
    if (current.statusCategory === "DONE") {
      return { kind: "CONFLICT", code: "ALREADY_DONE" };
    }
  }
  if (action === "CLOSE" && current.statusCategory === "DONE") {
    return { kind: "SKIP", code: "ALREADY_IN_TARGET_STATE" };
  }
  if (
    observed.sourceVersion &&
    current.updatedAt &&
    sameInstant(observed.sourceVersion, current.updatedAt)
  ) {
    return { kind: "PROCEED" };
  }
  if ((observed.assigneeId ?? null) !== (current.assigneeId ?? null)) {
    return { kind: "CONFLICT", code: "REASSIGNED" };
  }
  const akpStatuses = new Set(input.akpResultingStatuses ?? []);
  if (
    (observed.status ?? null) !== (current.status ?? null) &&
    !(current.status && akpStatuses.has(current.status))
  ) {
    return { kind: "CONFLICT", code: "STATUS_MOVED" };
  }
  return { kind: "PROCEED" };
}

function sameInstant(left: string, right: string): boolean {
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs)) {
    return leftMs === rightMs;
  }
  return left === right;
}
