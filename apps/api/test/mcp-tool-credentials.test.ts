import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { governanceRouteAction, mayRunGovernanceActions } from "@akp/contracts";
import { AGENT_PROCESS_ALLOWED_ACTIONS } from "@akp/postgres";
import { agentProcessRouteAction } from "../src/auth.js";

interface McpTool {
  name: string;
  mutates?: boolean;
  http: { method: string; path: string };
}

const contract = JSON.parse(
  readFileSync(
    new URL("../../../contracts/mcp-tools.json", import.meta.url),
    "utf8",
  ),
) as { tools: McpTool[] };

/** An MCP tool's route with every path parameter filled in. */
function route(tool: McpTool): [method: string, path: string] {
  return [tool.http.method, tool.http.path.replace(/\{[^}]+\}/gu, "x")];
}

/**
 * Which MCP credential can use each tool that changes state. An MCP server
 * holds a person's API token or an agent principal token; it sends no CSRF
 * token, so a Web session never writes through it. A person's API token runs
 * any route that is not a governance action, within the person's
 * permissions. An agent principal runs only the routes its allowlist names,
 * and only when it was issued that action.
 */
const WRITE_TOOL_CREDENTIALS: Record<
  string,
  { personApiToken: true; agentAction: string | null }
> = {
  akp_context: { personApiToken: true, agentAction: null },
  akp_start_session: { personApiToken: true, agentAction: null },
  akp_update_work_context: { personApiToken: true, agentAction: null },
  akp_upsert_external_reference: { personApiToken: true, agentAction: null },
  akp_link_provider_reference: { personApiToken: true, agentAction: null },
  akp_claim_workspace_work: {
    personApiToken: true,
    agentAction: "workspace:claim",
  },
  akp_heartbeat_workspace_claim: {
    personApiToken: true,
    agentAction: "workspace:claim",
  },
  akp_release_workspace_claim: {
    personApiToken: true,
    agentAction: "workspace:claim",
  },
  akp_handoff_workspace_claim: {
    personApiToken: true,
    agentAction: "workspace:handoff",
  },
  akp_append_workspace_event: {
    personApiToken: true,
    agentAction: "workspace:event:append",
  },
  akp_request_workspace_promotion: {
    personApiToken: true,
    agentAction: "knowledge:propose",
  },
  akp_propose_knowledge_change: {
    personApiToken: true,
    agentAction: "knowledge:propose",
  },
};

/** Routes of the MCP tools removed in contract 0.6.0. */
const REMOVED_GOVERNANCE_TOOL_ROUTES: ReadonlyArray<
  readonly [tool: string, method: string, path: string]
> = [
  ["akp_submit_source", "POST", "/v1/ingest"],
  ["akp_submit_review", "POST", "/v1/reviews/x/submit"],
  ["akp_revise_review", "POST", "/v1/reviews/x/revise"],
  ["akp_approve_review", "POST", "/v1/reviews/x/decision"],
  ["akp_reject_review", "POST", "/v1/reviews/x/decision"],
  ["akp_run_eval", "POST", "/v1/evals/run"],
  ["akp_reindex", "POST", "/v1/reindex"],
  ["akp_benchmark_retrieval", "POST", "/v1/evals/benchmark"],
];

const personApiToken = {
  principalKind: "HUMAN",
  authenticationKind: "API_TOKEN",
};

describe("MCP tools and the credentials that can use them", () => {
  it("declares no tool that calls a governance action", () => {
    for (const tool of contract.tools) {
      if (tool.http.method === "COMPOSITE") continue;
      const [method, path] = route(tool);
      expect(governanceRouteAction(method, path), tool.name).toBeNull();
    }
  });

  it("records who can use each write tool, and every one has a user", () => {
    const writeTools = contract.tools.filter((tool) => tool.mutates);
    expect(writeTools.map((tool) => tool.name).sort()).toEqual(
      Object.keys(WRITE_TOOL_CREDENTIALS).sort(),
    );
    for (const tool of writeTools) {
      const expected = WRITE_TOOL_CREDENTIALS[tool.name]!;
      if (tool.http.method === "COMPOSITE") {
        // akp_context delegates to the tools' own routes; it holds no route.
        expect(expected.agentAction, tool.name).toBeNull();
        continue;
      }
      const [method, path] = route(tool);
      expect(agentProcessRouteAction(method, path), tool.name).toBe(
        expected.agentAction,
      );
      if (expected.agentAction)
        expect(AGENT_PROCESS_ALLOWED_ACTIONS, tool.name).toContain(
          expected.agentAction,
        );
      // Not a governance route, so a person's API token is not refused it.
      expect(governanceRouteAction(method, path), tool.name).toBeNull();
    }
  });

  it("lets an agent principal read through the read tools its allowlist names", () => {
    const agentReads = contract.tools
      .filter((tool) => !tool.mutates && tool.http.method !== "COMPOSITE")
      .filter((tool) => agentProcessRouteAction(...route(tool)) !== null)
      .map((tool) => tool.name)
      .sort();
    expect(agentReads).toEqual([
      "akp_answer",
      "akp_bootstrap_session_context",
      "akp_build_context",
      "akp_get_current_identity",
      "akp_get_session_state",
      "akp_list_sessions",
      "akp_search",
    ]);
  });

  it("left no MCP credential able to run a removed governance tool", () => {
    for (const [tool, method, path] of REMOVED_GOVERNANCE_TOOL_ROUTES) {
      expect(
        contract.tools.some((declared) => declared.name === tool),
        tool,
      ).toBe(false);
      expect(governanceRouteAction(method, path), tool).not.toBeNull();
      expect(mayRunGovernanceActions(personApiToken), tool).toBe(false);
      expect(agentProcessRouteAction(method, path), tool).toBeNull();
    }
  });
});
