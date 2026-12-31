/**
 * Governance actions change what counts as approved knowledge or how the
 * corpus is built: review decisions, review submission and revision, source
 * submission, re-indexing, evaluation runs, requests for ticket
 * actions, decisions on ticket write intents and team policy changes. An automated client that holds
 * a person's API token would act with that person's review and administration
 * authority, and an instruction planted in a retrieved document could steer
 * it there.
 *
 * Owner decision 2026-12-14: agents act through their own agent principals.
 * By default a person's API token therefore does not run a governance action,
 * whether it arrives over HTTP, the CLI or MCP; a person runs them in a Web
 * session, which only interactive sign-in (local password or OIDC) can open:
 * an API token is never exchanged for one.
 * Owner decision 2026-12-20: this default is a team policy
 * (`PERSON_TOKEN_GOVERNANCE` in `team-governance-policy.ts`). A space admin
 * may allow it, with an explicit warning; a token then runs governance
 * actions only when every space it reaches allows it.
 * Agent principals are limited by their own route allowlist in the API, and
 * deciding a review additionally needs the team's `REVIEW_DECISION` grant.
 *
 * This module is the single rule. The API enforces it for every request
 * (the executor), and the MCP server applies the same rule before it calls
 * the API so an agent gets the same error code without a round trip.
 */

/** Error code returned by the API and the MCP server. */
export const PERSON_TOKEN_GOVERNANCE_DENIED = "PERSON_TOKEN_GOVERNANCE_DENIED";

export type GovernanceAction =
  | "review:submit"
  | "review:revise"
  | "review:decide"
  | "source:submit"
  | "index:rebuild"
  | "eval:run"
  | "eval:benchmark"
  | "ticket-write:decide"
  | "ticket-write:request"
  | "team-policy:update"
  | "member:manage";

/** MCP tools that run a governance action, and the action each one runs. */
export const GOVERNANCE_TOOL_ACTIONS: Readonly<
  Record<string, GovernanceAction>
> = Object.freeze({
  akp_submit_review: "review:submit",
  akp_revise_review: "review:revise",
  akp_approve_review: "review:decide",
  akp_reject_review: "review:decide",
  akp_submit_source: "source:submit",
  akp_add_source: "source:submit",
  akp_reindex: "index:rebuild",
  akp_run_eval: "eval:run",
  akp_benchmark_retrieval: "eval:benchmark",
  akp_decide_ticket_write_intent: "ticket-write:decide",
  akp_request_ticket_action: "ticket-write:request",
});

const GOVERNANCE_ROUTES: ReadonlyArray<
  readonly [method: string, path: RegExp, action: GovernanceAction]
> = [
  ["POST", /^\/v1\/reviews\/[^/]+\/submit$/u, "review:submit"],
  ["POST", /^\/v1\/reviews\/[^/]+\/revise$/u, "review:revise"],
  ["POST", /^\/v1\/reviews\/[^/]+\/decision$/u, "review:decide"],
  ["POST", /^\/v1\/ingest$/u, "source:submit"],
  ["POST", /^\/v1\/ingest\/upload$/u, "source:submit"],
  ["POST", /^\/v1\/sources\/[^/]+\/read-again$/u, "source:submit"],
  [
    "POST",
    /^\/v1\/spaces\/[^/]+\/model-roles\/[^/]+\/read-again$/u,
    "source:submit",
  ],
  ["POST", /^\/v1\/reindex$/u, "index:rebuild"],
  ["POST", /^\/v1\/evals\/run$/u, "eval:run"],
  ["POST", /^\/v1\/evals\/benchmark$/u, "eval:benchmark"],
  [
    "POST",
    /^\/v1\/ticket-write-back\/intents\/[^/]+\/decision$/u,
    "ticket-write:decide",
  ],
  ["POST", /^\/v1\/sessions\/[^/]+\/ticket-actions$/u, "ticket-write:request"],
  ["PUT", /^\/v1\/team-policies$/u, "team-policy:update"],
  ["POST", /^\/v1\/invitations$/u, "member:manage"],
  ["DELETE", /^\/v1\/invitations\/[^/]+$/u, "member:manage"],
  [
    "PUT",
    /^\/v1\/(?:organizations|spaces)\/[^/]+\/members\/[^/]+$/u,
    "member:manage",
  ],
  [
    "DELETE",
    /^\/v1\/(?:organizations|spaces)\/[^/]+\/members\/[^/]+$/u,
    "member:manage",
  ],
  // Whoever makes the link could take the account.
  [
    "POST",
    /^\/v1\/organizations\/[^/]+\/members\/[^/]+\/password-link$/u,
    "member:manage",
  ],
  // It also decides who sees the base.
  ["PATCH", /^\/v1\/vaults\/[^/]+$/u, "member:manage"],
  ["DELETE", /^\/v1\/team-policies$/u, "team-policy:update"],
];

/** The governance action an HTTP route runs, or null. `path` excludes the query. */
export function governanceRouteAction(
  method: string,
  path: string,
): GovernanceAction | null {
  const upper = method.toUpperCase();
  for (const [routeMethod, pattern, action] of GOVERNANCE_ROUTES)
    if (routeMethod === upper && pattern.test(path)) return action;
  return null;
}

/** The credential that carries a request, as the API resolves it. */
export interface GovernanceCredential {
  principalKind: string | null | undefined;
  authenticationKind: string | null | undefined;
  /**
   * Whether the team policy lets this person's API token run governance
   * actions (every space it reaches allows `PERSON_TOKEN_GOVERNANCE`).
   * Absent or false: the default applies and the token may not.
   */
  personTokenGovernanceAllowed?: boolean | null | undefined;
}

/**
 * Whether a credential may run governance actions: a person in a Web session,
 * an agent principal (which the API still limits to its own allowlist and the
 * team policy), or a person's API token when the team policy allows it. Any
 * other principal, or an unknown credential, may not.
 */
export function mayRunGovernanceActions(
  credential: GovernanceCredential,
): boolean {
  if (credential.principalKind === "AGENT_PROCESS") return true;
  if (credential.principalKind !== "HUMAN") return false;
  if (credential.authenticationKind === "WEB_SESSION") return true;
  return (
    credential.authenticationKind === "API_TOKEN" &&
    credential.personTokenGovernanceAllowed === true
  );
}

/** Explanation sent with PERSON_TOKEN_GOVERNANCE_DENIED. */
export function personTokenGovernanceDetail(subject: string): string {
  return (
    `${subject} changes governed knowledge and does not run with a person's API token ` +
    "unless every space the token reaches allows it (team policy PERSON_TOKEN_GOVERNANCE, " +
    "off by default). A person runs it after signing in to the Web console (an API token " +
    "cannot open a Web session); an agent uses its own principal " +
    "(POST /v1/sessions/{id}/agent-processes)."
  );
}
