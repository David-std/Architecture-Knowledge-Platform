import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { Postgres } from "@akp/postgres";
import {
  callApi,
  createAccount,
  signInAtConsole,
  type ConsoleSession,
} from "./console-session.js";
import { MemoryObjectStore } from "./support/memory-object-store.js";

const run = randomUUID().slice(0, 8);
const password = `correct horse ${run}`;
const mail = (name: string) => `${name}-${run}@example.test`;

let db: Postgres;
let app: FastifyInstance;
let owner: ConsoleSession;
let ownerId: string;
let spaceId: string;
let base: string;
let otherBase: string;

const call = (
  who: ConsoleSession | string | null,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  payload?: object | Buffer,
) => callApi(app, who, method, url, payload);

/** Signs a program in as `person` approves it, and returns its token. */
async function connect(
  person: ConsoleSession,
  decision: object = {},
  device: object = {},
): Promise<string> {
  const started = await call(null, "POST", "/v1/connections/device", {
    clientName: "Test assistant",
    ...device,
  });
  expect(started.status).toBe(201);
  const decided = await call(
    person,
    "POST",
    `/v1/connections/device/${started.body.userCode}/decision`,
    { approve: true, ...decision },
  );
  expect(decided.status, JSON.stringify(decided.body)).toBe(200);
  const done = await call(null, "POST", "/v1/connections/device/token", {
    deviceCode: started.body.deviceCode,
  });
  expect(done.status, JSON.stringify(done.body)).toBe(201);
  return done.body.token;
}

const exchange = (connection: string, vaultId = base, extra: object = {}) =>
  call(connection, "POST", "/v1/connections/token", { vaultId, ...extra });

const upload = (token: string, vaultId: string, text: string) =>
  call(
    token,
    "POST",
    `/v1/ingest/upload?${new URLSearchParams({ spaceId, vaultId, fileName: "notes.md" })}`,
    Buffer.from(text),
  );

const document = (title: string, text: string) =>
  [
    "---",
    `id: RULE-${title.toUpperCase()}-${run.toUpperCase()}`,
    "type: rule",
    `title: ${title}`,
    "status: ACTIVE",
    "knowledge_layer: rules",
    "---",
    "",
    `# ${title}`,
    "",
    `${text} It applies to every delivery that a receiver does not accept.`,
    "",
  ].join("\n");

const propose = (
  who: ConsoleSession | string,
  vaultId: string,
  title: string,
) =>
  call(who, "POST", "/v1/proposals", {
    spaceId,
    vaultId,
    summary: title,
    changes: [
      {
        path: `20-knowledge/rules/${title}-${run}.md`,
        content: document(title, "Five attempts."),
      },
    ],
  });

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  db = new Postgres(process.env.DATABASE_URL!);
  const { buildServer } = await import("../src/server.js");
  app = buildServer({ rawObjectStore: new MemoryObjectStore() });
  ownerId = await createAccount(db, {
    email: mail("owner"),
    name: "Owner",
    password,
  });
  await db.pool.query(
    `insert into organization_memberships(organization_id,user_id,role)
     select id,$1,'OWNER' from organizations where slug='local'`,
    [ownerId],
  );
  owner = await signInAtConsole(app, { email: mail("owner"), password });
  const organization = await call(owner, "POST", "/v1/organizations", {
    name: `Connections ${run}`,
  });
  const space = await call(
    owner,
    "POST",
    `/v1/organizations/${organization.body.organization.id}/spaces`,
    { name: "Course" },
  );
  spaceId = space.body.space.id;
  const create = async (name: string) =>
    (
      await call(owner, "POST", `/v1/spaces/${spaceId}/bases`, {
        name: `${name} ${run}`,
      })
    ).body.base.id;
  base = await create("Notes");
  otherBase = await create("Private notes");
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.pool.end().catch(() => undefined);
});

describe("signing in a program", () => {
  it("waits for its person, and hands the token over once", async () => {
    const started = await call(null, "POST", "/v1/connections/device", {
      clientName: "Terminal",
    });
    const { deviceCode, userCode } = started.body;
    expect(userCode).toMatch(/^[A-Z]{4}-[A-Z]{4}$/u);
    const ask = () =>
      call(null, "POST", "/v1/connections/device/token", { deviceCode });
    expect(await ask()).toMatchObject({
      status: 428,
      body: { code: "DEVICE_SIGN_IN_PENDING" },
    });
    // As the person types it, without the dash and in small letters.
    const typed = userCode.replace("-", " ").toLowerCase();
    const shown = await call(
      owner,
      "GET",
      `/v1/connections/device/${encodeURIComponent(typed)}`,
    );
    expect(shown.body.signIn).toMatchObject({
      clientName: "Terminal",
      kind: "AGENT",
    });
    await call(owner, "POST", `/v1/connections/device/${userCode}/decision`, {
      approve: true,
    });
    const done = await ask();
    expect(done.status).toBe(201);
    expect(done.body.connection).toMatchObject({ lifetimeDays: 30 });
    expect((await ask()).status).toBe(410);
    // Neither the token nor the code of the device can be read anywhere.
    const kept = await db.pool.query(
      `select count(*)::int total from (
         select to_jsonb(c)::text entry from agent_connections c
         union all select to_jsonb(d)::text from device_sign_ins d
         union all select to_jsonb(a)::text from audit_events a
         union all select to_jsonb(i)::text from idempotency_records i
       ) entries where position($1 in entry)>0 or position($2 in entry)>0`,
      [done.body.token, deviceCode],
    );
    expect(kept.rows[0].total).toBe(0);
  });

  it("respects a no, and only listens to a person at the console", async () => {
    const started = await call(null, "POST", "/v1/connections/device", {
      clientName: "Unknown program",
    });
    const url = `/v1/connections/device/${started.body.userCode}/decision`;
    const agent = (await exchange(await connect(owner))).body.token;
    for (const who of [null, agent])
      expect([401, 403]).toContain(
        (await call(who, "POST", url, { approve: true })).status,
      );
    await call(owner, "POST", url, { approve: false });
    expect(
      await call(null, "POST", "/v1/connections/device/token", {
        deviceCode: started.body.deviceCode,
      }),
    ).toMatchObject({ status: 403, body: { code: "DEVICE_SIGN_IN_DENIED" } });
    expect((await call(owner, "POST", url, { approve: true })).status).toBe(
      404,
    );
  });
});

describe("working through a connection", () => {
  it("says who it is and what it reaches", async () => {
    const connection = await connect(owner, { vaultIds: [base] });
    const self = await call(connection, "GET", "/v1/connections/self");
    expect(self.body.person.email).toBe(mail("owner"));
    expect(self.body.bases).toHaveLength(1);
    expect(self.body.bases[0]).toMatchObject({ id: base, space: "Course" });
    // Alone it opens nothing else: it has to name a base.
    expect((await call(connection, "GET", "/v1/vaults")).status).toBe(401);
    expect(await exchange(connection, otherBase)).toMatchObject({
      status: 404,
      body: { code: "BASE_NOT_AVAILABLE" },
    });
  });

  it("proposes and adds sources in its base, and in no other", async () => {
    const connection = await connect(owner);
    const { body: credential } = await exchange(connection);
    const lasts = new Date(credential.expiresAt).valueOf() - Date.now();
    expect(lasts).toBeLessThanOrEqual(3_600_000);
    expect(lasts).toBeGreaterThan(3_400_000);

    expect((await propose(credential.token, base, "retries")).status).toBe(201);
    expect((await propose(credential.token, otherBase, "retries")).status).toBe(
      403,
    );
    const added = await upload(credential.token, base, "# Notes\n\nClass one.");
    expect(added.status, JSON.stringify(added.body)).toBe(202);
    expect(await upload(credential.token, otherBase, "# Notes")).toMatchObject({
      status: 403,
      body: { code: "PRINCIPAL_VAULT_SCOPE_DENIED" },
    });
    // It follows its own work and sees nothing of the other base's.
    await upload(
      (await exchange(connection, otherBase)).body.token,
      otherBase,
      "# Something else",
    );
    const jobs = await call(credential.token, "GET", "/v1/ingest");
    expect(jobs.body.jobs).toHaveLength(1);
    // A path on the server, administration and other people's work stay out.
    for (const [method, url, body] of [
      [
        "POST",
        "/v1/ingest",
        { spaceId, vaultId: base, sourceUri: "/etc/hosts" },
      ],
      ["GET", "/v1/organizations", undefined],
      ["GET", "/v1/connections", undefined],
      ["POST", `/v1/spaces/${spaceId}/bases`, { name: "x" }],
      ["POST", "/v1/invitations", { spaceId, email: mail("friend") }],
      ["PUT", `/v1/spaces/${spaceId}/agent-lifetime`, { days: 365 }],
    ] as const)
      expect(
        (await call(credential.token, method, url, body)).status,
        url,
      ).toBe(403);
  });

  it("does not take a password along in a file", async () => {
    const { body } = await exchange(await connect(owner));
    const refused = await upload(
      body.token,
      base,
      "# Server\n\nThe password is hunter2-4821-xyz.",
    );
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe("AGENT_WRITE_CREDENTIAL_BLOCKED");
  });

  it("adds no sources where the team switched it off", async () => {
    const rule = { spaceId, vaultId: base, action: "AGENT_SOURCE_SUBMISSION" };
    expect(
      (
        await call(owner, "PUT", "/v1/team-policies", {
          ...rule,
          decision: "DENY",
        })
      ).status,
    ).toBe(200);
    const { body } = await exchange(await connect(owner));
    expect(await upload(body.token, base, "# Notes")).toMatchObject({
      status: 403,
      body: { code: "TEAM_POLICY_DENIED" },
    });
    await call(
      owner,
      "DELETE",
      `/v1/team-policies?${new URLSearchParams(rule)}`,
    );
  });

  it("can do no more than its person, base by base", async () => {
    const readerId = await createAccount(db, {
      email: mail("reader"),
      name: "Reader",
      password,
    });
    await db.pool.query(
      "insert into memberships(user_id,space_id,role) values($1,$2,'VIEWER')",
      [readerId, spaceId],
    );
    const reader = await signInAtConsole(app, {
      email: mail("reader"),
      password,
    });
    const connection = await connect(reader);
    const { body } = await exchange(connection);
    expect(body.allowedActions).not.toContain("knowledge:propose");
    expect((await propose(body.token, base, "sneaky")).status).toBe(403);
    // Out of the space, out at once: the hour it had left does not count.
    await call(owner, "DELETE", `/v1/spaces/${spaceId}/members/${readerId}`);
    expect((await call(body.token, "GET", "/v1/auth/session")).status).toBe(
      401,
    );
    expect((await exchange(connection)).status).toBe(404);
  });

  it("opens a new session of its own when the knowledge changes", async () => {
    const connection = await connect(owner);
    const first = (await exchange(connection)).body;
    const second = (await exchange(connection)).body;
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.principalId).toBe(first.principalId);
    const proposed = await propose(owner, base, "published");
    const approved = await call(
      owner,
      "POST",
      `/v1/reviews/${proposed.body.reviewId}/decision`,
      { decision: "APPROVE", reason: "Checked" },
    );
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const third = (await exchange(connection)).body;
    expect(third.sessionId).not.toBe(first.sessionId);
    // Those sessions are not the team's work, so the home page leaves them out.
    const home = await call(owner, "GET", "/v1/operator/workspace-home");
    expect(home.body.activeSessions).toEqual([]);
    const own = await call(owner, "GET", "/v1/agent-processes");
    expect(own.body).toMatchObject({ agents: [], sessions: [] });
  });

  it("joins a session its person takes part in, and no other", async () => {
    const session = await call(owner, "POST", "/v1/sessions", {
      purpose: "Shared work",
      spaceId,
      vaultId: base,
      contextBudget: 4096,
    });
    const sessionId = session.body.id ?? session.body.session?.id;
    const connection = await connect(owner);
    const joined = await exchange(connection, base, { sessionId });
    expect(joined.body.sessionId).toBe(sessionId);
    const mine = await call(connection, "GET", "/v1/connections/self/sessions");
    expect(mine.body.sessions).toMatchObject([
      { id: sessionId, purpose: "Shared work", vaultId: base },
    ]);
    // It lists the documents of its base, and does not know of another one.
    const { token } = joined.body;
    expect(
      (await call(token, "GET", `/v1/vaults/${base}/documents`)).status,
    ).toBe(200);
    expect(
      (await call(token, "GET", `/v1/vaults/${otherBase}/documents`)).status,
    ).toBe(404);
    expect(
      (await exchange(connection, base, { sessionId: randomUUID() })).status,
    ).toBe(404);
  });
});

describe("an application that signs in through the browser", () => {
  const redirectUri = "http://127.0.0.1:53111/callback";
  const verifier = "v".repeat(43);
  const codeChallenge = createHash("sha256")
    .update(verifier)
    .digest("base64url");
  const register = async (redirectUris = [redirectUri]) =>
    call(null, "POST", "/v1/connections/oauth/clients", {
      clientName: "Assistant",
      redirectUris,
    });
  const authorize = (clientId: string, extra: object = {}) =>
    call(null, "POST", "/v1/connections/oauth/authorizations", {
      clientId,
      redirectUri,
      codeChallenge,
      state: "s t&=",
      ...extra,
    });
  const decide = (code: string, approve: boolean) =>
    call(owner, "POST", `/v1/connections/device/${code}/decision`, { approve });
  const redeem = (clientId: string, code: string, extra: object = {}) =>
    call(null, "POST", "/v1/connections/oauth/token", {
      clientId,
      redirectUri,
      code,
      codeVerifier: verifier,
      ...extra,
    });

  it("gets a connection for a code that works once", async () => {
    const { clientId } = (await register()).body;
    const { userCode } = (await authorize(clientId)).body;
    expect(
      (await call(owner, "GET", `/v1/connections/device/${userCode}`)).body
        .signIn,
    ).toMatchObject({ clientName: "Assistant", kind: "AGENT", redirectUri });
    const back = new URL((await decide(userCode, true)).body.returnTo);
    expect(back.origin + back.pathname).toBe(redirectUri);
    expect(back.searchParams.get("state")).toBe("s t&=");
    const code = back.searchParams.get("code")!;
    // Neither with another secret, nor another address, nor by another client.
    const stranger = (await register()).body.clientId;
    for (const [client, extra] of [
      [clientId, { codeVerifier: "w".repeat(43) }],
      [clientId, { redirectUri: "http://127.0.0.1:1/other" }],
      [stranger, {}],
    ] as const)
      expect((await redeem(client, code, extra)).status).toBe(410);
    const done = await redeem(clientId, code);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(
      (await call(done.body.token, "GET", "/v1/connections/self")).status,
    ).toBe(200);
    expect((await redeem(clientId, code)).status).toBe(410);
  });

  it("is told of a no, and gets nothing", async () => {
    const { clientId } = (await register()).body;
    const { userCode } = (await authorize(clientId)).body;
    const back = new URL((await decide(userCode, false)).body.returnTo);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.has("code")).toBe(false);
  });

  it("only sends people where the application registered", async () => {
    const { clientId } = (await register()).body;
    const status = async (uri: string) =>
      (await authorize(clientId, { redirectUri: uri })).status;
    // A program listens on whichever port is free.
    expect(await status("http://127.0.0.1:60000/callback")).toBe(201);
    expect(await status("http://127.0.0.1:53111/other")).toBe(400);
    expect(await status("https://evil.example.test/callback")).toBe(400);
    for (const uri of [
      "javascript:alert(1)",
      "http://evil.example.test/callback",
      "https://user:pass@example.test/",
      "https://example.test/#x",
    ])
      expect((await register([uri])).status, uri).toBe(400);
    expect((await register(["https://app.example.test/cb"])).status).toBe(201);
  });
});

describe("the end of a connection", () => {
  it("reads what a document leads to, but nothing under its floor", async () => {
    const id = randomUUID();
    await db.pool.query(
      `insert into knowledge_documents(id,space_id,vault_id,external_id,path,title,type,layer,lifecycle,trust_tier,current_revision,content_hash,body_cache,frontmatter)
       values($1::uuid,$2,$3,$1::text,$1::text || '.md','Seen','rule','rules','ACTIVE','MACHINE_SUPPORTED','r','h','Text','{}')`,
      [id, spaceId, base],
    );
    const { token } = (await exchange(await connect(owner))).body;
    const read = async (route: string) =>
      (await call(token, "GET", route)).status;
    const routes = [`/v1/documents/${id}/evidence`, `/v1/impact/${id}`];
    for (const route of routes) expect(await read(route), route).toBe(200);
    expect(
      (await call(token, "GET", "/v1/vaults")).body.vaults.map(
        (vault: { id: string }) => vault.id,
      ),
    ).toEqual([base]);
    const settings = await call(
      owner,
      "PUT",
      `/v1/vaults/${base}/retrieval-settings`,
      { agents: { minimumTrust: "HUMAN_REVIEWED" } },
    );
    expect(settings.status, JSON.stringify(settings.body)).toBe(200);
    for (const route of routes) expect(await read(route), route).toBe(403);
    // Its person is not held to the floor of agents.
    for (const route of routes)
      expect((await call(owner, "GET", route)).status, route).toBe(200);
  });

  it("changes what it may do at once, and only for its person", async () => {
    const connection = await connect(owner);
    const first = (await exchange(connection)).body;
    const { id } = (await call(owner, "GET", "/v1/connections")).body
      .connections[0];
    const change = (who: ConsoleSession | string, actions: string[]) =>
      call(who, "PATCH", `/v1/connections/${id}`, { actions });
    const reads = ["workspace:read", "knowledge:read"];
    // An agent does not give itself permissions.
    expect((await change(first.token, reads)).status).toBe(403);
    expect((await change(owner, [])).status).toBe(400);
    expect((await change(owner, ["admin"])).status).toBe(400);
    expect((await change(owner, reads)).status).toBe(200);
    expect((await call(first.token, "GET", "/v1/auth/session")).status).toBe(
      401,
    );
    const second = (await exchange(connection)).body;
    expect(second.allowedActions.sort()).toEqual([...reads].sort());
    expect((await propose(second.token, base, "no-more")).status).toBe(403);
    await change(owner, [...reads, "knowledge:propose"]);
    const third = (await exchange(connection)).body;
    expect((await propose(third.token, base, "again")).status).toBe(201);
  });

  it("is immediate when its person revokes it", async () => {
    const connection = await connect(owner);
    const { body } = await exchange(connection);
    expect((await call(body.token, "GET", "/v1/auth/session")).status).toBe(
      200,
    );
    const list = await call(owner, "GET", "/v1/connections");
    const own = list.body.connections[0];
    expect(
      (await call(owner, "DELETE", `/v1/connections/${own.id}`)).status,
    ).toBe(200);
    expect((await call(body.token, "GET", "/v1/auth/session")).status).toBe(
      401,
    );
    expect((await exchange(connection)).status).toBe(401);
  });

  it("is seen in the audit by who runs the organization, once", async () => {
    // Running a second organization does not repeat what a person does.
    await call(owner, "POST", "/v1/organizations", { name: `Second ${run}` });
    const connection = await connect(owner);
    const { id } = (await call(connection, "GET", "/v1/connections/self")).body
      .connection;
    const seen = await call(
      owner,
      "GET",
      `/v1/audit-events?action=connection.create&resourceId=${id}`,
    );
    expect(seen.body.events).toHaveLength(1);
    const outsiderId = await createAccount(db, {
      email: mail("outsider"),
      name: "Outsider",
      password,
    });
    await db.pool.query(
      `insert into organization_memberships(organization_id,user_id,role)
       select id,$1,'OWNER' from organizations where slug='local'`,
      [outsiderId],
    );
    const outsider = await signInAtConsole(app, {
      email: mail("outsider"),
      password,
    });
    const own = await call(outsider, "POST", "/v1/organizations", {
      name: `Third ${run}`,
    });
    await call(
      outsider,
      "POST",
      `/v1/organizations/${own.body.organization.id}/spaces`,
      { name: "Theirs" },
    );
    const spaces = await call(
      outsider,
      "GET",
      "/v1/audit-events?action=space.create&limit=500",
    );
    expect(spaces.body.events).toHaveLength(1);
  });

  it("is also what the program does when it signs out", async () => {
    const connection = await connect(owner);
    expect(
      (await call(connection, "DELETE", "/v1/connections/self")).status,
    ).toBe(200);
    expect((await call(connection, "GET", "/v1/connections/self")).status).toBe(
      401,
    );
  });

  it("stays in force after an administrator revoked the agent", async () => {
    const connection = await connect(owner);
    const { body } = await exchange(connection);
    const team = await call(owner, "GET", "/v1/operator/team");
    const credential = team.body.principalCredentials.find(
      (entry: { principalId: string }) =>
        entry.principalId === body.principalId,
    );
    expect(
      (
        await call(
          owner,
          "POST",
          `/v1/operator/team/credentials/${credential.id}/revoke`,
          { kind: "PRINCIPAL_CREDENTIAL" },
        )
      ).status,
    ).toBe(200);
    expect(await exchange(connection)).toMatchObject({
      status: 403,
      body: { code: "CONNECTION_REVOKED_IN_BASE" },
    });
  });

  it("comes after its days without use, and each use starts them over", async () => {
    const connection = await connect(owner, { lifetimeDays: 60 });
    const unused = (days: number) =>
      db.pool.query(
        `update agent_connections set last_used_at=now()-make_interval(days => $1)
          where id=(select id from agent_connections order by created_at desc limit 1)`,
        [days],
      );
    await unused(59);
    expect((await exchange(connection)).status).toBe(201);
    await unused(59);
    expect((await exchange(connection)).status).toBe(201);
    await unused(61);
    expect((await exchange(connection)).status).toBe(401);

    const shortened = await connect(owner, { lifetimeDays: 60 });
    await call(owner, "PUT", `/v1/spaces/${spaceId}/agent-lifetime`, {
      days: 7,
    });
    await unused(8);
    expect(await exchange(shortened)).toMatchObject({
      status: 401,
      body: { code: "CONNECTION_DORMANT" },
    });
    await call(owner, "PUT", `/v1/spaces/${spaceId}/agent-lifetime`, {
      days: 365,
    });
  });

  it("never outlives a year", async () => {
    const connection = await connect(owner, { lifetimeDays: 365 });
    await db.pool.query(
      `update agent_connections set created_at=now()-interval '366 days'
        where id=(select id from agent_connections order by created_at desc limit 1)`,
    );
    expect((await exchange(connection)).status).toBe(401);
  });
});

describe("a connection as the person", () => {
  it("is an API token of theirs, with the limits those have", async () => {
    const connection = await connect(owner, {}, { kind: "PERSON" });
    expect(
      (await call(connection, "GET", "/v1/vaults")).body.vaults,
    ).toHaveLength(2);
    expect(await exchange(connection)).toMatchObject({
      status: 409,
      body: { code: "CONNECTION_IS_PERSONAL" },
    });
    expect(
      await call(connection, "POST", "/v1/invitations", {
        spaceId,
        email: mail("friend"),
      }),
    ).toMatchObject({
      status: 403,
      body: { code: "PERSON_TOKEN_GOVERNANCE_DENIED" },
    });
    await call(connection, "DELETE", "/v1/connections/self");
    expect((await call(connection, "GET", "/v1/vaults")).status).toBe(401);
  });
});

describe("an agent issued in a session", () => {
  it("lasts a month by default, and no longer than its space allows", async () => {
    const session = await call(owner, "POST", "/v1/sessions", {
      purpose: "Month",
      spaceId,
      vaultId: base,
      contextBudget: 4096,
    });
    const issue = async (body: object) => {
      const issued = await call(
        owner,
        "POST",
        `/v1/sessions/${session.body.id ?? session.body.session?.id}/agent-processes`,
        { label: "Agent", ...body },
      );
      expect(issued.status, JSON.stringify(issued.body)).toBe(201);
      return (
        (new Date(issued.body.principal.expiresAt).valueOf() - Date.now()) /
        86_400_000
      );
    };
    expect(await issue({})).toBeCloseTo(30, 1);
    await call(owner, "PUT", `/v1/spaces/${spaceId}/agent-lifetime`, {
      days: 90,
    });
    expect(await issue({ durationMinutes: 400 * 1440 })).toBeCloseTo(90, 1);
  });
});
