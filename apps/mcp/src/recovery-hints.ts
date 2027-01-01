// Agents recover from a scope error in one turn when the error says what to
// send next. Hints name tools and fields only; they never echo request data.
const RECOVERY_HINTS: Readonly<Record<string, string>> = {
  VAULT_SCOPE_REQUIRED:
    "pass vaultId; call akp_list_vaults to find the knowledge bases you can read.",
  CONTEXT_REVISION_CHANGED:
    "what is approved changed since this session began: call akp_bootstrap_session_context with its id and refresh: true, read what is new, and try again.",
  WORK_CLAIM_HELD:
    "somebody else has this work: akp_get_session_state says who and until when. Take other work, or tell your person.",
  HISTORY_TEAM_NEEDS_PROPOSE:
    "your person only reads this base: write it with visibility ME, and tell them that whoever administers can give them the role that proposes.",
  REVIEW_PROFILE_STALE:
    "the rules of the base changed since this was proposed: revise it, even with the same text, and submit it again.",
  FEDERATED_QUERY_REQUIRES_EXPLICIT_OPT_IN:
    "pass a single vaultId, or set federated to true to search several.",
  TICKET_WRITE_CONNECTOR_NOT_ENABLED:
    "tell your person that no tool is connected for writing, or use the tool's own MCP server if you have it; do not retry.",
  TICKET_WRITE_CONNECTOR_REQUIRED:
    "pass the connectorId of one of the connections in the answer.",
  TICKET_CREATE_TARGET_NOT_ALLOWED:
    "pass as target the id of one of the targets in the answer.",
  PRINCIPAL_VAULT_SCOPE_DENIED:
    "this agent token is bound to one knowledge base; omit vaultId or pass that one.",
  REVIEW_SELF_APPROVAL_DENIED:
    "a person or an agent of another owner must approve this proposal; you may still reject it.",
  REVIEW_PERSON_SELF_APPROVAL_DENIED:
    "this team requires another person to approve it: neither its author nor any agent of its author may; you may still reject it.",
};

export function recoveryHint(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || !("code" in body)) return undefined;
  const code = (body as { code: unknown }).code;
  return typeof code === "string" && Object.hasOwn(RECOVERY_HINTS, code)
    ? RECOVERY_HINTS[code]
    : undefined;
}
