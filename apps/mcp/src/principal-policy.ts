import { CREDENTIAL_WRITE_BLOCKED, findCredentials } from "@akp/contracts";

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
  "akp_decide_ticket_write_intent",
]);

/**
 * Tools that change state. Their arguments are screened for credentials
 * before the call, whatever the token: an agent may copy a secret it read in
 * reviewed knowledge into an event, a handoff or a proposal, and an agent
 * running on a person's token is not screened by the API.
 */
export const WRITE_TOOLS: ReadonlySet<string> = new Set([
  ...GOVERNANCE_TOOLS,
  "akp_start_session",
  "akp_upsert_external_reference",
  "akp_link_provider_reference",
  "akp_update_work_context",
  "akp_claim_workspace_work",
  "akp_heartbeat_workspace_claim",
  "akp_release_workspace_claim",
  "akp_handoff_workspace_claim",
  "akp_append_workspace_event",
  "akp_request_workspace_promotion",
  "akp_propose_knowledge_change",
]);

/** Tools that only read; every registered tool is in exactly one of the sets. */
export const READ_TOOLS: ReadonlySet<string> = new Set([
  "akp_context",
  "akp_status",
  "akp_get_current_identity",
  "akp_list_vaults",
  "akp_list_sessions",
  "akp_get_session_state",
  "akp_list_external_references",
  "akp_list_provider_objects",
  "akp_bootstrap_session_context",
  "akp_answer",
  "akp_search",
  "akp_build_context",
  "akp_get_document",
  "akp_read_passage",
  "akp_get_source_evidence",
  "akp_view_source_page",
  "akp_get_context_pack",
  "akp_get_generated_context_packet",
  "akp_get_context_continuation",
  "akp_analyze_impact",
  "akp_find_code_symbol",
  "akp_find_code_callers",
  "akp_find_code_callees",
  "akp_find_code_path",
  "akp_analyze_code_impact",
  "akp_analyze_code_change_impact",
  "akp_find_code_tests",
  "akp_explain_code_path",
  "akp_ingest_status",
  "akp_validate_draft",
  "akp_export_audit_bundle",
  "akp_list_ticket_write_intents",
]);

export class CredentialInToolArgumentsError extends Error {
  readonly code = CREDENTIAL_WRITE_BLOCKED;
  constructor(tool: string, paths: string[]) {
    super(
      `${CREDENTIAL_WRITE_BLOCKED}: ${tool} would write a credential (${paths.join(", ")}). ` +
        "Refer to where the credential is kept instead of its value.",
    );
    this.name = "CredentialInToolArgumentsError";
  }
}

/** Throws when a write tool's arguments hold a credential-shaped value. */
export function assertNoCredentialInWrite(tool: string, args: unknown): void {
  if (!WRITE_TOOLS.has(tool)) return;
  const findings = findCredentials(args);
  if (findings.length)
    throw new CredentialInToolArgumentsError(
      tool,
      findings.map((finding) => `${finding.path} ${finding.kind}`),
    );
}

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
