import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { Agent } from "../src/agent.ts";
import { runFunctionCallingAgent } from "../src/function-calling-agent.ts";
import { runLangGraphAgent } from "../src/langgraph-agent.ts";
import {
  workspaceOfToken,
  workspaceTools,
  type McpToolClient,
} from "../src/workspace-tools.ts";

const workspace = { spaceId: "space", vaultId: "vault", sessionId: "session" };

function fakeMcp(actor: Record<string, unknown> = {}) {
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  const client: McpToolClient = {
    listTools: async () => ({
      tools: [
        {
          name: "akp_search",
          inputSchema: {
            type: "object",
            properties: {
              query: {},
              spaceId: {},
              vaultId: {},
              vaultIds: {},
              federated: {},
            },
            required: ["query", "spaceId"],
          },
        },
        {
          name: "akp_append_workspace_event",
          inputSchema: {
            type: "object",
            properties: { sessionId: {}, payload: {}, idempotencyKey: {} },
            required: ["sessionId", "idempotencyKey"],
          },
        },
        { name: "akp_approve_review", inputSchema: { type: "object" } },
      ],
    }),
    callTool: async (request) => {
      calls.push(request);
      return {
        content: [{ type: "text", text: JSON.stringify({ actor }) }],
      };
    },
  };
  return { client, calls };
}

/** A chat endpoint that records one event, then answers. */
async function withModel(
  run: (baseUrl: string, requests: any[]) => Promise<void>,
  alwaysCallTools = false,
) {
  const requests: any[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    const message =
      requests.length === 1 || alwaysCallTools
        ? {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                function: {
                  name: "akp_append_workspace_event",
                  arguments: { payload: { text: "done" }, sessionId: "other" },
                },
              },
            ],
          }
        : { role: "assistant", content: "Recorded." };
    response.setHeader("content-type", "application/x-ndjson");
    response.end(`${JSON.stringify({ model: "m", message, done: true })}\n`);
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    await run(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      requests,
    );
  } finally {
    server.close();
  }
}

test("tools hide the workspace ids and fill them in on every call", async () => {
  const { client, calls } = fakeMcp();
  const tools = await workspaceTools(client, workspace);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["akp_search", "akp_append_workspace_event"],
  );
  assert.deepEqual(tools[0]!.parameters, {
    type: "object",
    properties: { query: {} },
    required: ["query"],
  });
  await tools[0]!.call({ query: "q", vaultId: "elsewhere", federated: true });
  assert.deepEqual(calls[0]!.arguments, {
    query: "q",
    spaceId: "space",
    vaultId: "vault",
  });
});

test("a repeated write keeps its idempotency key and a changed one does not", async () => {
  const { client, calls } = fakeMcp();
  const event = (await workspaceTools(client, workspace))[1]!;
  await event.call({ payload: { text: "a" } });
  await event.call({ payload: { text: "a" } });
  await event.call({ payload: { text: "b" } });
  const keys = calls.map((call) => call.arguments.idempotencyKey);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[0], keys[2]);
});

test("a person's token is refused", async () => {
  await assert.rejects(
    workspaceOfToken(
      fakeMcp({ principalKind: "HUMAN", spaceIds: ["space"] }).client,
    ),
    /agent principal/,
  );
  assert.deepEqual(
    await workspaceOfToken(
      fakeMcp({
        principalKind: "AGENT_PROCESS",
        principalSessionId: "session",
        principalVaultId: "vault",
        spaceIds: ["space"],
      }).client,
    ),
    workspace,
  );
});

const agents: [string, Agent, string[]][] = [
  ["function calling", runFunctionCallingAgent, ["akp_append_workspace_event"]],
  [
    "LangGraph",
    runLangGraphAgent,
    ["akp_search", "akp_append_workspace_event"],
  ],
];
for (const [name, run, expected] of agents) {
  test(`${name}: calls tools and returns the final answer`, async () => {
    await withModel(async (baseUrl, requests) => {
      const { client, calls } = fakeMcp();
      const result = await run({
        system: "s",
        task: "record it",
        tools: await workspaceTools(client, workspace),
        model: { name: "m", baseUrl },
      });
      assert.deepEqual(result, { final: "Recorded.", turns: 2 });
      assert.deepEqual(
        calls.map((call) => call.name),
        expected,
      );
      assert.equal(calls.at(-1)!.arguments.sessionId, "session");
      assert.equal(requests[0].options.num_ctx, 16_384);
      assert.equal(requests[1].messages.at(-1).role, "tool");
    });
  });

  test(`${name}: stops at the turn limit`, async () => {
    await withModel(async (baseUrl, requests) => {
      const result = await run({
        system: "s",
        task: "loop",
        tools: await workspaceTools(fakeMcp().client, workspace),
        model: { name: "m", baseUrl },
        maxTurns: 3,
      });
      assert.deepEqual(result, { final: "", turns: 3 });
      assert.equal(requests.length, 3);
    }, true);
  });
}
