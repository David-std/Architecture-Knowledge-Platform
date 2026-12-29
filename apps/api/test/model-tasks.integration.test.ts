import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { Postgres, askAssistant } from "@akp/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  callApi,
  createAccount,
  signInAtConsole,
  type ConsoleSession,
} from "./console-session.js";
import { MemoryObjectStore } from "./support/memory-object-store.js";

const run = randomUUID().slice(0, 8);
const password = `correct horse ${run}`;
const VERDICT = {
  type: "object",
  additionalProperties: false,
  required: ["attempt", "reason"],
  properties: { attempt: { type: "boolean" }, reason: { type: "string" } },
};

const store = new MemoryObjectStore();
let db: Postgres;
let app: FastifyInstance;
let ana: ConsoleSession;
let luis: ConsoleSession;
let anaId: string;
let spaceId: string;
let vaultId: string;
let otherVaultId: string;

const call = (
  who: ConsoleSession | string | null,
  method: "GET" | "POST" | "PUT",
  url: string,
  payload?: object,
) => callApi(app, who, method, url, payload);

/** An assistant of `person`, with the credential of the vault. */
async function assistant(
  person: ConsoleSession,
  vault = vaultId,
  actions?: string[],
): Promise<string> {
  const started = await call(null, "POST", "/v1/connections/device", {
    clientName: "Assistant",
  });
  await call(
    person,
    "POST",
    `/v1/connections/device/${started.body.userCode}/decision`,
    { approve: true, ...(actions ? { actions } : {}) },
  );
  const { token } = (
    await call(null, "POST", "/v1/connections/device/token", {
      deviceCode: started.body.deviceCode,
    })
  ).body;
  const exchanged = await call(token, "POST", "/v1/connections/token", {
    vaultId: vault,
  });
  expect(exchanged.status, JSON.stringify(exchanged.body)).toBe(201);
  return exchanged.body.token;
}

const ask = (material: string, requestedBy: string | null = null) =>
  askAssistant(db, {
    spaceId,
    vaultId,
    role: requestedBy ? "ANSWER_WRITER" : "SOURCE_SCREENING",
    title: material,
    instructions: "Judge the document.",
    material,
    answerSchema: VERDICT,
    requestedBy,
  });
const take = async (agent: string) =>
  (await call(agent, "POST", "/v1/model-tasks/next", {})).body.task;
const answer = (agent: string, id: string, value: object) =>
  call(agent, "POST", `/v1/model-tasks/${id}/answer`, {
    answer: value,
    model: "some-model",
  });

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  db = new Postgres(process.env.DATABASE_URL!);
  const { buildServer } = await import("../src/server.js");
  app = buildServer({ rawObjectStore: store });
  const person = async (name: string) => {
    const email = `${name}-${run}@example.test`;
    const id = await createAccount(db, { email, name, password });
    return { id, session: await signInAtConsole(app, { email, password }) };
  };
  const first = await person("ana");
  anaId = first.id;
  await db.pool.query(
    `insert into organization_memberships(organization_id,user_id,role)
     select id,$1,'OWNER' from organizations where slug='local'`,
    [anaId],
  );
  ana = first.session;
  const organization = (
    await call(ana, "POST", "/v1/organizations", { name: `Tasks ${run}` })
  ).body.organization;
  spaceId = (
    await call(ana, "POST", `/v1/organizations/${organization.id}/spaces`, {
      name: "Course",
    })
  ).body.space.id;
  const base = async (name: string) =>
    (
      await call(ana, "POST", `/v1/spaces/${spaceId}/bases`, {
        name: `${name} ${run}`,
      })
    ).body.base.id;
  vaultId = await base("Notes");
  otherVaultId = await base("Other");
  const second = await person("luis");
  const invited = await call(ana, "POST", "/v1/invitations", {
    spaceId,
    email: `luis-${run}@example.test`,
    role: "CONTRIBUTOR",
  });
  const joined = await call(
    second.session,
    "POST",
    "/v1/invitations/accept-signed-in",
    { token: invited.body.token },
  );
  expect(joined.status, JSON.stringify(joined.body)).toBeLessThan(300);
  luis = await signInAtConsole(app, {
    email: `luis-${run}@example.test`,
    password,
  });
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.pool.end().catch(() => undefined);
});

describe("model work for connected assistants", () => {
  it("waits once, is done by one assistant and gives the answer back", async () => {
    expect((await ask("first")).answer).toBeNull();
    const { taskId } = await ask("first");
    const [one, two] = [await assistant(ana), await assistant(luis)];
    const task = await take(one);
    expect(task).toMatchObject({
      id: taskId,
      role: "SOURCE_SCREENING",
      material: "first",
    });
    // Nobody else gets it meanwhile, nor can answer it.
    expect(await take(two)).toBeNull();
    const verdict = { attempt: false, reason: "A runbook." };
    expect((await answer(two, taskId, verdict)).status).toBe(404);
    // What does not have the shape asked for is sent back, with why.
    const wrong = await answer(one, taskId, { attempt: "no" });
    expect(wrong.status).toBe(422);
    expect(wrong.body.issues.length).toBeGreaterThan(0);
    expect((await answer(one, taskId, verdict)).status).toBe(200);
    expect((await ask("first")).answer).toEqual(verdict);
    expect((await answer(one, taskId, verdict)).status).toBe(404);
  });

  it("leaves a person's question to assistants of that person", async () => {
    const { taskId } = await ask("question", anaId);
    const other = await assistant(luis);
    expect(await take(other)).toBeNull();
    expect(
      (await call(luis, "GET", "/v1/model-tasks")).body.tasks.map(
        (task: { id: string }) => task.id,
      ),
    ).not.toContain(taskId);
    // It goes before the work of the vault.
    await ask("work of the vault");
    const own = await assistant(ana);
    expect((await take(own)).id).toBe(taskId);
    expect(
      (await answer(own, taskId, { attempt: false, reason: "x" })).status,
    ).toBe(200);
  });

  it("stays in its vault, and with agents that were given it", async () => {
    await ask("only here");
    expect(await take(await assistant(ana, otherVaultId))).toBeNull();
    const reader = await assistant(ana, vaultId, [
      "workspace:read",
      "knowledge:read",
    ]);
    expect(
      (await call(reader, "POST", "/v1/model-tasks/next", {})).status,
    ).toBe(403);
    // A person sees what waits, but a model's work is not theirs to sign.
    expect((await call(ana, "GET", "/v1/model-tasks")).status).toBe(200);
    expect((await call(ana, "POST", "/v1/model-tasks/next", {})).status).toBe(
      403,
    );
  });

  it("brings the page of the document it is about, and to nobody else", async () => {
    const sourceId = randomUUID();
    const book = Buffer.from(`%PDF ${sourceId}`);
    const sha256 = createHash("sha256").update(book).digest("hex");
    const kept = await store.putImmutable({ stream: Readable.from(book) });
    await db.pool.query(
      `insert into sources(id,space_id,vault_id,title,source_uri,media_type,
         sha256,byte_size,object_key)
       values($1,$2,$3,'Book','x','application/pdf',$4,$5,$6)`,
      [sourceId, spaceId, vaultId, sha256, book.length, kept.key],
    );
    const drawn: string[] = [];
    const extractor = createServer((request, response) => {
      void (async () => {
        const parts: Buffer[] = [];
        for await (const part of request) parts.push(part as Buffer);
        const form = await new Response(Buffer.concat(parts), {
          headers: { "content-type": String(request.headers["content-type"]) },
        }).formData();
        drawn.push(String(form.get("page")));
        expect(form.get("expected_sha256")).toBe(sha256);
        expect(Number(form.get("largest_bytes"))).toBeGreaterThan(0);
        response.writeHead(200, { "content-type": "image/jpeg" }).end("page");
      })();
    });
    await new Promise<void>((done) => extractor.listen(0, "127.0.0.1", done));
    const before = process.env.AKP_EXTRACTOR_URL;
    process.env.AKP_EXTRACTOR_URL = `http://127.0.0.1:${(extractor.address() as AddressInfo).port}`;
    try {
      const asked = (page: number) =>
        askAssistant(db, {
          spaceId,
          vaultId,
          role: "IMAGE_READER",
          title: `Book · ${page}`,
          instructions: "Compare.",
          material: "The same words.",
          answerSchema: VERDICT,
          requestedBy: null,
          imageSourceId: sourceId,
          imagePage: page,
        });
      // Two pages may read the same, and are still two tasks.
      expect((await asked(7)).taskId).not.toBe((await asked(8)).taskId);
      const agent = await assistant(ana);
      const { task } = (
        await call(agent, "POST", "/v1/model-tasks/next", {
          role: "IMAGE_READER",
        })
      ).body;
      expect(task.image).toBe(true);
      const image = (who: string) =>
        app.inject({
          method: "GET",
          url: `/v1/model-tasks/${task.id}/image`,
          headers: { authorization: `Bearer ${who}` },
        });
      const page = await image(agent);
      expect(page.statusCode, page.body).toBe(200);
      expect(page.headers["content-type"]).toBe("image/jpeg");
      expect(page.body).toBe("page");
      expect(drawn).toEqual([String(task.title.split(" ").at(-1))]);
      expect((await image(await assistant(luis))).statusCode).toBe(404);
      expect(drawn).toHaveLength(1);
    } finally {
      if (before === undefined) delete process.env.AKP_EXTRACTOR_URL;
      else process.env.AKP_EXTRACTOR_URL = before;
      extractor.close();
      await db.pool.query("delete from sources where id=$1", [sourceId]);
    }
  });

  it("can be chosen for the tasks that can wait, and no others", async () => {
    const choose = (role: string) =>
      call(ana, "PUT", `/v1/spaces/${spaceId}/model-roles/${role}`, {
        providerKind: "ASSISTANT",
      });
    for (const role of [
      "SOURCE_SCREENING",
      "RELATION_EXTRACTOR",
      "IMAGE_READER",
    ]) {
      const chosen = await choose(role);
      expect(chosen.status, JSON.stringify(chosen.body)).toBe(200);
    }
    // These run while someone waits for a search.
    for (const role of ["EVIDENCE_READER", "QUERY_TRANSLATOR"])
      expect((await choose(role)).status).toBe(400);
  });
});
