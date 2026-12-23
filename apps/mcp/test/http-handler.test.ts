import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAkpApi } from "../src/api.js";
import { createMcpHttpHandler } from "../src/http-handler.js";
import {
  READ_TOOLS,
  WRITE_TOOLS,
  toolAnnotations,
} from "../src/principal-policy.js";

let http: Server;
let url: string;

beforeAll(async () => {
  const handle = createMcpHttpHandler({
    allowedOrigins: ["https://akp.example.test"],
    serverFor: async (token) => {
      if (token === "down") throw new Error("no answer");
      if (token !== "right") return null;
      const server = new McpServer({ name: "test", version: "1" });
      server.registerTool("ping", { inputSchema: {} }, async () => ({
        content: [{ type: "text", text: "pong" }],
      }));
      return server;
    },
  });
  http = createServer((request, response) => void handle(request, response));
  await new Promise<void>((resolve) =>
    http.listen(0, "127.0.0.1", () => resolve()),
  );
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((resolve) => http.close(resolve)));

const post = (route = "/mcp", headers: Record<string, string> = {}) =>
  fetch(`${url}${route}`, {
    method: "POST",
    headers: {
      authorization: "Bearer right",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });

describe("MCP over HTTP", () => {
  it("serves the tools, also with a query in the address", async () => {
    for (const route of ["/mcp", "/mcp?client=x"]) {
      const response = await post(route);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("ping");
    }
  });

  it("refuses another token, path or method", async () => {
    expect((await post("/mcp", { authorization: "Bearer no" })).status).toBe(
      401,
    );
    expect((await post("/mcp", { authorization: "Bearer down" })).status).toBe(
      503,
    );
    expect((await post("/other")).status).toBe(404);
    expect((await fetch(`${url}/mcp`)).status).toBe(405);
  });

  it("does not listen to the page of another site", async () => {
    const from = async (origin: string) =>
      (await post("/mcp", { origin })).status;
    expect(await from("https://other.example.test")).toBe(403);
    expect(await from("http://localhost.example.test")).toBe(403);
    expect(await from("https://akp.example.test")).toBe(200);
    expect(await from("http://localhost:3000")).toBe(200);
  });
});

describe("the API behind the tools", () => {
  const api = (fetchImpl: typeof fetch) =>
    createAkpApi({ base: "http://akp.test/", token: "t", fetchImpl });

  it("explains a failure that is not an answer of AKP", async () => {
    await expect(
      api(async () => new Response("<html>", { status: 502 })).json("/v1/x"),
    ).rejects.toThrow('AKP API 502: {"code":"NOT_AN_AKP_ANSWER"}');
    await expect(
      api(async () => new Response("<html>")).json("/v1/x"),
    ).rejects.toThrow("AKP_API_ANSWER_INVALID");
    await expect(
      api(async () => {
        throw new TypeError("fetch failed");
      }).json("/v1/x"),
    ).rejects.toThrow("AKP_API_UNREACHABLE");
  });

  it("always signs with its own credential", async () => {
    const fetchImpl = vi.fn(async () => Response.json({}));
    await api(fetchImpl as unknown as typeof fetch).json("/v1/x", {
      headers: { authorization: "Bearer other" },
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://akp.test/v1/x",
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer t" }),
      }),
    );
  });
});

describe("what a client is told of each tool", () => {
  it("marks the ones that only read, and the ones that cannot be undone", () => {
    for (const tool of READ_TOOLS)
      expect(toolAnnotations(tool).readOnlyHint, tool).toBe(true);
    for (const tool of WRITE_TOOLS)
      expect(toolAnnotations(tool).readOnlyHint, tool).toBe(false);
    expect(toolAnnotations("akp_approve_review").destructiveHint).toBe(true);
    expect(toolAnnotations("akp_add_source").destructiveHint).toBe(false);
  });
});
