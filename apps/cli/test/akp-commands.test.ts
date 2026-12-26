import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AkpClient } from "../src/akp/client.js";
import { CODE_COMMANDS } from "../src/akp/commands/code.js";
import { ACCOUNT_COMMANDS } from "../src/akp/commands/account.js";
import {
  KNOWLEDGE_COMMANDS,
  answerText,
  filesIn,
} from "../src/akp/commands/knowledge.js";
import { messagesOf, stepsFor } from "../src/akp/commands/connect.js";
import { TEAM_COMMANDS } from "../src/akp/commands/team.js";
import { fieldsToBody, toolCommands } from "../src/akp/commands/tools.js";
import { ConfigStore } from "../src/akp/config.js";
import { matcher, render } from "../src/akp/output.js";
import {
  addGlobalOptions,
  register,
  type CommandSpec,
} from "../src/akp/spec.js";

const SERVER = "https://akp.example.test";
const BASE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const SESSION = "33333333-3333-4333-8333-333333333333";

interface Sent {
  method: string;
  route: string;
  token: string | null;
  key: string | null;
  body: unknown;
}

let directory: string;
let store: ConfigStore;
let sent: Sent[];
let answers: Record<
  string,
  (request: Sent) => [number, unknown, Record<string, string>?]
>;

const base = (id: string, key: string, name: string) => ({
  id,
  key,
  name,
  spaceId: "44444444-4444-4444-8444-444444444444",
  space: "Course",
  organization: "Team",
  actions: ["knowledge:read"],
});

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), "akp-cli-"));
  store = new ConfigStore(path.join(directory, "config"), {});
  store.set("server", SERVER);
  store.saveCredential({
    token: "connection-token",
    server: SERVER,
    kind: "AGENT",
    email: "ana@example.test",
    clientName: "test",
  });
  sent = [];
  answers = {
    "GET /v1/connections/self": () => [
      200,
      {
        connection: { kind: "AGENT", clientName: "test", allowedActions: [] },
        person: { id: "p", email: "ana@example.test", name: "Ana" },
        bases: [base(BASE, "notes", "Notes"), base(OTHER, "work", "Work")],
      },
    ],
    "POST /v1/connections/token": ({ body }) => [
      200,
      {
        token: `hour-${(body as { vaultId: string }).vaultId.slice(0, 4)}`,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        spaceId: "s",
        sessionId: SESSION,
      },
    ],
  };
});
afterEach(() => {
  process.exitCode = undefined;
  rmSync(directory, { recursive: true, force: true });
});

const fetchImpl = async (input: unknown, init?: RequestInit) => {
  const url = new URL(String(input));
  const headers = new Headers(init?.headers);
  const request: Sent = {
    method: init?.method ?? "GET",
    route: `${url.pathname}${url.search}`,
    token: headers.get("authorization"),
    key: headers.get("idempotency-key"),
    body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
  };
  sent.push(request);
  const answer = answers[`${request.method} ${url.pathname}`];
  const [status, body, extra] = answer
    ? answer(request)
    : [404, { code: "NOT_FOUND" }];
  return new Response(JSON.stringify(body), {
    status,
    ...(extra ? { headers: extra } : {}),
  });
};

const client = (env: NodeJS.ProcessEnv = {}) =>
  new AkpClient(store, { env, fetchImpl, patience: 1 });

async function run(...args: string[]) {
  const program = new Command().name("akp").exitOverride();
  addGlobalOptions(program);
  const commands: CommandSpec[] = [
    ...ACCOUNT_COMMANDS,
    ...CODE_COMMANDS,
    ...KNOWLEDGE_COMMANDS,
    ...TEAM_COMMANDS,
  ];
  commands.push(...toolCommands(program, () => commands));
  const out: string[] = [];
  const err: string[] = [];
  let code = 0;
  register(program, [], commands, {
    terminal: {
      interactive: false,
      width: 100,
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      exit: (value) => {
        code = value;
      },
    },
    store: () => store,
    client: () => client(),
  });
  await program.parseAsync(["node", "akp", ...args]);
  return { out: out.join("\n"), err: err.join("\n"), code };
}

describe("the client", () => {
  it("exchanges the connection for the credential of each base, once", async () => {
    answers["GET /v1/thing"] = () => [200, { ok: true }];
    const akp = client();
    await akp.call("/v1/thing", { baseId: BASE });
    await akp.call("/v1/thing", { baseId: BASE });
    await akp.call("/v1/thing", { baseId: OTHER });
    expect(
      sent.filter(({ route }) => route === "/v1/thing").map((r) => r.token),
    ).toEqual(["Bearer hour-1111", "Bearer hour-1111", "Bearer hour-2222"]);
    expect(
      sent.filter(({ route }) => route === "/v1/connections/token"),
    ).toHaveLength(2);
  });

  it("never hands the connection to another server", async () => {
    const akp = client({ AKP_API_URL: "https://elsewhere.example.test" });
    await expect(akp.self()).rejects.toMatchObject({
      code: "ANOTHER_SERVER",
      exitCode: 3,
    });
    expect(sent).toHaveLength(0);
  });

  it("asks once more when the credential was withdrawn early", async () => {
    let first = true;
    answers["GET /v1/thing"] = () => {
      const status = first ? 401 : 200;
      first = false;
      return [status, { code: "INVALID_TOKEN" }];
    };
    await client().call("/v1/thing", { baseId: BASE });
    expect(sent.filter(({ route }) => route === "/v1/thing")).toHaveLength(2);
  });

  it("waits as long as a server that limits requests asks", async () => {
    let tries = 0;
    answers["GET /v1/thing"] = () =>
      (tries += 1) < 2
        ? [429, { code: "REQUEST_LIMIT_REACHED" }, { "retry-after": "1" }]
        : [200, {}];
    const began = performance.now();
    await client().call("/v1/thing", { baseId: BASE });
    expect(tries).toBe(2);
    expect(performance.now() - began).toBeGreaterThan(950);
  });

  it("repeats a write that failed on the way with the same key", async () => {
    let tries = 0;
    answers["POST /v1/thing"] = () => [(tries += 1) < 3 ? 503 : 200, {}];
    await client().call("/v1/thing", {
      method: "POST",
      body: {},
      baseId: BASE,
    });
    const keys = sent
      .filter(({ route }) => route === "/v1/thing")
      .map(({ key }) => key);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBeTruthy();
  });

  it("tells why a write failed, not that its key was used", async () => {
    let tries = 0;
    answers["POST /v1/thing"] = () =>
      (tries += 1) === 1
        ? [503, { code: "RAW_STORE_UNAVAILABLE" }]
        : [409, { code: "IDEMPOTENCY_RECOVERY_REQUIRED" }];
    await expect(
      client().call("/v1/thing", { method: "POST", body: {}, baseId: BASE }),
    ).rejects.toMatchObject({ code: "RAW_STORE_UNAVAILABLE", exitCode: 7 });
  });

  it("asks a question again without a key, for it changes nothing", async () => {
    let tries = 0;
    answers["POST /v1/answer"] = () => [(tries += 1) < 2 ? 503 : 200, {}];
    await client().call("/v1/answer", {
      method: "POST",
      body: {},
      baseId: BASE,
    });
    expect(sent.filter(({ route }) => route === "/v1/answer")).toMatchObject([
      { key: null },
      { key: null },
    ]);
  });

  it("prefers the token of the environment, as it always did", async () => {
    answers["GET /v1/status"] = () => [200, {}];
    await client({ AKP_API_TOKEN: "from-env" }).call("/v1/status");
    expect(sent).toMatchObject([{ token: "Bearer from-env" }]);
  });

  it("asks which base when there are several and none is usual", async () => {
    await expect(client().base()).rejects.toMatchObject({ exitCode: 2 });
    store.set("base", "work");
    expect((await client().base()).id).toBe(OTHER);
    expect((await client().base("NOTES")).id).toBe(BASE);
    await expect(client().base("none")).rejects.toMatchObject({ exitCode: 5 });
  });
});

describe("commands", () => {
  it("understands the shared options before and after the command", async () => {
    const before = await run("--fields", "key", "base", "list");
    const after = await run("base", "list", "--fields", "key");
    expect(JSON.parse(before.out)).toEqual([{ key: "notes" }, { key: "work" }]);
    expect(after.out).toBe(before.out);
  });

  it("shows a change with --dry-run and does not send it", async () => {
    const { out, code } = await run(
      "review",
      "approve",
      "r1",
      "--reason",
      "Checked",
      "--dry-run",
    );
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({
      dryRun: true,
      method: "POST",
      route: "/v1/reviews/r1/decision",
      body: { decision: "APPROVE", reason: "Checked" },
    });
    expect(sent).toHaveLength(0);
  });

  it("fails with a code a script can read", async () => {
    answers["POST /v1/reviews/r1/decision"] = () => [
      403,
      { code: "PRINCIPAL_ROUTE_DENIED" },
    ];
    const { err, code } = await run(
      "review",
      "approve",
      "r1",
      "--reason",
      "x",
      "--base",
      "notes",
    );
    expect(code).toBe(2);
    expect(JSON.parse(err).error.code).toBe("USAGE");
    store.set("base", "notes");
    const refused = await run("review", "approve", "r1", "--reason", "x");
    expect(refused.code).toBe(4);
    expect(JSON.parse(refused.err).error).toMatchObject({
      code: "PRINCIPAL_ROUTE_DENIED",
      status: 403,
    });
  });

  it("adds a folder, and tells what the base already had", async () => {
    const folder = path.join(directory, "material");
    mkdirSync(path.join(folder, "unit"), { recursive: true });
    writeFileSync(path.join(folder, "a.md"), "# A");
    writeFileSync(path.join(folder, "unit", "b.pdf"), "%PDF-");
    writeFileSync(path.join(folder, "unit", "copy.md"), "# A");
    writeFileSync(path.join(folder, "c.exe"), "x");
    answers["POST /v1/ingest/upload"] = ({ route }) => [
      202,
      {
        jobId: "job",
        state: "RECEIVED",
        alreadyAdded: route.includes("b.pdf"),
      },
    ];
    const { out } = await run("source", "add", folder, "--base", "notes");
    expect(JSON.parse(out)).toMatchObject({
      added: 1,
      alreadyThere: 2,
      failed: 0,
      leftOut: 1,
    });
    const uploads = sent.filter(({ route }) =>
      route.startsWith("/v1/ingest/upload"),
    );
    expect(uploads).toHaveLength(2);
    for (const { route } of uploads)
      expect(route).toContain("skipExisting=true");
    // Files sent at once share the credential of the base.
    expect(
      sent.filter(({ route }) => route === "/v1/connections/token"),
    ).toHaveLength(1);
    await run("source", "add", folder, "--base", "notes", "--again");
    expect(
      sent.filter(
        ({ route }) =>
          route.startsWith("/v1/ingest/upload") && !route.includes("skip"),
      ),
    ).toHaveLength(3);
  });

  it("does not remove anybody without being told twice", async () => {
    store.saveCredential({
      token: "person-token",
      server: SERVER,
      kind: "PERSON",
      email: null,
      clientName: "test",
    });
    answers["GET /v1/organizations"] = () => [
      200,
      { organizations: [{ id: "o", slug: "o", name: "Team", spaces: [] }] },
    ];
    answers["GET /v1/organizations/o/members"] = () => [
      200,
      {
        members: [
          { userId: "u", email: "luis@example.test", displayName: "Luis" },
        ],
      },
    ];
    answers["DELETE /v1/organizations/o/members/u"] = () => [200, {}];
    expect((await run("person", "remove", "luis@example.test")).code).toBe(2);
    expect(sent.some(({ method }) => method === "DELETE")).toBe(false);
    expect(
      (await run("person", "remove", "luis@example.test", "--yes")).code,
    ).toBe(0);
    expect(sent.some(({ method }) => method === "DELETE")).toBe(true);
  });

  it("describes every command for a program", async () => {
    const { commands } = JSON.parse((await run("commands")).out);
    expect(commands.length).toBeGreaterThan(50);
    for (const command of commands)
      expect(command.summary, command.command).toBeTruthy();
  });

  it("calls any route, but only of the API", async () => {
    answers["GET /v1/status"] = () => [200, { ok: true }];
    expect(
      JSON.parse(
        (await run("api", "GET", "/v1/status", "--base", "notes")).out,
      ),
    ).toEqual({ ok: true });
    expect((await run("api", "GET", "https://x.test/v1/a")).code).toBe(2);
    expect((await run("api", "GET", "/v1/../x")).code).toBe(2);
  });
});

describe("what is printed and read", () => {
  const terminal = { interactive: true, width: 40 };
  const shape = {
    rows: "rows",
    columns: [
      { field: "name", title: "name" },
      { field: "in.side", title: "side" },
    ],
  };
  const value = {
    rows: [
      { name: "=cmd()", in: { side: 2 } },
      { name: "b\u001b[31m", in: { side: 10 } },
    ],
  };

  it("filters, orders and narrows rows", () => {
    expect(matcher("in.side=2,name~CMD")(value.rows[0])).toBe(true);
    expect(matcher("in.side!=2")(value.rows[0])).toBe(false);
    expect(() => matcher("nothing")).toThrow();
    expect(
      render(
        value,
        shape,
        { format: "value", fields: "in.side", sortBy: "-in.side" },
        terminal,
      ),
    ).toBe("10\n2");
  });

  it("lets nothing written by others act on a terminal or a sheet", () => {
    for (const format of ["table", "value", "csv"])
      expect(render(value, shape, { format }, terminal)).not.toContain(
        "\u001b",
      );
    expect(render(value, shape, { format: "csv" }, terminal)).toContain(
      "'=cmd()",
    );
  });

  it("cites the documents of an answer once each", () => {
    const citation = {
      path: "managed/rules/a.md",
      trust: "HUMAN_REVIEWED",
      sourceLocation: { page: 3 },
    };
    expect(
      answerText({
        status: "ANSWERED",
        answer: "Yes.",
        claims: [{ citation }, { citation }],
      }),
    ).toBe("Yes.\n\nSources:\n  1. rules/a.md, page 3, HUMAN_REVIEWED");
  });

  it("builds a body from fields", () => {
    expect(fieldsToBody(["a=1", "b:=2", "c[]=x", "c[]=y"])).toEqual({
      a: "1",
      b: 2,
      c: ["x", "y"],
    });
    expect(() => fieldsToBody(["__proto__=x"])).toThrow();
    expect(() => fieldsToBody(["b:=no"])).toThrow();
  });

  it("tells an assistant of the server in its own way", () => {
    const url = "https://akp.example.test/mcp";
    expect(stepsFor("-t, --transport <x>  -s, --scope <s>", url)).toEqual([
      ["mcp", "add", "--transport", "http", "--scope", "user", "akp", url],
    ]);
    expect(stepsFor("--url <URL>", url)?.[0]).toEqual([
      "mcp",
      "add",
      "akp",
      "--url",
      url,
    ]);
    expect(stepsFor("something else", url)).toBeNull();
  });

  it("reads the messages of an MCP answer, streamed or not", () => {
    expect(
      messagesOf(
        "text/event-stream",
        'event: message\ndata: {"id":1}\n\nevent: message\ndata: {"id":2}\n\n',
      ),
    ).toEqual(['{"id":1}', '{"id":2}']);
    expect(messagesOf("application/json", '{ "id": 3 }')).toEqual(['{"id":3}']);
    expect(messagesOf("", "")).toEqual([]);
  });

  it("says when there is no such file", async () => {
    await expect(filesIn([path.join(directory, "none")])).rejects.toMatchObject(
      { code: "FILE_NOT_FOUND", exitCode: 5 },
    );
  });
});

describe("the map of a repository", () => {
  const repository = () => {
    const root = path.join(directory, "Mi Tienda");
    mkdirSync(root);
    writeFileSync(
      path.join(root, "pay.ts"),
      "/** Takes the money. */\nexport function pay() {\n  return 'the-body';\n}\n",
    );
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
    git("init");
    git("add", ".");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.test",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      "one",
    );
    return root;
  };

  it("is made here and sent without the code", async () => {
    answers["POST /v1/projects/maps"] = () => [201, { slug: "mi-tienda" }];
    const { code } = await run(
      "project",
      "push",
      repository(),
      "--base",
      "notes",
    );
    expect(code).toBe(0);
    const body = sent.at(-1)!.body as { map: string; slug: string };
    expect(body).toMatchObject({ vaultId: BASE, slug: "mi-tienda" });
    const map = gunzipSync(Buffer.from(body.map, "base64")).toString();
    expect(map).toContain("Takes the money.");
    expect(map).not.toContain("the-body");
    expect(map).not.toContain(directory.replaceAll("\\", "/"));
  }, 60_000);

  it("is not sent from a folder that is no repository", async () => {
    const { err, code } = await run("project", "push", directory);
    expect(code).toBe(2);
    expect(err).toContain("not a Git repository");
  });

  it("answers in words, and in data when asked", async () => {
    answers["GET /v1/projects/-/map/impact"] = () => [
      200,
      { text: "to review with it:", impact: {} },
    ];
    const said = await run("code", "impact", "a.ts", "b", "--base", "notes");
    expect(sent.at(-1)!.route).toBe("/v1/projects/-/map/impact?ref=a.ts&ref=b");
    expect(said.out.trim()).toBe("to review with it:");
    const data = await run(
      ...["code", "impact", "a.ts", "--format", "json", "--base", "notes"],
    );
    expect(JSON.parse(data.out)).toHaveProperty("impact");
  });
});
