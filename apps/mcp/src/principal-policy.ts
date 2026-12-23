import {
  CREDENTIAL_WRITE_BLOCKED,
  GOVERNANCE_TOOL_ACTIONS,
  PERSON_TOKEN_GOVERNANCE_DENIED,
  findCredentials,
  mayRunGovernanceActions,
  personTokenGovernanceDetail,
  type GovernanceCredential,
} from "@akp/contracts";

/**
 * Governance tools change what counts as approved knowledge or how the corpus
 * is built. The rule for who may run them is the shared person-token
 * governance rule (`@akp/contracts`), which the API enforces on every
 * request; this server applies the same rule before calling the API.
 */
export const GOVERNANCE_TOOLS: ReadonlySet<string> = new Set(
  Object.keys(GOVERNANCE_TOOL_ACTIONS),
);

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
  "akp_open_decision",
  "akp_add_decision_option",
  "akp_object_to_decision",
  "akp_run_operation",
  "akp_next_model_task",
  "akp_answer_model_task",
]);

/** Tools that only read; every registered tool is in exactly one of the sets. */
export const READ_TOOLS: ReadonlySet<string> = new Set([
  "akp_context",
  "akp_status",
  "akp_get_current_identity",
  "akp_list_vaults",
  "akp_list_documents",
  "akp_list_decisions",
  "akp_get_decision",
  "akp_find_operation",
  "akp_read_operation",
  "akp_find_graph_nodes",
  "akp_get_graph_node",
  "akp_list_themes",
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

/**
 * What an agent needs for each tool it can use. The rest are for a person's
 * credential: an agent is not shown them, since the API would refuse them.
 */
export const AGENT_TOOL_ACTIONS: Readonly<Record<string, string>> = {
  akp_context: "knowledge:read",
  akp_get_current_identity: "workspace:read",
  akp_list_vaults: "workspace:read",
  akp_list_sessions: "workspace:read",
  akp_get_session_state: "workspace:read",
  akp_list_external_references: "workspace:read",
  akp_bootstrap_session_context: "workspace:read",
  akp_claim_workspace_work: "workspace:claim",
  akp_heartbeat_workspace_claim: "workspace:claim",
  akp_release_workspace_claim: "workspace:claim",
  akp_handoff_workspace_claim: "workspace:handoff",
  akp_append_workspace_event: "workspace:event:append",
  akp_request_workspace_promotion: "knowledge:propose",
  akp_answer: "knowledge:read",
  akp_search: "knowledge:read",
  akp_build_context: "knowledge:read",
  akp_get_document: "knowledge:read",
  akp_read_passage: "knowledge:read",
  akp_get_source_evidence: "knowledge:read",
  akp_view_source_page: "knowledge:read",
  akp_get_context_pack: "knowledge:read",
  akp_analyze_impact: "knowledge:read",
  akp_find_code_symbol: "knowledge:read",
  akp_find_code_callers: "knowledge:read",
  akp_find_code_callees: "knowledge:read",
  akp_find_code_path: "knowledge:read",
  akp_analyze_code_impact: "knowledge:read",
  akp_analyze_code_change_impact: "knowledge:read",
  akp_find_code_tests: "knowledge:read",
  akp_explain_code_path: "knowledge:read",
  akp_ingest_status: "source:add",
  akp_propose_knowledge_change: "knowledge:propose",
  akp_validate_draft: "knowledge:review",
  akp_approve_review: "knowledge:review",
  akp_reject_review: "knowledge:review",
  akp_request_ticket_action: "tickets:write",
  akp_find_graph_nodes: "knowledge:read",
  akp_list_themes: "knowledge:read",
  akp_get_graph_node: "knowledge:read",
  akp_list_documents: "knowledge:read",
  akp_add_source: "source:add",
  akp_list_decisions: "workspace:read",
  akp_get_decision: "workspace:read",
  akp_open_decision: "workspace:event:append",
  akp_add_decision_option: "workspace:event:append",
  akp_object_to_decision: "workspace:event:append",
  akp_next_model_task: "model:serve",
  akp_answer_model_task: "model:serve",
  akp_find_operation: "workspace:read",
  akp_read_operation: "workspace:read",
  akp_run_operation: "workspace:read",
};

/** Whether to show a tool; null means the credential is not an agent's. */
export const offersTool = (
  tool: string,
  agentActions: readonly string[] | null,
): boolean =>
  agentActions === null ||
  (Object.hasOwn(AGENT_TOOL_ACTIONS, tool) &&
    agentActions.includes(AGENT_TOOL_ACTIONS[tool]!));

/** Tools whose effect is not undone by calling another one. */
const DESTRUCTIVE_TOOLS: ReadonlySet<string> = new Set([
  "akp_approve_review",
  "akp_reject_review",
  "akp_reindex",
  "akp_decide_ticket_write_intent",
  "akp_request_ticket_action",
  "akp_run_operation",
]);

/**
 * What a client may tell its person, or decide without asking, before calling
 * a tool. Hints only: the API decides what is allowed.
 */
export function toolAnnotations(tool: string) {
  const readOnlyHint = READ_TOOLS.has(tool);
  return {
    readOnlyHint,
    ...(readOnlyHint
      ? {}
      : {
          destructiveHint: DESTRUCTIVE_TOOLS.has(tool),
          // Every write takes an idempotencyKey; repeating it does nothing.
          idempotentHint: true,
        }),
    openWorldHint: tool === "akp_request_ticket_action",
  };
}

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

/**
 * The former operator override is gone: whether a person's API token may run
 * governance actions is a team policy the API enforces, not a setting of this
 * server. A leftover `allow` fails loudly instead of silently doing nothing;
 * `deny` is accepted.
 */
export function assertNoPersonTokenGovernanceOverride(
  env: NodeJS.ProcessEnv = process.env,
): void {
  const raw = env.AKP_MCP_PERSON_TOKEN_GOVERNANCE?.trim().toLowerCase();
  if (raw && raw !== "deny")
    throw new Error(
      "AKP_MCP_PERSON_TOKEN_GOVERNANCE is no longer supported: the team policy PERSON_TOKEN_GOVERNANCE decides it (off by default). " +
        "Give the agent its own principal (POST /v1/sessions/{id}/agent-processes), or have an admin change the policy, and remove the setting.",
    );
}

export class GovernanceToolDeniedError extends Error {
  readonly code = PERSON_TOKEN_GOVERNANCE_DENIED;
  constructor(tool: string) {
    super(
      `${PERSON_TOKEN_GOVERNANCE_DENIED}: ${personTokenGovernanceDetail(tool)}`,
    );
    this.name = "GovernanceToolDeniedError";
  }
}

/**
 * Throws when `tool` is a governance tool and this server's credential may
 * not run governance actions under the shared rule (a person's API token the
 * team policy does not allow, or a credential that cannot be determined).
 */
export function assertGovernanceToolAllowed(
  tool: string,
  credential: GovernanceCredential | null | undefined,
): void {
  if (!GOVERNANCE_TOOLS.has(tool)) return;
  if (credential && mayRunGovernanceActions(credential)) return;
  throw new GovernanceToolDeniedError(tool);
}
