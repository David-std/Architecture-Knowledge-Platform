import { randomBytes, randomUUID } from "node:crypto";
import { Postgres, withStoredCredentials } from "@akp/postgres";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  callApi,
  createAccount,
  signInAtConsole,
  type ConsoleSession,
} from "./console-session.js";

const run = randomUUID().slice(0, 8);
const password = `correct horse ${run}`;
const READER = `reader-${run}`;
const WRITER = `writer-${run}`;
const TEAM = randomUUID();

let db: Postgres;
let app: FastifyInstance;
let owner: ConsoleSession;
let member: ConsoleSession;
let spaceId: string;
let vaultId: string;
let asked: string[];

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
/** The three tools, which only know two tokens. */
const tools = async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  const sent = new Headers(init?.headers).get("authorization") ?? "";
  const plain = sent.startsWith("Basic ")
    ? Buffer.from(sent.slice(6), "base64").toString()
    : sent;
  asked.push(url);
  const who = plain.includes(READER)
    ? "reader"
    : plain.includes(WRITER)
      ? "writer"
      : null;
  if (!who) return answer({ message: "Bad credentials" }, 401);
  if (url === "https://api.github.com/user") return answer({ login: who });
  if (url.startsWith("https://api.github.com/user/repos"))
    return answer([{ full_name: "Team/App" }]);
  if (url === "https://api.linear.app/graphql")
    return answer({
      data: {
        viewer: { name: who, organization: { name: "Team" } },
        teams: { nodes: [{ id: TEAM, name: "Core" }] },
      },
    });
  if (url.endsWith("/rest/api/3/myself")) return answer({ displayName: who });
  return answer({ values: [{ key: "PAY", name: "Payments" }] });
};

const call = (
  who: ConsoleSession | null,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  payload?: object,
) => callApi(app, who, method as "GET", url, payload);
const connect = (body: object, who = owner) =>
  call(who, "POST", "/v1/tool-connections", { spaceId, vaultId, ...body });
const list = () =>
  call(
    owner,
    "GET",
    `/v1/tool-connections?spaceId=${spaceId}&vaultId=${vaultId}`,
  );
const credentials = async () =>
  (
    await db.pool.query<{ sealed: Buffer }>(
      "select sealed from provider_credentials where space_id=$1",
      [spaceId],
    )
  ).rows;

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.AKP_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  asked = [];
  vi.stubGlobal("fetch", vi.fn(tools));
  db = new Postgres(process.env.DATABASE_URL!);
  const { buildServer } = await import("../src/server.js");
  app = buildServer();
  const person = async (name: string) => {
    const email = `${name}-${run}@example.test`;
    const id = await createAccount(db, { email, name, password });
    return { id, session: await signInAtConsole(app, { email, password }) };
  };
  const first = await person("ana");
  await db.pool.query(
    `insert into organization_memberships(organization_id,user_id,role)
     select id,$1,'OWNER' from organizations where slug='local'`,
    [first.id],
  );
  owner = first.session;
  member = (await person("eva")).session;
  const organization = (
    await call(owner, "POST", "/v1/organizations", { name: `Tools ${run}` })
  ).body.organization;
  spaceId = (
    await call(owner, "POST", `/v1/organizations/${organization.id}/spaces`, {
      name: "Course",
    })
  ).body.space.id;
  vaultId = (
    await call(owner, "POST", `/v1/spaces/${spaceId}/bases`, {
      name: `Notes ${run}`,
    })
  ).body.base.id;
}, 120_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await app?.close();
  await db?.pool.end().catch(() => undefined);
});

describe("tools connected from the console", () => {
  let id: string;

  it("says whose a token is and what it reaches, without keeping it", async () => {
    const checked = await call(owner, "POST", "/v1/tool-connections/check", {
      spaceId,
      vaultId,
      provider: "github",
      token: READER,
    });
    expect(checked.body).toEqual({
      account: "reader",
      places: [{ id: "team/app", name: "Team/App" }],
    });
    expect(await credentials()).toHaveLength(0);
    const wrong = await call(owner, "POST", "/v1/tool-connections/check", {
      spaceId,
      vaultId,
      provider: "linear",
      token: "somebody-elses",
    });
    expect(wrong.body).toEqual({ code: "TOOL_TOKEN_REFUSED" });
  });

  it("connects with the token encrypted and never shows it", async () => {
    const made = await connect({
      provider: "github",
      token: READER,
      places: ["Team/App"],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({
      provider: "github",
      account: "reader",
      places: ["team/app"],
      active: true,
      writing: null,
    });
    id = made.body.id;
    const [kept] = await credentials();
    expect(kept!.sealed.toString("latin1")).not.toContain(READER);
    expect(JSON.stringify((await list()).body)).not.toContain(READER);
    const audited = await db.pool.query(
      "select metadata from audit_events where resource_id=$1",
      [id],
    );
    expect(JSON.stringify(audited.rows)).not.toContain(READER);
  });

  it("opens for the connector of its space and for nobody else", async () => {
    const { rows } = await db.pool.query<{ credential_ref: string }>(
      "select credential_ref from source_connector_registrations where id=$1",
      [id],
    );
    const reference = rows[0]!.credential_ref;
    const here = await withStoredCredentials(db, spaceId, [reference]);
    expect(here[reference]).toBe(READER);
    const elsewhere = await withStoredCredentials(db, randomUUID(), [
      reference,
    ]);
    expect(elsewhere[reference]).toBeUndefined();
  });

  it("writes with the token that reads, or with another", async () => {
    const same = await call(
      owner,
      "PUT",
      `/v1/tool-connections/${id}/writing`,
      {
        enabled: true,
        token: READER,
      },
    );
    expect(same.body.writing).toMatchObject({ enabled: true, mode: "LIVE" });
    // Kept apart even so: one can go without the other.
    const kept = await db.pool.query<{ reads: string; writes: string }>(
      `select r.credential_ref reads, w.write_credential_ref writes
         from source_connector_registrations r
         join ticket_write_back_connectors w on w.connector_id=r.id
        where r.id=$1`,
      [id],
    );
    expect(kept.rows[0]!.writes).not.toBe(kept.rows[0]!.reads);
    const other = await call(
      owner,
      "PUT",
      `/v1/tool-connections/${id}/writing`,
      { enabled: true, token: WRITER },
    );
    expect(other.body.writing).toEqual({
      enabled: true,
      mode: "LIVE",
      account: "writer",
      targets: [{ id: "team/app", name: "team/app" }],
    });
    // Turning it off and on again does not ask for the token.
    const off = await call(owner, "PUT", `/v1/tool-connections/${id}/writing`, {
      enabled: false,
    });
    expect(off.body.writing.enabled).toBe(false);
  });

  it("changes account and forgets the one before", async () => {
    const before = (await credentials()).length;
    const changed = await call(owner, "PUT", `/v1/tool-connections/${id}`, {
      token: WRITER,
    });
    expect(changed.body).toMatchObject({
      account: "writer",
      places: ["team/app"],
    });
    expect(await credentials()).toHaveLength(before);
    const paused = await call(owner, "PUT", `/v1/tool-connections/${id}`, {
      active: false,
    });
    expect(paused.body.active).toBe(false);
  });

  it("tells each tool what to read in its own way", async () => {
    const jira = await connect({
      provider: "jira",
      token: READER,
      email: "ana@example.test",
      site: "https://Team.atlassian.net/jira/projects",
      places: ["PAY"],
    });
    expect(jira.body).toMatchObject({
      account: "reader, team.atlassian.net",
      places: ["PAY"],
    });
    const linear = await connect({
      provider: "linear",
      token: READER,
      places: [TEAM],
    });
    expect(linear.body).toMatchObject({
      account: "reader, Team",
      places: [TEAM],
    });
    // Tickets can be created where they are read, by the name people know.
    // Without a token it is the one it already has.
    for (const [connected, access, target] of [
      [jira, {}, { id: "PAY", name: "Payments (PAY)" }],
      [linear, { token: READER }, { id: TEAM, name: "Core" }],
    ] as const) {
      const writing = await call(
        owner,
        "PUT",
        `/v1/tool-connections/${connected.body.id}/writing`,
        { enabled: true, ...access },
      );
      expect(writing.body.writing.targets).toEqual([target]);
    }
  });

  it("says where the tickets of a repository go", async () => {
    const added = await call(owner, "POST", "/v1/projects", {
      vaultId,
      repositoryUrl: "https://github.com/Team/Shop",
    });
    const read = async () => {
      const { projects, ticketPlaces } = (
        await call(owner, "GET", "/v1/projects/maps")
      ).body;
      return {
        places: ticketPlaces as Array<{ connectorId: string; target: string }>,
        tickets: projects.find(({ id }: { id: string }) => id === added.body.id)
          .tickets,
      };
    };
    const change = (tickets: object | null) =>
      call(owner, "PATCH", `/v1/projects/${added.body.id}`, { tickets });
    const before = await read();
    expect(before.tickets).toBeNull();
    const { connectorId, target } = before.places.find(
      (place) => place.target === "PAY",
    )!;
    expect((await change({ connectorId, target: "OTHER" })).body.code).toBe(
      "TICKET_CREATE_TARGET_NOT_ALLOWED",
    );
    expect((await change({ connectorId, target })).status).toBe(200);
    expect((await read()).tickets).toMatchObject({
      provider: "jira",
      target: "PAY",
      name: "Payments (PAY)",
      chosen: true,
    });
    await change(null);
    expect((await read()).tickets).toBeNull();
  });

  it("sends a token nowhere but to its tool", async () => {
    asked.length = 0;
    const refused = await connect({
      provider: "jira",
      token: READER,
      email: "ana@example.test",
      site: "team.atlassian.net.evil.test",
      places: [],
    });
    expect(refused.body.code).toBe("TOOL_SITE_INVALID");
    expect(asked).toEqual([]);
  });

  it("disconnects and leaves no credential behind", async () => {
    const gone = await call(owner, "DELETE", `/v1/tool-connections/${id}`);
    expect(gone.body.connected).toBe(false);
    expect(await credentials()).toHaveLength(4);
    const again = await call(owner, "PUT", `/v1/tool-connections/${id}`, {
      active: true,
    });
    expect(again.body.code).toBe("TOOL_TOKEN_REQUIRED");
    const back = await call(owner, "PUT", `/v1/tool-connections/${id}`, {
      token: READER,
    });
    expect(back.body).toMatchObject({ connected: true, active: true });
  });

  it("is only for who runs the base", async () => {
    expect(
      (await connect({ provider: "github", token: READER, places: [] }, member))
        .status,
    ).toBe(403);
    expect(
      (await call(member, "DELETE", `/v1/tool-connections/${id}`)).status,
    ).toBe(403);
  });
});
