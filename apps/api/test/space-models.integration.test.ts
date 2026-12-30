import { randomBytes, randomUUID } from "node:crypto";
import { Postgres } from "@akp/postgres";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createSpaceTranslatorResolver } from "../src/model-roles.js";
import {
  callApi,
  createAccount,
  signInAtConsole,
  type ConsoleSession,
} from "./console-session.js";

const run = randomUUID().slice(0, 8);
const password = `correct horse ${run}`;
const KEY = `sk-working-${run}`;

let db: Postgres;
let app: FastifyInstance;
let owner: ConsoleSession;
let spaceId: string;
let vaultId: string;
const translated: string[] = [];

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
/** The model service, which only knows one key. */
const service = async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  const headers = new Headers(init?.headers);
  const known =
    headers.get("x-api-key") === KEY ||
    headers.get("authorization") === `Bearer ${KEY}`;
  if (!known) return answer({}, 401);
  if (url.endsWith("/models")) return answer({ data: [] });
  translated.push(String(init?.body));
  return answer({
    choices: [
      {
        message: {
          content:
            'Here: {"translations":[{"language":"en","query":"how are retries spread"}]}',
        },
      },
    ],
  });
};

const call = (method: "GET" | "POST" | "PUT", url: string, body?: object) =>
  callApi(app, owner, method, url, body);
const choose = (role: string, body: object) =>
  call("PUT", `/v1/spaces/${spaceId}/model-roles/${role}`, body);

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.AKP_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  vi.stubGlobal("fetch", vi.fn(service));
  db = new Postgres(process.env.DATABASE_URL!);
  const { buildServer } = await import("../src/server.js");
  app = buildServer();
  const email = `ana-${run}@example.test`;
  const id = await createAccount(db, { email, name: "ana", password });
  owner = await signInAtConsole(app, { email, password });
  await db.pool.query(
    `insert into organization_memberships(organization_id,user_id,role)
     select id,$1,'OWNER' from organizations where slug='local'`,
    [id],
  );
  const organization = (
    await call("POST", "/v1/organizations", { name: `Models ${run}` })
  ).body.organization;
  spaceId = (
    await call("POST", `/v1/organizations/${organization.id}/spaces`, {
      name: "Course",
    })
  ).body.space.id;
  vaultId = (
    await call("POST", `/v1/spaces/${spaceId}/bases`, { name: `Notes ${run}` })
  ).body.base.id;
  await db.pool.query(
    `insert into knowledge_documents(
       space_id,vault_id,path,external_id,title,type,lifecycle,trust_tier,
       current_revision,body_cache,frontmatter,aliases,layer,content_hash,
       token_estimate,raw_links)
     values($1,$2,'rules/retries.md',$3,'Retries','rule','ACTIVE',
            'HUMAN_REVIEWED',$4,'Retries are spread with random jitter.',
            '{}'::jsonb,'{}','rules',$5,10,'[]'::jsonb)`,
    [spaceId, vaultId, `DOC-${run}`, "b".repeat(40), "c".repeat(64)],
  );
}, 120_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await app?.close();
  await db?.pool.end().catch(() => undefined);
});

describe("the models of a space, chosen in the console", () => {
  it("keeps a pasted key encrypted, once it works", async () => {
    const wrong = await choose("ANSWER_WRITER", {
      providerKind: "ANTHROPIC",
      model: "some-model",
      apiKey: "sk-somebody-elses",
    });
    expect(wrong.body.code).toBe("MODEL_KEY_REFUSED");
    const saved = await choose("ANSWER_WRITER", {
      providerKind: "ANTHROPIC",
      model: "some-model",
      apiKey: KEY,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const role = saved.body.roles.find(
      ({ role: name }: { role: string }) => name === "ANSWER_WRITER",
    );
    expect(role.setting.credentialEnv).toMatch(/^STORED_[0-9A-F]{32}$/u);
    expect(role.credentialPresent).toBe(true);
    expect(JSON.stringify(saved.body)).not.toContain(KEY);
    // The other tasks name the same key instead of pasting it again.
    const { updatedAt: _updatedAt, ...setting } = role.setting;
    const again = await choose("QUERY_TRANSLATOR", setting);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const kept = await db.pool.query(
      "select sealed from provider_credentials where space_id=$1",
      [spaceId],
    );
    expect(kept.rowCount).toBe(1);
  });

  it("takes the key of any known service, and sends it nowhere else", async () => {
    const service = {
      providerKind: "OPENAI_COMPATIBLE",
      model: "some-other-model",
      apiKey: KEY,
    };
    const { services } = (
      await call("GET", `/v1/spaces/${spaceId}/model-roles`)
    ).body;
    for (const { baseUrl } of services) {
      const saved = await choose("DOCUMENT_CLASSIFIER", {
        ...service,
        baseUrl,
      });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(JSON.stringify(saved.body)).not.toContain(KEY);
    }
    const wrong = await choose("DOCUMENT_CLASSIFIER", {
      ...service,
      baseUrl: services[0].baseUrl,
      apiKey: "sk-somebody-elses",
    });
    expect(wrong.body.code).toBe("MODEL_KEY_REFUSED");
    const elsewhere = await choose("DOCUMENT_CLASSIFIER", {
      ...service,
      baseUrl: "https://models.example.test/v1",
    });
    expect(elsewhere.body.code).toBe("ENDPOINT_NOT_ALLOWED");
    // A variable of the server is not a key pasted for that service.
    const variable = await choose("DOCUMENT_CLASSIFIER", {
      providerKind: service.providerKind,
      model: service.model,
      baseUrl: services[0].baseUrl,
      credentialEnv: "AKP_SOMETHING_API_KEY",
    });
    expect(variable.body.code).toBe("ENDPOINT_NOT_ALLOWED");
  });

  it("offers only the tasks that this server does", async () => {
    const { roles } = (await call("GET", `/v1/spaces/${spaceId}/model-roles`))
      .body;
    const names = roles.map(({ role }: { role: string }) => role);
    expect(names).toContain("QUERY_TRANSLATOR");
    expect(names).not.toContain("EVIDENCE_READER");
  });

  it("lets the assistant take every task that can wait", async () => {
    for (const role of ["RELATION_EXTRACTOR", "DOCUMENT_CLASSIFIER"])
      expect(
        (await choose(role, { providerKind: "ASSISTANT" })).status,
        role,
      ).toBe(200);
    expect(
      (await choose("QUERY_TRANSLATOR", { providerKind: "ASSISTANT" })).body
        .code,
    ).toBe("MODEL_ROLE_PROVIDER_NOT_SUPPORTED");
  });

  it("says a question in the other language with the space's translator", async () => {
    const translator = await createSpaceTranslatorResolver(db)(spaceId);
    const { variants } = await translator!.transform({
      originalQuery: "cómo se reparten los retries",
    } as Parameters<NonNullable<typeof translator>["transform"]>[0]);
    expect(variants.map(({ query }) => query)).toEqual([
      "how are retries spread",
    ]);
    expect(translated.at(-1)).toContain("cómo se reparten");
    const other = await choose("QUERY_TRANSLATOR", {
      providerKind: "OPENAI_COMPATIBLE",
      model: "some-other-model",
      baseUrl: "https://api.openai.com/v1",
      apiKey: KEY,
    });
    expect(other.status, JSON.stringify(other.body)).toBe(200);
    const { variants: again } = await (await createSpaceTranslatorResolver(db)(
      spaceId,
    ))!.transform({
      originalQuery: "cómo se reparten los retries",
    } as Parameters<NonNullable<typeof translator>["transform"]>[0]);
    expect(again).toHaveLength(1);
    expect(translated.at(-1)).toContain("some-other-model");
  });

  it("looks also for the phrasings that come with the question", async () => {
    const search = (alsoAs?: string[]) =>
      call("POST", "/v1/search", {
        spaceId,
        vaultId,
        vaultIds: [vaultId],
        query: "reparto de reintentos",
        minimumTrust: "UNVERIFIED",
        ...(alsoAs ? { alsoAs } : {}),
      });
    const before = translated.length;
    const both = await search(["how are retries spread with jitter"]);
    expect(both.status, JSON.stringify(both.body)).toBe(200);
    // Whoever asks already said it: the translator is not called.
    expect(translated).toHaveLength(before);
    const tooMany = await search(["a", "b", "c", "d"]);
    expect(tooMany.status).toBe(400);
  });

  it("forgets the key when no task uses it any more", async () => {
    const keys = async () =>
      (
        await db.pool.query(
          "select 1 from provider_credentials where space_id=$1",
          [spaceId],
        )
      ).rowCount;
    expect(await keys()).toBeGreaterThan(0);
    const { roles } = (await call("GET", `/v1/spaces/${spaceId}/model-roles`))
      .body as { roles: { role: string }[] };
    for (const { role } of roles)
      await call("DELETE", `/v1/spaces/${spaceId}/model-roles/${role}`);
    expect(await keys()).toBe(0);
  });
});
