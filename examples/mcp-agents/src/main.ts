/**
 *   node src/main.ts [functions|langgraph] "task"
 *
 * Reads AKP_API_URL and AKP_API_TOKEN (an agent principal's token) and talks
 * to AKP only through its MCP server. See README.md.
 */
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SYSTEM_PROMPT, type Agent } from "./agent.ts";
import { runFunctionCallingAgent } from "./function-calling-agent.ts";
import {
  workspaceOfToken,
  workspaceTools,
  type McpToolClient,
} from "./workspace-tools.ts";

const [kind = "", task = ""] = process.argv.slice(2);
const { AKP_API_URL, AKP_API_TOKEN } = process.env;
if (!["functions", "langgraph"].includes(kind) || !task)
  throw new Error('Usage: node src/main.ts [functions|langgraph] "task"');
if (!AKP_API_URL || !AKP_API_TOKEN)
  throw new Error("Set AKP_API_URL and AKP_API_TOKEN.");

const run: Agent =
  kind === "langgraph"
    ? (await import("./langgraph-agent.ts")).runLangGraphAgent
    : runFunctionCallingAgent;

const client = new Client({ name: "akp-example-agent", version: "0.0.0" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [
      process.env.AKP_MCP_SERVER ??
        fileURLToPath(
          new URL(
            "../../../apps/mcp/dist/apps/mcp/src/server.js",
            import.meta.url,
          ),
        ),
    ],
    env: { AKP_API_URL, AKP_API_TOKEN },
  }),
);
try {
  const mcp = client as unknown as McpToolClient;
  const workspace = await workspaceOfToken(mcp);
  const result = await run({
    system: SYSTEM_PROMPT,
    task,
    tools: await workspaceTools(mcp, workspace),
    onToolCall: ({ ok, name, args }) =>
      console.error(ok ? "ok " : "ERR", name, args),
    model: {
      name: process.env.AGENT_MODEL ?? "qwen3.5:9b-q4_K_M",
      baseUrl: process.env.OLLAMA_URL ?? "http://127.0.0.1:11434",
    },
  });
  console.log(result.final || "(no final answer within the turn limit)");
} finally {
  await client.close();
}
