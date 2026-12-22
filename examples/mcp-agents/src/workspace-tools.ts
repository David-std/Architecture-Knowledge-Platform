/**
 * AKP's MCP tools, bound to one workspace session.
 *
 * An agent principal belongs to exactly one space, knowledge base and session,
 * so the model never has to choose those ids. The binding removes them from
 * the tool schemas and fills them in on every call, which also keeps a text
 * planted in a document from steering a call to another scope. Authorization
 * itself stays in the API: this is convenience, not a security boundary.
 */
import { createHash } from "node:crypto";

/** A tool an agent can call, whatever framework runs the agent. */
export interface AgentTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  call(args: Record<string, unknown>): Promise<ToolOutcome>;
}

export interface ToolOutcome {
  ok: boolean;
  text: string;
}

export interface Workspace {
  spaceId: string;
  vaultId: string;
  sessionId: string;
}

/** The part of an MCP client the agents need. */
export interface McpToolClient {
  listTools(): Promise<{
    tools: {
      name: string;
      description?: string | undefined;
      inputSchema: Record<string, unknown>;
    }[];
  }>;
  callTool(
    request: { name: string; arguments: Record<string, unknown> },
    resultSchema?: undefined,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

/** What a working agent needs; governance tools are left out on purpose. */
export const DEFAULT_TOOLS: readonly string[] = [
  "akp_search",
  "akp_answer",
  "akp_append_workspace_event",
  "akp_propose_knowledge_change",
];

const TOOL_TIMEOUT_MS = 300_000;
const MAX_DESCRIPTION = 500;

export async function callMcpTool(
  client: McpToolClient,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolOutcome> {
  try {
    const result = (await client.callTool(
      { name, arguments: args },
      undefined,
      { timeout: TOOL_TIMEOUT_MS },
    )) as {
      isError?: boolean;
      content?: { type: string; text?: string }[];
    };
    return {
      ok: !result.isError,
      text: (result.content ?? []).map((part) => part.text ?? "").join("\n"),
    };
  } catch (error) {
    return {
      ok: false,
      text: JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      }),
    };
  }
}

/** Reads the session an agent principal's token is bound to. */
export async function workspaceOfToken(
  client: McpToolClient,
): Promise<Workspace> {
  const { ok, text } = await callMcpTool(
    client,
    "akp_get_current_identity",
    {},
  );
  if (!ok) throw new Error(`Cannot read the token's identity: ${text}`);
  const actor = (
    JSON.parse(text) as {
      actor?: {
        principalKind?: string;
        principalSessionId?: string | null;
        principalVaultId?: string | null;
        spaceIds?: string[];
      };
    }
  ).actor;
  const [spaceId, ...otherSpaces] = actor?.spaceIds ?? [];
  if (
    actor?.principalKind !== "AGENT_PROCESS" ||
    !actor.principalSessionId ||
    !actor.principalVaultId ||
    !spaceId ||
    otherSpaces.length > 0
  )
    throw new Error(
      "AKP_API_TOKEN must belong to an agent principal bound to one session (POST /v1/sessions/{id}/agent-processes), not to a person.",
    );
  return {
    spaceId,
    vaultId: actor.principalVaultId,
    sessionId: actor.principalSessionId,
  };
}

/** Lists the MCP tools in `names`, bound to `workspace`. */
export async function workspaceTools(
  client: McpToolClient,
  workspace: Workspace,
  names: readonly string[] = DEFAULT_TOOLS,
): Promise<AgentTool[]> {
  const { tools } = await client.listTools();
  return tools
    .filter((tool) => names.includes(tool.name))
    .map((tool) => {
      const properties = {
        ...((tool.inputSchema.properties ?? {}) as Record<string, unknown>),
      };
      const bound: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(workspace))
        if (key in properties) {
          bound[key] = value;
          delete properties[key];
        }
      // One knowledge base per agent, so there is nothing to federate.
      delete properties.vaultIds;
      delete properties.federated;
      const needsKey = "idempotencyKey" in properties;
      delete properties.idempotencyKey;
      const required = (
        (tool.inputSchema.required as string[] | undefined) ?? []
      ).filter((key) => key in properties);
      return {
        name: tool.name,
        description: (tool.description ?? "").slice(0, MAX_DESCRIPTION),
        parameters: { type: "object", properties, required },
        call: (args: Record<string, unknown>) => {
          const visible = Object.fromEntries(
            Object.entries(args).filter(([key]) => key in properties),
          );
          return callMcpTool(client, tool.name, {
            ...visible,
            ...bound,
            ...(needsKey
              ? {
                  idempotencyKey: idempotencyKey(workspace, tool.name, visible),
                }
              : {}),
          });
        },
      };
    });
}

/**
 * The same write sent twice is one write, and a corrected write is a new one.
 * Models reuse a key after changing the content, which the API rejects.
 */
function idempotencyKey(
  workspace: Workspace,
  tool: string,
  args: Record<string, unknown>,
): string {
  return createHash("sha256")
    .update(JSON.stringify([workspace.sessionId, tool, args]))
    .digest("hex");
}
