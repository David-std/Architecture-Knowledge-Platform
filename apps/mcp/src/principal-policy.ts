/**
 * Governance tools change what counts as approved knowledge or how the corpus
 * is built. An agent that reaches them through MCP with a person's token
 * would act with that person's review and administration authority, and an
 * instruction planted in a retrieved document could steer it there. Agents
 * should run with their own AGENT_PROCESS principal, whose allowed routes the
 * API enforces; a person's token is refused these tools unless the operator
 * explicitly allows it.
 */
export const GOVERNANCE_TOOLS: ReadonlySet<string> = new Set([
  "akp_approve_review",
  "akp_reject_review",
  "akp_submit_review",
  "akp_revise_review",
  "akp_submit_source",
  "akp_reindex",
  "akp_run_eval",
  "akp_benchmark_retrieval",
]);

export type PersonTokenGovernance = "deny" | "allow";

export function loadPersonTokenGovernance(
  env: NodeJS.ProcessEnv = process.env,
): PersonTokenGovernance {
  const raw = env.AKP_MCP_PERSON_TOKEN_GOVERNANCE?.trim().toLowerCase();
  if (raw === undefined || raw === "" || raw === "deny") return "deny";
  if (raw === "allow") return "allow";
  throw new Error(
    `AKP_MCP_PERSON_TOKEN_GOVERNANCE must be deny or allow; received ${JSON.stringify(env.AKP_MCP_PERSON_TOKEN_GOVERNANCE)}.`,
  );
}

export class GovernanceToolDeniedError extends Error {
  readonly code = "MCP_PERSON_TOKEN_GOVERNANCE_DENIED";
  constructor(tool: string) {
    super(
      `MCP_PERSON_TOKEN_GOVERNANCE_DENIED: ${tool} changes governed knowledge and this MCP server runs with a person's token. ` +
        "Issue the agent its own principal (POST /v1/sessions/{id}/agent-processes), " +
        "or set AKP_MCP_PERSON_TOKEN_GOVERNANCE=allow when a person drives this server directly.",
    );
    this.name = "GovernanceToolDeniedError";
  }
}

/**
 * Throws when `tool` is a governance tool and the token's principal is a
 * person (or cannot be determined), unless the operator allowed it.
 */
export function assertGovernanceToolAllowed(
  tool: string,
  principalKind: string | null | undefined,
  policy: PersonTokenGovernance,
): void {
  if (!GOVERNANCE_TOOLS.has(tool)) return;
  if (policy === "allow") return;
  // Agent principals are limited by the API's own route allowlist.
  if (principalKind === "AGENT_PROCESS") return;
  throw new GovernanceToolDeniedError(tool);
}
