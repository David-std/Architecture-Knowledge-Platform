import { readFile } from "node:fs/promises";
import path from "node:path";
import { apiOperations } from "@akp/contracts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";
import { serverForPeople } from "../src/people.js";
import { AGENT_TOOL_ACTIONS } from "../src/principal-policy.js";

const ana = `akpc_${"a".repeat(43)}`;
const luis = `akpc_${"b".repeat(43)}`;
const id = (digit: number) =>
  `${String(digit).repeat(8)}-1111-4111-8111-111111111111`;
const [notes, plans, secret] = [id(1), id(2), id(3)];
const base = (vault: string, name: string) => ({
  id: vault,
  key: name.toLowerCase(),
  name,
  spaceId: id(9),
});

let sent: Array<{ route: string; token: string; body: unknown }>;
let connections: Record<string, { allowedActions: string[]; bases: object[] }>;
let handler: (token: string) => ReturnType<ReturnType<typeof serverForPeople>>;

beforeEach(() => {
  sent = [];
  connections = {
    [ana]: {
      allowedActions: ["workspace:read", "knowledge:read"],
      bases: [base(notes, "Notes"), base(plans, "Plans")],
    },
    [luis]: {
      allowedActions: ["workspace:read", "knowledge:read", "source:add"],
      bases: [base(secret, "Secret")],
    },
  };
  handler = serverForPeople({
    base: "http://akp.test",
    fetchImpl: (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const token = new Headers(init?.headers)
        .get("authorization")!
        .replace("Bearer ", "");
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      sent.push({ route: url.pathname, token, body });
      const connection = connections[token];
      if (url.pathname === "/v1/connections/self")
        return connection
          ? Response.json({
              connection: { kind: "AGENT", ...connection },
              bases: connection.bases,
            })
          : Response.json({ code: "CONNECTION_NOT_VALID" }, { status: 401 });
      if (url.pathname === "/v1/connections/token")
        return Response.json({
          token: `${token.slice(0, 6)}/${body.vaultId}`,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        });
      // The document is in the second vault.
      if (url.pathname.startsWith("/v1/documents/"))
        return token.endsWith(plans)
          ? Response.json({ title: "Found" })
          : Response.json({ code: "DOCUMENT_NOT_FOUND" }, { status: 404 });
      return Response.json({ by: token });
    }) as typeof fetch,
  });
});

async function clientOf(token: string) {
  const server = await handler(token);
  if (!server) return null;
  const [here, there] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(there), client.connect(here)]);
  return client;
}
const textOf = (result: unknown) =>
  (result as { content: Array<{ text: string }> }).content[0]!.text;

describe("one MCP server for many people", () => {
  it("does not know who has no connection, or one that ended", async () => {
    expect(await clientOf("something")).toBeNull();
    expect(await clientOf(`akpc_${"c".repeat(43)}`)).toBeNull();
    expect(await clientOf(ana)).not.toBeNull();
    delete connections[ana];
    // What was kept about them does not outlive it for long.
    const later = Date.now() + 60_000;
    const now = Date.now;
    Date.now = () => later;
    try {
      expect(await clientOf(ana)).toBeNull();
    } finally {
      Date.now = now;
    }
  });

  it("works for each person with their own vaults and credential", async () => {
    const vaults = async (token: string) =>
      JSON.parse(
        textOf(
          await (await clientOf(token))!.callTool({
            name: "akp_list_vaults",
            arguments: {},
          }),
        ),
      ).vaults.map((vault: { name: string }) => vault.name);
    expect(await vaults(ana)).toEqual(["Notes", "Plans"]);
    expect(await vaults(luis)).toEqual(["Secret"]);
    const ask = async (token: string, vaultId: string) =>
      textOf(
        await (await clientOf(token))!.callTool({
          name: "akp_list_documents",
          arguments: { vaultId },
        }),
      );
    expect(await ask(ana, notes)).toContain(`akpc_a/${notes}`);
    expect(await ask(luis, secret)).toContain(`akpc_b/${secret}`);
    // The connection itself never goes to a route of a vault.
    for (const { route, token } of sent)
      if (!route.startsWith("/v1/connections/"))
        expect(token).not.toMatch(/^akpc_[ab]{43}$/u);
  });

  it("finds a document in whichever vault it is, and remembers", async () => {
    const client = (await clientOf(ana))!;
    const read = () =>
      client.callTool({ name: "akp_get_document", arguments: { id: "doc-1" } });
    expect(textOf(await read())).toContain("Found");
    await read();
    expect(
      sent.filter(({ route }) => route.startsWith("/v1/documents/")),
    ).toHaveLength(3);
  });

  it("shows each agent only the tools it may use", async () => {
    const names = async (token: string) =>
      (await (await clientOf(token))!.listTools()).tools.map(
        ({ name }) => name,
      );
    const ofAna = await names(ana);
    expect(ofAna).toContain("akp_answer");
    expect(ofAna).not.toContain("akp_add_source");
    expect(ofAna).not.toContain("akp_reindex");
    expect(await names(luis)).toContain("akp_add_source");
  });
});

describe("the tools an agent is shown", () => {
  it("are the ones the API lets it use", async () => {
    const { tools } = JSON.parse(
      await readFile(
        path.resolve(import.meta.dirname, "../../../contracts/mcp-tools.json"),
        "utf8",
      ),
    ) as {
      tools: Array<{ name: string; http: { method: string; path: string } }>;
    };
    const shape = (route: string) => route.replace(/\{[^}]+\}/gu, "{}");
    for (const { name, http } of tools) {
      if (http.method === "COMPOSITE" || http.path === "/v1/{operation}")
        continue;
      const operation = apiOperations().find(
        ({ method, route }) =>
          method === http.method && shape(route) === shape(http.path),
      );
      expect(AGENT_TOOL_ACTIONS[name] ?? null, name).toBe(
        operation?.agentAction ?? null,
      );
    }
  });
});
