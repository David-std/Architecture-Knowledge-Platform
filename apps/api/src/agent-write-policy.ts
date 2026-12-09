/**
 * What an agent principal may write.
 *
 * The server screens every write request from an agent principal with the
 * shared credential screen (`@akp/contracts`) and rejects credential-shaped
 * values before any handler runs, in the same hook that allowlists the
 * agent's routes. People are not screened here: they see what they write.
 * An agent driven through MCP is screened by the MCP server as well, whatever
 * its token.
 */
export {
  CREDENTIAL_WRITE_BLOCKED as AGENT_WRITE_CREDENTIAL_BLOCKED,
  findCredentials,
} from "@akp/contracts";

/** Principal actions that only read; every other action writes. */
const READ_ACTIONS = new Set(["workspace:read", "knowledge:read"]);

export function isWriteAction(action: string): boolean {
  return !READ_ACTIONS.has(action);
}
