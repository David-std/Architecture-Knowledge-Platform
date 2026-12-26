import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { CodeMap } from "@akp/code-map/server";
import { Postgres } from "@akp/postgres";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  callApi,
  createAccount,
  signInAtConsole,
  type ConsoleSession,
} from "./console-session.js";

const run = randomUUID().slice(0, 8);
const password = `correct horse ${run}`;

const symbol = (file: string, name: string, line: number, hash = "a") => ({
  id: `${file}#${name}`,
  file,
  name,
  kind: "function" as const,
  line,
  end: line + 2,
  exported: true,
  signature: `function ${name}()`,
  hash,
  rank: 1,
});
const file = (path: string, module: string, test = false) => ({
  path,
  module,
  language: "TypeScript",
  lines: 10,
  test,
  hash: "h",
  libraries: [],
  rank: 1,
});
const mapAt = (commit: string, hash = "a"): CodeMap => ({
  version: 1,
  repository: "shop",
  commit: commit.repeat(40),
  dirty: false,
  languages: [
    { name: "TypeScript", files: 3, lines: 30, reading: "types" as const },
  ],
  technologies: [],
  modules: [
    {
      id: "apps/web",
      name: "web",
      kind: "application",
      files: 1,
      lines: 10,
      languages: ["TypeScript"],
      technologies: [],
      dependsOn: [{ id: "packages/core", uses: 1 }],
    },
    {
      id: "packages/core",
      name: "core",
      kind: "package",
      files: 2,
      lines: 20,
      languages: ["TypeScript"],
      technologies: [],
      dependsOn: [],
    },
  ],
  files: [
    file("apps/web/start.ts", "apps/web"),
    file("packages/core/save.ts", "packages/core"),
    file("packages/core/save.test.ts", "packages/core", true),
  ],
  symbols: [
    symbol("apps/web/start.ts", "start", 1),
    symbol("packages/core/save.ts", "save", 3, hash),
  ],
  edges: [
    {
      from: "apps/web/start.ts#start",
      to: "packages/core/save.ts#save",
      kind: "calls",
      lines: [2],
    },
    {
      from: "packages/core/save.test.ts",
      to: "packages/core/save.ts#save",
      kind: "calls",
      lines: [5],
    },
  ],
  gaps: [],
});
const packed = (map: object) =>
  gzipSync(JSON.stringify(map)).toString("base64");

let db: Postgres;
let app: FastifyInstance;
let owner: ConsoleSession;
let stranger: ConsoleSession;
let agent: string;
let spaceId: string;
let vaultId: string;
let otherVaultId: string;

const call = (
  who: ConsoleSession | string | null,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: object,
) => callApi(app, who, method, url, payload);
const send = (who: ConsoleSession | string, map: object, vault = vaultId) =>
  call(who, "POST", "/v1/projects/maps", {
    spaceId,
    vaultId: vault,
    slug: "shop",
    map: packed(map),
  });
const ask = (who: ConsoleSession | string, question: string) =>
  call(who, "GET", `/v1/projects/shop/map${question}`);
const approve = (path: string, title: string, body: string) =>
  db.pool.query(
    `insert into knowledge_documents(
       space_id,vault_id,path,external_id,title,type,lifecycle,trust_tier,
       current_revision,body_cache,frontmatter,aliases,layer,content_hash,
       token_estimate,raw_links)
     values($1,$2,$3,$4,$5,'rule','ACTIVE','HUMAN_REVIEWED',$6,$7,'{}'::jsonb,
            '{}','rules',$8,10,'[]'::jsonb)`,
    [
      spaceId,
      vaultId,
      path,
      `DOC-${randomUUID()}`,
      title,
      "b".repeat(40),
      body,
      "c".repeat(64),
    ],
  );

beforeAll(async () => {
  process.env.NODE_ENV = "test";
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
  stranger = (await person("eva")).session;
  const organization = (
    await call(owner, "POST", "/v1/organizations", { name: `Maps ${run}` })
  ).body.organization;
  spaceId = (
    await call(owner, "POST", `/v1/organizations/${organization.id}/spaces`, {
      name: "Course",
    })
  ).body.space.id;
  const base = async (name: string) =>
    (
      await call(owner, "POST", `/v1/spaces/${spaceId}/bases`, {
        name: `${name} ${run}`,
      })
    ).body.base.id;
  vaultId = await base("Notes");
  otherVaultId = await base("Other");
  const started = await call(null, "POST", "/v1/connections/device", {
    clientName: "Assistant",
  });
  await call(
    owner,
    "POST",
    `/v1/connections/device/${started.body.userCode}/decision`,
    { approve: true },
  );
  const { token } = (
    await call(null, "POST", "/v1/connections/device/token", {
      deviceCode: started.body.deviceCode,
    })
  ).body;
  agent = (await call(token, "POST", "/v1/connections/token", { vaultId })).body
    .token;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.pool.end().catch(() => undefined);
});

describe("the map of a repository", () => {
  it("is sent by an agent and says what changed the next time", async () => {
    const first = await send(agent, mapAt("a"));
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body).toMatchObject({ files: 3, symbols: 2, changed: null });
    expect((await send(agent, mapAt("a"))).status).toBe(200);
    const second = await send(agent, mapAt("d", "b"));
    expect(second.body.changed).toEqual({ added: 0, changed: 1, removed: 0 });
    const changes = await ask(agent, "/changes");
    expect(changes.body.text).toContain("save packages/core/save.ts:3");
  });

  it("answers an agent with the places to open", async () => {
    const overview = await ask(agent, "/overview");
    expect(overview.body.text).toContain("packages/core");
    const symbols = await ask(agent, "/symbol?ref=save");
    expect(symbols.body.text).toContain("apps/web/start.ts: start 2");
    const impact = await ask(agent, "/impact?ref=save&ref=start");
    expect(impact.body.text).toContain("packages/core/save.test.ts");
    expect(
      (await ask(agent, "/path?from=start&to=save")).body.steps,
    ).toHaveLength(2);
    expect((await ask(agent, "/symbol?ref=nothing")).status).toBe(404);
    // The only project needs no name.
    const only = await call(agent, "GET", "/v1/projects/-/map/search?q=save");
    expect(only.body.project).toBe("shop");
  });

  it("shows a level at a time with what the team approved about it", async () => {
    await approve(
      "projects/shop/responsibilities.md",
      "Responsibilities",
      "## `packages/core`\n\nKeeps orders safe.\n",
    );
    await approve(
      "rules/saving.md",
      "Orders are saved once",
      "See `packages/core/save.ts`.",
    );
    const whole = await ask(owner, "");
    expect(whole.body.nodes).toContainEqual(
      expect.objectContaining({
        id: "packages/core",
        purpose: "Keeps orders safe.",
        module: expect.objectContaining({ kind: "package" }),
      }),
    );
    const core = await ask(owner, "?at=packages%2Fcore");
    expect(core.body.here.tests).toEqual(["packages/core/save.test.ts"]);
    expect(core.body.here.knowledge).toEqual([
      expect.objectContaining({ title: "Orders are saved once" }),
    ]);
    expect((await ask(agent, "/overview")).body.text).toContain(
      "Keeps orders safe.",
    );
    expect((await ask(agent, "/purposes")).body.text).toContain("apps/web");
    expect((await ask(owner, "?at=nowhere")).status).toBe(404);
  });

  it("is closed to whoever does not reach the base", async () => {
    expect((await ask(stranger, "")).status).toBeGreaterThanOrEqual(403);
    expect((await send(stranger, mapAt("a"))).status).toBe(403);
    expect((await send(agent, mapAt("a"), otherVaultId)).status).toBe(403);
    expect((await call(null, "GET", "/v1/projects/shop/map")).status).toBe(401);
  });

  it("refuses a map that is not one", async () => {
    const outside = mapAt("a");
    outside.files[0]!.path = "C:/Users/me/secret.ts";
    expect((await send(owner, outside)).body).toMatchObject({
      code: "CODE_MAP_REFUSED",
      part: "files",
    });
    const noise = await call(owner, "POST", "/v1/projects/maps", {
      spaceId,
      vaultId,
      slug: "shop",
      map: "not a map",
    });
    expect(noise.body.code).toBe("CODE_MAP_UNREADABLE");
  });

  it("is looked after like a base: added, named, taken out", async () => {
    const url = "https://github.com/team/Pay-API";
    const add = (who: ConsoleSession | string, repositoryUrl: string) =>
      call(who, "POST", "/v1/projects", { vaultId, repositoryUrl });
    const names = async () =>
      (await call(owner, "GET", "/v1/projects/maps")).body.projects.map(
        ({ slug }: { slug: string }) => slug,
      );
    expect((await add(stranger, url)).status).toBe(404);
    expect((await add(agent, url)).status).toBe(403);
    expect((await add(owner, "javascript:alert(1)")).body.code).toBe(
      "REPOSITORY_ADDRESS_INVALID",
    );
    const added = await add(owner, `${url}.git`);
    expect(added.body.slug).toBe("pay-api");
    expect((await add(owner, url)).status).toBe(409);
    const { projects } = (await call(owner, "GET", "/v1/projects/maps")).body;
    const mine = projects.find(
      ({ slug }: { slug: string }) => slug === "pay-api",
    );
    expect(mine).toMatchObject({ repositoryUrl: url, map: null });

    const route = `/v1/projects/${mine.id}`;
    expect((await call(stranger, "DELETE", route)).status).toBe(404);
    expect((await call(owner, "DELETE", route)).status).toBe(200);
    expect(await names()).not.toContain("pay-api");

    // One with a map, and with work that names it: it goes, and can return.
    const shop = projects.find(({ slug }: { slug: string }) => slug === "shop");
    expect(
      (await call(owner, "DELETE", `/v1/projects/${shop.id}`)).status,
    ).toBe(200);
    expect(await names()).not.toContain("shop");
    expect((await ask(owner, "/overview")).status).toBe(404);
    expect((await send(owner, mapAt("e"))).status).toBe(201);
    expect(await names()).toContain("shop");

    // Where its tickets go outlives each new map.
    const tickets = { connectorId: randomUUID(), target: "PAY" };
    await db.pool.query(
      `update projects set metadata=metadata||jsonb_build_object('tickets',$2::jsonb)
        where vault_id=$1 and slug='shop'`,
      [vaultId, JSON.stringify(tickets)],
    );
    expect((await send(owner, mapAt("f"))).status).toBe(201);
    const { rows } = await db.pool.query<{ tickets: object }>(
      "select metadata->'tickets' tickets from projects where vault_id=$1 and slug='shop'",
      [vaultId],
    );
    expect(rows[0]!.tickets).toEqual(tickets);
  });
});
