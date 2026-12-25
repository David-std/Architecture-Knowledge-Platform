/**
 * Governed ticket write-back rules.
 *
 * AKP may write to an external tracker (Jira Cloud, Linear, GitHub issues and
 * pull requests) only through a durable write intent. An intent comes either
 * from AKP's own coordination records (a claim moves the linked ticket to the
 * provider's in-progress category, on GitHub an AKP work-state label; a
 * structured handoff adds a comment; a verified completion closes the ticket,
 * on a GitHub pull request only the completed label) or from an authenticated
 * principal's typed request (create an issue; on GitHub request reviewers,
 * merge or close a pull request). The team policy
 * (`team-governance-policy.ts`) decides each intent: ALLOW, REQUIRE_APPROVAL
 * or DENY. Ticket content is untrusted input; nothing in this module reads a
 * ticket title, description or comment as an instruction. The only ticket
 * fields a rule looks at are the conflict-detection fields (visibility,
 * status, status category, assignee, update time, pull request mergeability
 * and head commit, requested reviewers) and the presence of AKP's own
 * idempotency marker. AKP never pushes code, commits or branches.
 */
import { credentialKinds } from "./credential-screen.js";
import { resolveGovernedActionDecision } from "./team-governance-policy.js";

export const TICKET_WRITE_ACTIONS = [
  "COMMENT",
  "TRANSITION",
  "CLOSE",
  "CREATE_ISSUE",
  "REQUEST_REVIEWERS",
  "MERGE_PULL_REQUEST",
  "CLOSE_PULL_REQUEST",
] as const;
export type TicketWriteAction = (typeof TICKET_WRITE_ACTIONS)[number];

/** Actions an authenticated principal requests explicitly. */
export const REQUESTED_TICKET_ACTIONS = [
  "CREATE_ISSUE",
  "REQUEST_REVIEWERS",
  "MERGE_PULL_REQUEST",
  "CLOSE_PULL_REQUEST",
] as const;
export type RequestedTicketAction = (typeof REQUESTED_TICKET_ACTIONS)[number];

export const TICKET_WRITE_REASONS = [
  "CLAIM_ACQUIRED",
  "HANDOFF",
  "VERIFIED_COMPLETION",
  "AGENT_REQUEST",
] as const;
export type TicketWriteReason = (typeof TICKET_WRITE_REASONS)[number];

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

/** The providers each action exists for. */
export const TICKET_WRITE_ACTION_PROVIDERS: Readonly<
  Record<TicketWriteAction, readonly TicketWriteProvider[]>
> = Object.freeze({
  COMMENT: TICKET_WRITE_PROVIDERS,
  TRANSITION: TICKET_WRITE_PROVIDERS,
  CLOSE: TICKET_WRITE_PROVIDERS,
  CREATE_ISSUE: TICKET_WRITE_PROVIDERS,
  REQUEST_REVIEWERS: ["github"],
  MERGE_PULL_REQUEST: ["github"],
  CLOSE_PULL_REQUEST: ["github"],
});

export function ticketActionSupported(
  action: TicketWriteAction,
  provider: string,
): boolean {
  return (TICKET_WRITE_ACTION_PROVIDERS[action] as readonly string[]).includes(
    provider,
  );
}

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

// --- Per-connector action settings -------------------------------------------

export const GITHUB_MERGE_METHODS = ["merge", "squash", "rebase"] as const;
export type GitHubMergeMethod = (typeof GITHUB_MERGE_METHODS)[number];

/**
 * Settings of the requested actions for one write-back connector: where an
 * issue may be created (Jira project keys, Linear team ids, GitHub
 * `owner/repo`; GitHub defaults to the connector's repositories), the Jira
 * issue type, and the merge method GitHub uses.
 */
export interface TicketActionSettings {
  createIssueTargets: string[];
  /** How its tool calls each target, when that is not its identifier. */
  createIssueTargetNames: Record<string, string>;
  jiraIssueType: string;
  mergeMethod: GitHubMergeMethod;
}

export const DEFAULT_TICKET_ACTION_SETTINGS: Readonly<TicketActionSettings> =
  Object.freeze({
    createIssueTargets: [],
    createIssueTargetNames: {},
    jiraIssueType: "Task",
    mergeMethod: "merge",
  });

const CREATE_TARGET_PATTERN: Readonly<Record<TicketWriteProvider, RegExp>> =
  Object.freeze({
    jira: /^[A-Z][A-Z0-9_]{0,49}$/u,
    linear: /^[A-Za-z0-9-]{1,64}$/u,
    github: /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/u,
  });

/** Validates and normalizes action settings for a connector's provider. */
export function resolveTicketActionSettings(
  provider: TicketWriteProvider,
  input:
    | {
        createIssueTargets?: readonly string[] | undefined;
        createIssueTargetNames?: Readonly<Record<string, string>> | undefined;
        jiraIssueType?: string | undefined;
        mergeMethod?: string | undefined;
      }
    | null
    | undefined,
): TicketActionSettings {
  const targets = [
    ...new Set(
      (input?.createIssueTargets ?? []).map((target) =>
        provider === "github" ? target.trim().toLowerCase() : target.trim(),
      ),
    ),
  ];
  if (
    targets.length > 50 ||
    targets.some((target) => !CREATE_TARGET_PATTERN[provider].test(target))
  ) {
    throw new TicketWritePolicyError("TICKET_CREATE_TARGET_INVALID");
  }
  const jiraIssueType = (
    input?.jiraIssueType ?? DEFAULT_TICKET_ACTION_SETTINGS.jiraIssueType
  ).trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,59}$/u.test(jiraIssueType)) {
    throw new TicketWritePolicyError("TICKET_JIRA_ISSUE_TYPE_INVALID");
  }
  const mergeMethod =
    input?.mergeMethod ?? DEFAULT_TICKET_ACTION_SETTINGS.mergeMethod;
  if (!(GITHUB_MERGE_METHODS as readonly string[]).includes(mergeMethod)) {
    throw new TicketWritePolicyError("TICKET_MERGE_METHOD_INVALID");
  }
  return {
    createIssueTargets: targets,
    createIssueTargetNames: Object.fromEntries(
      Object.entries(input?.createIssueTargetNames ?? {}).filter(([target]) =>
        targets.includes(target),
      ),
    ),
    jiraIssueType,
    mergeMethod: mergeMethod as GitHubMergeMethod,
  };
}

/** Where an issue may be created for a connector. */
export function allowedCreateIssueTargets(input: {
  provider: TicketWriteProvider;
  settings: TicketActionSettings;
  /** GitHub: the connector's configured repositories. */
  repositories: readonly string[];
}): string[] {
  if (input.provider !== "github") return input.settings.createIssueTargets;
  const configured = input.repositories.map((repository) =>
    repository.toLowerCase(),
  );
  if (!input.settings.createIssueTargets.length) return configured;
  return input.settings.createIssueTargets.filter((target) =>
    configured.includes(target),
  );
}

/** Provider-neutral status category a transition targets. */
export type TicketStatusCategory =
  "NOT_STARTED" | "IN_PROGRESS" | "DONE" | "UNKNOWN";

/** The category each state-changing action moves a ticket to. */
export function ticketWriteTargetCategory(
  action: TicketWriteAction,
): "IN_PROGRESS" | "DONE" | null {
  if (action === "TRANSITION") return "IN_PROGRESS";
  if (
    action === "CLOSE" ||
    action === "MERGE_PULL_REQUEST" ||
    action === "CLOSE_PULL_REQUEST"
  ) {
    return "DONE";
  }
  return null;
}

export class TicketWritePolicyError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "TicketWritePolicyError";
  }
}

/** The intent status a policy decision starts from. */
export function initialTicketWriteIntentStatus(
  decision: "ALLOW" | "REQUIRE_APPROVAL" | "DENY",
): Extract<TicketWriteIntentStatus, "READY" | "PENDING_APPROVAL" | "DENIED"> {
  if (decision === "ALLOW") return "READY";
  if (decision === "DENY") return "DENIED";
  return "PENDING_APPROVAL";
}

/**
 * Idempotency key of a write intent: one intent per action, origin and
 * ticket, so a redelivered event or a repeated request never plans a second
 * write. The origin is the coordination event id, or for a requested action
 * `request:<principal>:<client key>`.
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

/** Visible marker AKP puts in every comment and issue it writes. */
export function ticketWriteMarker(intentId: string): string {
  return `akp-intent:${intentId}`;
}

/** Jira label carrying the marker (Jira labels cannot hold a colon search). */
export function ticketWriteMarkerLabel(intentId: string): string {
  return `akp-intent-${intentId}`;
}

// --- Requested action parameters ----------------------------------------------

/** A GitHub login (user) a review may be requested from. */
export const GITHUB_LOGIN_PATTERN =
  /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/u;

export const TICKET_ISSUE_LIMITS = Object.freeze({
  titleCharacters: 200,
  bodyLines: 60,
  bodyCharacters: 6000,
  reviewers: 15,
});

/** Typed parameters of a requested action, as stored on the intent. */
export type TicketActionParameters =
  | { action: "CREATE_ISSUE"; title: string; body: string }
  | { action: "REQUEST_REVIEWERS"; reviewers: string[] }
  | { action: "MERGE_PULL_REQUEST"; expectedHeadSha: string | null }
  | { action: "CLOSE_PULL_REQUEST" };

/**
 * Validates a principal's request parameters. Text is not interpreted: an
 * issue title and body are sanitized and attributed when AKP builds the
 * issue (`buildRequestedIssue`).
 */
export function parseTicketActionParameters(
  action: RequestedTicketAction,
  input: Record<string, unknown>,
): TicketActionParameters {
  if (action === "CREATE_ISSUE") {
    const title = typeof input.title === "string" ? input.title.trim() : "";
    const body = typeof input.body === "string" ? input.body : "";
    if (!title || title.length > TICKET_ISSUE_LIMITS.titleCharacters * 2) {
      throw new TicketWritePolicyError("TICKET_ISSUE_TITLE_INVALID");
    }
    if (body.length > TICKET_ISSUE_LIMITS.bodyCharacters * 2) {
      throw new TicketWritePolicyError("TICKET_ISSUE_BODY_TOO_LONG");
    }
    return { action, title, body };
  }
  if (action === "REQUEST_REVIEWERS") {
    const reviewers = Array.isArray(input.reviewers)
      ? input.reviewers.filter(
          (reviewer): reviewer is string => typeof reviewer === "string",
        )
      : [];
    if (
      !reviewers.length ||
      reviewers.length > TICKET_ISSUE_LIMITS.reviewers ||
      reviewers.some((reviewer) => !GITHUB_LOGIN_PATTERN.test(reviewer))
    ) {
      throw new TicketWritePolicyError("TICKET_REVIEWERS_INVALID");
    }
    return {
      action,
      reviewers: [...new Set(reviewers.map((login) => login.toLowerCase()))],
    };
  }
  if (action === "MERGE_PULL_REQUEST") {
    const sha = input.expectedHeadSha;
    if (sha !== undefined && sha !== null) {
      if (typeof sha !== "string" || !/^[0-9a-f]{40}$/u.test(sha)) {
        throw new TicketWritePolicyError("TICKET_EXPECTED_HEAD_SHA_INVALID");
      }
      return { action, expectedHeadSha: sha };
    }
    return { action, expectedHeadSha: null };
  }
  return { action };
}

/**
 * The issue AKP opens for a principal's request: a one-line sanitized title
 * and a sanitized body (one sanitized line per input line, bounded),
 * attributed to AKP and the requesting principal and ending with AKP's
 * marker.
 */
export function buildRequestedIssue(input: {
  title: string;
  body: string;
  requesterLabel: string;
  intentId: string;
}): { title: string; body: string } {
  const title = sanitizeTicketCommentText(
    input.title,
    TICKET_ISSUE_LIMITS.titleCharacters,
  );
  const lines = input.body
    .split(/\r?\n/u)
    .map((line) => sanitizeTicketCommentText(line, 500))
    .slice(0, TICKET_ISSUE_LIMITS.bodyLines);
  const footer = [
    `Opened by AKP for: ${sanitizeTicketCommentText(input.requesterLabel, 120)}`,
    `Ref: ${ticketWriteMarker(input.intentId)}`,
  ].join("\n");
  const budget =
    TICKET_ISSUE_LIMITS.bodyCharacters - footer.length - "\n\n…\n".length;
  let body = "";
  for (const line of lines) {
    const next = body ? `${body}\n${line}` : line;
    if (next.length > budget) {
      body = `${body}\n…`;
      break;
    }
    body = next;
  }
  return {
    title: title || "AKP issue",
    body: `${body.trim() ? `${body.trimEnd()}\n\n` : ""}${footer}`,
  };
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

/** Pull request state a requested pull-request action is checked against. */
export interface PullRequestSnapshot {
  draft: boolean;
  merged: boolean;
  /** GitHub's `mergeable`; null while GitHub is still computing it. */
  mergeable: boolean | null;
  /** GitHub's `mergeable_state` (clean, has_hooks, blocked, behind, ...). */
  mergeableState: string | null;
  headSha: string | null;
  /** Lowercase logins whose review is already requested. */
  requestedReviewers: readonly string[];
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
  /** GitHub: the object is a pull request. */
  isPullRequest?: boolean;
  /**
   * GitHub: DONE comes only from AKP's completed label on an open pull
   * request, not from the provider closing it.
   */
  doneByWorkStateLabel?: boolean;
  /** GitHub: read for REQUEST_REVIEWERS and MERGE_PULL_REQUEST. */
  pullRequest?: PullRequestSnapshot | null;
}

/** Mergeable states in which GitHub reports checks and required reviews met. */
export const GITHUB_MERGEABLE_STATES: readonly string[] = Object.freeze([
  "clean",
  "has_hooks",
]);

export type TicketWriteCheck =
  | { kind: "PROCEED" }
  | { kind: "SKIP"; code: "ALREADY_APPLIED" | "ALREADY_IN_TARGET_STATE" }
  /** The provider has not decided yet (GitHub mergeability): retry later. */
  | { kind: "WAIT"; code: "MERGEABILITY_PENDING" }
  | {
      kind: "CONFLICT";
      code:
        | "TICKET_NOT_VISIBLE"
        | "ALREADY_DONE"
        | "REASSIGNED"
        | "STATUS_MOVED"
        | "NOT_A_PULL_REQUEST"
        | "PULL_REQUEST_NOT_MERGEABLE"
        | "HEAD_MOVED";
    };

/**
 * Checks for the actions a principal requests on a GitHub pull request.
 * Requesting reviewers and merging follow GitHub's own state rather than
 * AKP's observation: the merge goes ahead only when GitHub reports the pull
 * request mergeable with checks and required reviews passing (and, when the
 * request pinned one, at the expected head commit); it is never forced.
 */
function evaluatePullRequestAction(input: {
  action: "REQUEST_REVIEWERS" | "MERGE_PULL_REQUEST" | "CLOSE_PULL_REQUEST";
  current: TicketSnapshot;
  parameters: Partial<{
    reviewers: readonly string[];
    expectedHeadSha: string | null;
  }>;
}): TicketWriteCheck {
  const { action, current } = input;
  if (!current.isPullRequest) {
    return { kind: "CONFLICT", code: "NOT_A_PULL_REQUEST" };
  }
  const merged = current.status === "merged" || current.pullRequest?.merged;
  const closed = merged || current.status === "closed";
  if (action === "CLOSE_PULL_REQUEST") {
    return closed
      ? { kind: "SKIP", code: "ALREADY_IN_TARGET_STATE" }
      : { kind: "PROCEED" };
  }
  if (action === "MERGE_PULL_REQUEST" && merged) {
    return { kind: "SKIP", code: "ALREADY_IN_TARGET_STATE" };
  }
  if (closed) return { kind: "CONFLICT", code: "ALREADY_DONE" };
  const pullRequest = current.pullRequest;
  if (action === "REQUEST_REVIEWERS") {
    const requested = new Set(
      (pullRequest?.requestedReviewers ?? []).map((login) =>
        login.toLowerCase(),
      ),
    );
    const wanted = input.parameters.reviewers ?? [];
    return wanted.length &&
      wanted.every((login) => requested.has(login.toLowerCase()))
      ? { kind: "SKIP", code: "ALREADY_APPLIED" }
      : { kind: "PROCEED" };
  }
  if (!pullRequest || pullRequest.draft) {
    return { kind: "CONFLICT", code: "PULL_REQUEST_NOT_MERGEABLE" };
  }
  const expected = input.parameters.expectedHeadSha ?? null;
  if (expected && pullRequest.headSha !== expected) {
    return { kind: "CONFLICT", code: "HEAD_MOVED" };
  }
  if (
    pullRequest.mergeable === null ||
    pullRequest.mergeableState === null ||
    pullRequest.mergeableState === "unknown"
  ) {
    return { kind: "WAIT", code: "MERGEABILITY_PENDING" };
  }
  if (
    pullRequest.mergeable !== true ||
    !GITHUB_MERGEABLE_STATES.includes(pullRequest.mergeableState)
  ) {
    return { kind: "CONFLICT", code: "PULL_REQUEST_NOT_MERGEABLE" };
  }
  return { kind: "PROCEED" };
}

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
 * - Requested pull-request actions follow `evaluatePullRequestAction`.
 * - Otherwise, if the ticket changed since AKP's observation, a different
 *   assignee or a status other than the observed one (or one AKP itself set
 *   through an earlier write) is a conflict.
 *
 * CREATE_ISSUE has no existing ticket; the executor checks the target and
 * the marker instead.
 */
export function evaluateTicketWriteConflict(input: {
  action: TicketWriteAction;
  observed: TicketObservation;
  current: TicketSnapshot;
  /** Status names AKP's own earlier successful writes left the ticket in. */
  akpResultingStatuses?: readonly string[];
  /** Parameters of a requested action (reviewers, expected head commit). */
  parameters?: Partial<{
    reviewers: readonly string[];
    expectedHeadSha: string | null;
  }>;
}): TicketWriteCheck {
  const { action, observed, current } = input;
  if (!current.visible) return { kind: "CONFLICT", code: "TICKET_NOT_VISIBLE" };
  if (
    action === "REQUEST_REVIEWERS" ||
    action === "MERGE_PULL_REQUEST" ||
    action === "CLOSE_PULL_REQUEST"
  ) {
    return evaluatePullRequestAction({
      action,
      current,
      parameters: input.parameters ?? {},
    });
  }
  if (action === "CREATE_ISSUE") {
    return current.markerPresent
      ? { kind: "SKIP", code: "ALREADY_APPLIED" }
      : { kind: "PROCEED" };
  }
  if (action === "COMMENT") {
    if (current.markerPresent) return { kind: "SKIP", code: "ALREADY_APPLIED" };
    // A handoff note on a ticket someone else closed no longer describes
    // live work; one AKP closed or labelled completed may still be annotated.
    const akpClosed =
      current.doneByWorkStateLabel === true ||
      (current.status !== undefined &&
        current.status !== null &&
        (input.akpResultingStatuses ?? []).includes(current.status));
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

/**
 * The pure rules the persistence planner applies, in one place for the
 * worker (planned intents) and the API (requested actions).
 */
export const TICKET_WRITE_PLANNING_RULES = Object.freeze({
  resolveDecision: resolveGovernedActionDecision,
  initialStatus: initialTicketWriteIntentStatus,
  targetCategory: ticketWriteTargetCategory,
  idempotencyKey: ticketWriteIdempotencyKey,
  handoffComment: buildTicketHandoffComment,
  requestedIssue: buildRequestedIssue,
  supportsAction: ticketActionSupported,
  allowedCreateTargets: allowedCreateIssueTargets,
});
