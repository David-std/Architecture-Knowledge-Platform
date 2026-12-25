/**
 * Team governance policy.
 *
 * Owner decision 2026-12-20: security is each team's call. AKP ships secure
 * defaults, and every governance restriction that used to be a fixed rule is
 * a policy an admin can relax or tighten (console or API), with audit. This
 * module is the single catalog of governed actions, their defaults and the
 * resolution rule; the API, the worker, the MCP server and the Web console
 * all read it from here.
 *
 * What stays fixed, whatever a team decides, is listed in
 * `FIXED_GOVERNANCE_RULES`: AKP never derives an action from untrusted ticket
 * or document text, every action is audited, read and write credentials stay
 * separate, and authorization scope checks always apply.
 */

export const GOVERNANCE_DECISIONS = [
  "ALLOW",
  "REQUIRE_APPROVAL",
  "DENY",
] as const;
export type GovernanceDecision = (typeof GOVERNANCE_DECISIONS)[number];

export const GOVERNED_ACTIONS = [
  "COMMENT",
  "TRANSITION",
  "CLOSE",
  "CREATE_ISSUE",
  "REQUEST_REVIEWERS",
  "MERGE_PULL_REQUEST",
  "CLOSE_PULL_REQUEST",
  "REVIEW_DECISION",
  "REVIEW_SELF_APPROVAL",
  "REVIEW_PERSON_SELF_APPROVAL",
  "PERSON_TOKEN_GOVERNANCE",
  "AGENT_SOURCE_SUBMISSION",
] as const;
export type GovernedAction = (typeof GOVERNED_ACTIONS)[number];

export type GovernedActionGroup =
  "TICKET_WRITE_BACK" | "REVIEW" | "CREDENTIALS" | "SOURCES";

export interface GovernedActionDescriptor {
  action: GovernedAction;
  group: GovernedActionGroup;
  /** VAULT: per vault, optionally per agent principal. SPACE: per space only. */
  scope: "VAULT" | "SPACE";
  /** Whether a rule may name one agent principal. */
  perAgent: boolean;
  decisions: readonly GovernanceDecision[];
  defaultDecision: GovernanceDecision;
  /** Ticket providers the action exists for (ticket write-back only). */
  providers?: readonly ("jira" | "linear" | "github")[];
  /** What relaxing the default exposes; shown before an admin relaxes it. */
  relaxationRisk?: string;
}

const TICKET_DECISIONS = GOVERNANCE_DECISIONS;
const GRANT_DECISIONS = ["ALLOW", "DENY"] as const;

/**
 * Every governed action with its secure default. Ticket actions start held
 * for approval (merging a pull request starts denied); agents do not decide
 * reviews and a person's API token does not run governance actions until a
 * team allows it. A person approving their own proposal starts allowed, since
 * someone working alone has nobody else to approve it.
 */
export const GOVERNED_ACTION_CATALOG: Readonly<
  Record<GovernedAction, GovernedActionDescriptor>
> = Object.freeze({
  COMMENT: {
    action: "COMMENT",
    group: "TICKET_WRITE_BACK",
    scope: "VAULT",
    perAgent: true,
    decisions: TICKET_DECISIONS,
    defaultDecision: "REQUIRE_APPROVAL",
    providers: ["jira", "linear", "github"],
    relaxationRisk:
      "Handoff comments are posted without a person reading them first.",
  },
  TRANSITION: {
    action: "TRANSITION",
    group: "TICKET_WRITE_BACK",
    scope: "VAULT",
    perAgent: true,
    decisions: TICKET_DECISIONS,
    defaultDecision: "REQUIRE_APPROVAL",
    providers: ["jira", "linear", "github"],
    relaxationRisk:
      "A claim moves the ticket to in progress (GitHub: a label) without review.",
  },
  CLOSE: {
    action: "CLOSE",
    group: "TICKET_WRITE_BACK",
    scope: "VAULT",
    perAgent: true,
    decisions: TICKET_DECISIONS,
    defaultDecision: "REQUIRE_APPROVAL",
    providers: ["jira", "linear", "github"],
    relaxationRisk:
      "A completion the agent reports closes the ticket without a person confirming the work is done.",
  },
  CREATE_ISSUE: {
    action: "CREATE_ISSUE",
    group: "TICKET_WRITE_BACK",
    scope: "VAULT",
    perAgent: true,
    decisions: TICKET_DECISIONS,
    defaultDecision: "REQUIRE_APPROVAL",
    providers: ["jira", "linear", "github"],
    relaxationRisk:
      "Agents open issues in the configured targets; a misled agent can flood a tracker.",
  },
  REQUEST_REVIEWERS: {
    action: "REQUEST_REVIEWERS",
    group: "TICKET_WRITE_BACK",
    scope: "VAULT",
    perAgent: true,
    decisions: TICKET_DECISIONS,
    defaultDecision: "REQUIRE_APPROVAL",
    providers: ["github"],
    relaxationRisk: "Agents notify people by requesting their review.",
  },
  MERGE_PULL_REQUEST: {
    action: "MERGE_PULL_REQUEST",
    group: "TICKET_WRITE_BACK",
    scope: "VAULT",
    perAgent: true,
    decisions: TICKET_DECISIONS,
    defaultDecision: "DENY",
    providers: ["github"],
    relaxationRisk:
      "Code reaches the target branch on an agent's request. AKP merges only when GitHub reports the pull request mergeable with checks and required reviews passing, and never forces; branch protection remains the team's last line.",
  },
  CLOSE_PULL_REQUEST: {
    action: "CLOSE_PULL_REQUEST",
    group: "TICKET_WRITE_BACK",
    scope: "VAULT",
    perAgent: true,
    decisions: TICKET_DECISIONS,
    defaultDecision: "REQUIRE_APPROVAL",
    providers: ["github"],
    relaxationRisk: "Agents close pull requests without merging them.",
  },
  REVIEW_DECISION: {
    action: "REVIEW_DECISION",
    group: "REVIEW",
    scope: "VAULT",
    perAgent: true,
    decisions: GRANT_DECISIONS,
    defaultDecision: "DENY",
    relaxationRisk:
      "An agent approves or rejects knowledge reviews; approved changes become canonical knowledge. The review's own approval quorum still applies, and approving a proposal of the same owner needs REVIEW_SELF_APPROVAL as well.",
  },
  REVIEW_SELF_APPROVAL: {
    action: "REVIEW_SELF_APPROVAL",
    group: "REVIEW",
    scope: "VAULT",
    perAgent: true,
    decisions: GRANT_DECISIONS,
    defaultDecision: "DENY",
    relaxationRisk:
      "WARNING: an agent that may decide reviews also approves proposals written by itself, its owner or another agent of the same owner. With a quorum of one, what an agent writes becomes canonical knowledge without anyone else reading it.",
  },
  REVIEW_PERSON_SELF_APPROVAL: {
    action: "REVIEW_PERSON_SELF_APPROVAL",
    group: "REVIEW",
    scope: "VAULT",
    perAgent: false,
    decisions: GRANT_DECISIONS,
    defaultDecision: "ALLOW",
    relaxationRisk:
      "A person approves proposals written by themselves or by their own agents. With a quorum of one, nobody else reads them before they become canonical knowledge.",
  },
  AGENT_SOURCE_SUBMISSION: {
    action: "AGENT_SOURCE_SUBMISSION",
    group: "SOURCES",
    scope: "VAULT",
    perAgent: true,
    decisions: GRANT_DECISIONS,
    defaultDecision: "ALLOW",
    relaxationRisk:
      "Agents add files as sources. Each one is processed and screened like a person's and becomes a proposal somebody reviews; a misled agent can fill the queue.",
  },
  PERSON_TOKEN_GOVERNANCE: {
    action: "PERSON_TOKEN_GOVERNANCE",
    group: "CREDENTIALS",
    scope: "SPACE",
    perAgent: false,
    decisions: GRANT_DECISIONS,
    defaultDecision: "DENY",
    relaxationRisk:
      "WARNING: any automated client holding a person's API token (CLI, scripts, an MCP server) runs governance actions with that person's full review and administration authority, and an instruction planted in a retrieved document can steer it there. Prefer agent principals.",
  },
});

/** Rules no team policy can change. */
export const FIXED_GOVERNANCE_RULES: ReadonlyArray<{
  code: string;
  description: string;
}> = Object.freeze([
  {
    code: "NO_ACTION_FROM_UNTRUSTED_TEXT",
    description:
      "AKP never derives an action from ticket, pull request or document text. Writes come only from AKP's own coordination records or from an authenticated principal's typed request.",
  },
  {
    code: "EVERY_ACTION_AUDITED",
    description:
      "Every policy change, request, decision and provider write is recorded in the audit log.",
  },
  {
    code: "SEPARATE_READ_WRITE_CREDENTIALS",
    description:
      "Write-back uses its own credential reference, distinct from the read credential; secret bytes are never stored.",
  },
  {
    code: "AUTHORIZATION_SCOPE",
    description:
      "Space, vault, path and principal scope checks always apply: a policy grants an action, never access an actor does not already have. AKP never pushes code, commits or branches.",
  },
]);

export class GovernancePolicyError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "GovernancePolicyError";
  }
}

export interface GovernancePolicyRule {
  action: GovernedAction;
  decision: GovernanceDecision;
  /** Null: the rule applies to every principal in its scope. */
  agentPrincipalId: string | null;
  /** Null only for SPACE-scoped actions. */
  vaultId: string | null;
}

export function isGovernedAction(value: string): value is GovernedAction {
  return (GOVERNED_ACTIONS as readonly string[]).includes(value);
}

/** Validates a rule an admin wants to store. */
export function assertGovernancePolicyRule(rule: GovernancePolicyRule): void {
  if (!isGovernedAction(rule.action)) {
    throw new GovernancePolicyError("GOVERNED_ACTION_INVALID");
  }
  const descriptor = GOVERNED_ACTION_CATALOG[rule.action];
  if (!descriptor.decisions.includes(rule.decision)) {
    throw new GovernancePolicyError("GOVERNANCE_DECISION_NOT_SUPPORTED");
  }
  if (descriptor.scope === "SPACE") {
    if (rule.vaultId !== null || rule.agentPrincipalId !== null) {
      throw new GovernancePolicyError("GOVERNANCE_SPACE_SCOPE_REQUIRED");
    }
    return;
  }
  if (rule.vaultId === null) {
    throw new GovernancePolicyError("GOVERNANCE_VAULT_REQUIRED");
  }
  if (rule.agentPrincipalId !== null && !descriptor.perAgent) {
    throw new GovernancePolicyError("GOVERNANCE_AGENT_RULE_NOT_SUPPORTED");
  }
}

/**
 * The decision for one action by one principal. For a vault action, a rule
 * for the agent principal wins over the vault rule; with neither the default
 * applies. For a space action, the space rule or the default applies. A
 * stored decision the action does not support (a row written around the API)
 * falls back to the default.
 */
export function resolveGovernedActionDecision(
  rules: readonly Pick<
    GovernancePolicyRule,
    "action" | "decision" | "agentPrincipalId"
  >[],
  action: GovernedAction,
  agentPrincipalId: string | null,
): GovernanceDecision {
  const descriptor = GOVERNED_ACTION_CATALOG[action];
  const forAction = rules.filter(
    (rule) =>
      rule.action === action && descriptor.decisions.includes(rule.decision),
  );
  const principalRule =
    agentPrincipalId && descriptor.perAgent
      ? forAction.find((rule) => rule.agentPrincipalId === agentPrincipalId)
      : undefined;
  const scopeRule = forAction.find((rule) => rule.agentPrincipalId === null);
  return (
    principalRule?.decision ?? scopeRule?.decision ?? descriptor.defaultDecision
  );
}

/** Error code of an approval REVIEW_SELF_APPROVAL does not allow. */
export const REVIEW_SELF_APPROVAL_DENIED = "REVIEW_SELF_APPROVAL_DENIED";

/** Error code of an approval REVIEW_PERSON_SELF_APPROVAL does not allow. */
export const REVIEW_PERSON_SELF_APPROVAL_DENIED =
  "REVIEW_PERSON_SELF_APPROVAL_DENIED";

/**
 * Whether an approval stays on the author's side: the proposal was written by
 * the approver, by the approver's owner or by another agent of that owner. A
 * review's author is the owning person whichever of their agents wrote it, so
 * one comparison covers a person and all their agents.
 */
export function isSelfApproval(input: {
  approverOwnerId: string;
  approverPrincipalId: string;
  authorId: string | null;
  authorPrincipalId: string | null;
}): boolean {
  return (
    input.authorId === input.approverOwnerId ||
    input.authorPrincipalId === input.approverPrincipalId
  );
}

/**
 * The error code that refuses a self-approval, or null when the team allows
 * it. A person needs REVIEW_PERSON_SELF_APPROVAL. An agent needs its own
 * REVIEW_SELF_APPROVAL and the person rule as well: the stricter of the two
 * wins, so a person who may not approve their own side's work cannot do it
 * through their agent.
 */
export function selfApprovalRefusal(
  rules: Parameters<typeof resolveGovernedActionDecision>[0],
  approver: { isAgent: boolean; principalId: string },
): string | null {
  if (
    approver.isAgent &&
    resolveGovernedActionDecision(
      rules,
      "REVIEW_SELF_APPROVAL",
      approver.principalId,
    ) !== "ALLOW"
  ) {
    return REVIEW_SELF_APPROVAL_DENIED;
  }
  return resolveGovernedActionDecision(
    rules,
    "REVIEW_PERSON_SELF_APPROVAL",
    null,
  ) === "ALLOW"
    ? null
    : REVIEW_PERSON_SELF_APPROVAL_DENIED;
}

/**
 * Whether a person's API token may run governance actions: only when every
 * space the token reaches allows it. A token scoped to several spaces is
 * refused unless all of them opted in, so a team's setting never widens
 * what a token can do in another team's space.
 */
export function personTokenGovernanceAllowed(
  decisionsBySpace: ReadonlyMap<string, GovernanceDecision>,
  spaceIds: readonly string[],
): boolean {
  if (!spaceIds.length) return false;
  return spaceIds.every((spaceId) => {
    const decision =
      decisionsBySpace.get(spaceId) ??
      GOVERNED_ACTION_CATALOG.PERSON_TOKEN_GOVERNANCE.defaultDecision;
    return decision === "ALLOW";
  });
}
