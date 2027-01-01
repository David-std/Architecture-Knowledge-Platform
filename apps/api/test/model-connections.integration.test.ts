/**
 * Every task a space can give to a model, from the choice in the console to
 * what the model leaves in the product: with a server that speaks as Ollama
 * does in its usual port, a real extractor, store and worker.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Postgres } from "@akp/postgres";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  callApi,
  createAccount,
  signInAtConsole,
  type ConsoleSession,
} from "./console-session.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const run = randomUUID().slice(0, 8);
const password = `correct horse ${run}`;
const model = "sees-and-writes:1";
const digest = "a".repeat(64);
const consumer = `model-connections-${run}`;

let db: Postgres;
let app: FastifyInstance;
let owner: ConsoleSession;
let ollama: Server | undefined;
let folder: string;
let spaceId: string;
let vaultId: string;
/** Turned off as when somebody closes Ollama. */
let off = false;
const asked: string[] = [];

/** The least that follows a schema, for the tasks whose answer is not read here. */
function filled(schema: Record<string, unknown>): unknown {
  if (Array.isArray(schema.enum)) return schema.enum[0];
  if (schema.type === "object")
    return Object.fromEntries(
      Object.entries(
        (schema.properties ?? {}) as Record<string, Record<string, unknown>>,
      ).map(([key, value]) => [key, filled(value)]),
    );
  if (schema.type === "array") return [];
  if (schema.type === "boolean") return false;
  return schema.type === "string" ? "ready" : 0;
}

interface Chat {
  format?: Record<string, unknown>;
  messages: Array<{ role: string; content: string; images?: string[] }>;
}

function answerOf({ format, messages }: Chat): unknown {
  const system = messages[0]?.content ?? "";
  const pictures = messages.flatMap(({ images }) => images ?? []);
  if (system.startsWith("Answer only with the JSON object")) {
    asked.push("trial");
    return { answer: pictures.length ? "4827" : "ready" };
  }
  if (system.startsWith("You check one page of a document")) {
    asked.push("page");
    expect(pictures).toHaveLength(1);
    expect(messages[1]!.content).toContain("Redis is a cache kept in memory");
    return {
      textIsRight: false,
      text: "The total of the contract is 120 euros a month.",
      lookAtPage: false,
    };
  }
  if (JSON.stringify(format ?? {}).includes('"relations"')) {
    asked.push("relations");
    return {
      relations: [{ subject: "Payments", relation: "uses", object: "Redis" }],
    };
  }
  if (JSON.stringify(format ?? {}).includes('"statements"')) {
    asked.push("answer");
    const section = messages
      .map(({ content }) => content)
      .join("\n")
      .split("\n")
      .find((line) => line.startsWith("{") && line.includes("120 euros"));
    return {
      ...(filled(format!) as object),
      abstained: false,
      statements: [
        {
          text: "The total of the contract is 120 euros a month.",
          citationId: (JSON.parse(section!) as { id: string }).id,
        },
      ],
      ...(JSON.stringify(format).includes('"answerText"')
        ? { answerText: "The total of the contract is 120 euros a month." }
        : {}),
    };
  }
  if (JSON.stringify(format ?? {}).includes('"attempt"')) asked.push("screen");
  return filled(format ?? {});
}

const roleOf = async (name: string) => {
  const { body } = await callApi(
    app,
    owner,
    "GET",
    `/v1/spaces/${spaceId}/model-roles`,
  );
  return body.roles.find(({ role }: { role: string }) => role === name);
};
const setting = {
  providerKind: "OLLAMA_LOCAL",
  model,
  modelDigest: digest,
  baseUrl: "http://127.0.0.1:11434",
};
const choose = (role: string) =>
  callApi(
    app,
    owner,
    "PUT",
    `/v1/spaces/${spaceId}/model-roles/${role}`,
    setting,
  );

/** Everything the worker has to do, and then what it does when it is idle. */
async function work(): Promise<void> {
  await promisify(execFile)(
    process.execPath,
    [
      path.join(root, "node_modules/tsx/dist/cli.mjs"),
      path.join(root, "apps/worker/src/worker.ts"),
    ],
    {
      cwd: root,
      windowsHide: true,
      timeout: 150_000,
      maxBuffer: 20 * 1024 * 1024,
      env: {
        ...process.env,
        NODE_ENV: "test",
        AKP_WORKER_DRAIN: "true",
        AKP_SOURCE_ANALYSIS_RUN_ONCE: "true",
        AKP_EVENT_CONSUMER: consumer,
        AKP_MANAGED_REPO: path.join(folder, "repository"),
        AKP_VECTOR_ENABLED: "false",
        AKP_VISUAL_ENABLED: "false",
        AKP_LLM_PROVIDER: "disabled",
        AKP_MODEL_ROLE_POLICIES_JSON: "",
        AKP_MODEL_ENDPOINTS_JSON: "",
      },
    },
  );
}

const reviews = async () =>
  (
    await db.pool.query<{
      id: string;
      status: string;
      impact_manifest: {
        proposedChanges: Array<{ content: string }>;
        compilation: {
          pageReading?: { status: string; pages: Array<{ outcome?: string }> };
          relationExtraction?: { status: string };
        };
      };
    }>(
      "select id,status,impact_manifest from reviews where vault_id=$1 order by created_at",
      [vaultId],
    )
  ).rows;

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  folder = await mkdtemp(path.join(tmpdir(), "akp-connections-"));
  process.env.AKP_MANAGED_REPO = path.join(folder, "repository");
  process.env.AKP_EVENT_CONSUMER = consumer;
  process.env.AKP_RAW_ENDPOINT ??= "http://127.0.0.1:19000";
  process.env.AKP_RAW_ACCESS_KEY ??= "akp";
  process.env.AKP_RAW_SECRET_KEY ??= "change-me";
  process.env.AKP_RAW_BUCKET ??= "akp-raw";
  process.env.AKP_EXTRACTOR_URL ??= "http://127.0.0.1:8090";
  process.env.AKP_EXTRACTOR_TOKEN ??= "local-extractor-development-token";
  ollama = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      if (off) return void response.writeHead(503).end();
      const reply = (body: unknown) =>
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify(body));
      if (request.url === "/api/tags")
        return void reply({
          models: [
            {
              name: model,
              digest,
              capabilities: ["completion", "vision"],
            },
          ],
        });
      const body = JSON.parse(Buffer.concat(parts).toString()) as Chat;
      if (request.url?.endsWith("/chat/completions")) {
        const reads = body.messages.at(-1)!.content;
        if (reads.includes('"answer_span"')) {
          asked.push("read");
          const answers =
            reads.includes("120 euros a month") &&
            reads.includes("Question: What is the total");
          return void reply({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    needed: "The total of the contract",
                    answer_span: answers
                      ? "The total of the contract is 120 euros a month."
                      : "",
                    answer: answers ? "120 euros a month" : "",
                    verdict: answers ? "ANSWERS" : "UNRELATED",
                  }),
                },
              },
            ],
          });
        }
        asked.push("translate");
        return void reply({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  translations: [
                    { language: "es", query: "caché de pagos" },
                    { language: "en", query: "payments cache" },
                  ],
                }),
              },
            },
          ],
        });
      }
      try {
        reply({
          model,
          done: true,
          done_reason: "stop",
          prompt_eval_count: 100,
          eval_count: 20,
          message: {
            role: "assistant",
            content: JSON.stringify(answerOf(body)),
          },
        });
      } catch (error) {
        asked.push(String(error));
        response.writeHead(500).end();
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    ollama!.once("error", reject);
    ollama!.listen(11434, "127.0.0.1", resolve);
  });
  db = new Postgres(process.env.DATABASE_URL!);
  const { buildServer } = await import("../src/server.js");
  app = buildServer();
  // What other tests left in the database is not this worker's to do.
  await db.pool.query(
    `insert into event_consumers(consumer_name,enabled,max_attempts,lease_seconds)
     values($1,true,8,60)`,
    [consumer],
  );
  await db.pool.query(
    `insert into event_deliveries(event_id,consumer_name,status,completed_at)
     select event_id,$1,'SUCCEEDED',now() from event_outbox
     on conflict(event_id,consumer_name) do nothing`,
    [consumer],
  );
  const email = `eva-${run}@example.test`;
  const id = await createAccount(db, { email, name: "eva", password });
  owner = await signInAtConsole(app, { email, password });
  await db.pool.query(
    `insert into organization_memberships(organization_id,user_id,role)
     select id,$1,'OWNER' from organizations where slug='local'`,
    [id],
  );
  const { organization } = (
    await callApi(app, owner, "POST", "/v1/organizations", {
      name: `Connections ${run}`,
    })
  ).body;
  spaceId = (
    await callApi(
      app,
      owner,
      "POST",
      `/v1/organizations/${organization.id}/spaces`,
      { name: "Contracts" },
    )
  ).body.space.id;
  vaultId = (
    await callApi(app, owner, "POST", `/v1/spaces/${spaceId}/bases`, {
      name: `Contracts ${run}`,
    })
  ).body.base.id;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.pool.end().catch(() => undefined);
  await new Promise((resolve) => ollama?.close(resolve) ?? resolve(null));
  await rm(folder, { recursive: true, force: true });
});

describe("a model chosen in the console", () => {
  it("does its task in what was added before it was chosen", async () => {
    const page = await readFile(
      path.join(here, "fixtures/half-blurred-page.pdf"),
    );
    const added = await callApi(
      app,
      owner,
      "POST",
      `/v1/ingest/upload?spaceId=${spaceId}&vaultId=${vaultId}&fileName=payments.pdf&title=Payments`,
      page,
    );
    expect(added.status, JSON.stringify(added.body)).toBe(202);
    await work();
    const [before] = await reviews();
    expect(before!.impact_manifest.compilation.pageReading).toMatchObject({
      status: "NOT_CONFIGURED",
      pages: [{ page: 1, found: "PARTIAL" }],
    });
    expect((await roleOf("IMAGE_READER")).state.without).toBe(0);

    for (const role of [
      "IMAGE_READER",
      "RELATION_EXTRACTOR",
      "SOURCE_SCREENING",
      "DOCUMENT_CLASSIFIER",
      "QUERY_TRANSLATOR",
      "ANSWER_WRITER",
    ]) {
      const saved = await choose(role);
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      const tried = await callApi(
        app,
        owner,
        "POST",
        `/v1/spaces/${spaceId}/model-roles/${role}/verify`,
        setting,
      );
      expect(tried.body).toMatchObject({
        ok: true,
        code: role === "IMAGE_READER" ? "MODEL_SEES_PICTURES" : "MODEL_ANSWERS",
      });
    }
    await work();
    const [after] = await reviews();
    const { compilation, proposedChanges } = after!.impact_manifest;
    expect(compilation.pageReading).toMatchObject({
      status: "PROPOSED",
      pages: [{ page: 1, outcome: "CORRECTED" }],
    });
    expect(compilation.relationExtraction?.status).toBe("PROPOSED");
    expect(proposedChanges[0]!.content).toContain(
      "The total of the contract is 120 euros a month.",
    );
    expect(proposedChanges[0]!.content).toContain("Payments | uses | Redis");
    for (const role of [
      "IMAGE_READER",
      "RELATION_EXTRACTOR",
      "DOCUMENT_CLASSIFIER",
    ])
      expect((await roleOf(role)).state, role).toMatchObject({
        lastOkAt: expect.any(String),
        lastFailedAt: null,
      });
  }, 200_000);

  it("is asked for what a person looks for once it is approved", async () => {
    const [review] = await reviews();
    const approved = await callApi(
      app,
      owner,
      "POST",
      `/v1/reviews/${review!.id}/decision`,
      { decision: "APPROVE", reason: "Read" },
    );
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    await work();
    const question = { query: "contract total", spaceId, vaultId };
    const found = await callApi(app, owner, "POST", "/v1/search", question);
    // What only the model could read of the page is found.
    expect(JSON.stringify(found.body)).toContain("120 euros a month");
    const answered = await callApi(app, owner, "POST", "/v1/answer", {
      query: "What is the total of the contract?",
      language: "en",
      spaceId,
      vaultId,
    });
    expect(JSON.stringify(answered.body)).toContain(
      "The total of the contract is 120 euros a month.",
    );
    expect(asked).toContain("answer");
    expect(asked).toContain("translate");
    expect(asked).toContain("screen");
    for (const role of [
      "SOURCE_SCREENING",
      "QUERY_TRANSLATOR",
      "ANSWER_WRITER",
    ])
      expect((await roleOf(role)).state?.lastOkAt, role).toEqual(
        expect.any(String),
      );
  }, 200_000);

  it("reads the passages found although the server has no Reader", async () => {
    const settings = async () =>
      (
        await callApi(
          app,
          owner,
          "GET",
          `/v1/vaults/${vaultId}/retrieval-settings`,
        )
      ).body.capabilities.deployment.reader;
    expect(await settings()).toBeNull();
    expect((await choose("EVIDENCE_READER")).status).toBe(200);
    expect(await settings()).toMatchObject({ model, readPassages: 4 });
    const found = await callApi(app, owner, "POST", "/v1/search", {
      query: "What is the total of the contract?",
      spaceId,
      vaultId,
    });
    expect(asked).toContain("read");
    expect(found.body.retrievalOutcome).toBe("SUPPORTED");
    expect(found.body.hits[0].excerpt).toContain("120 euros a month");
    expect((await roleOf("EVIDENCE_READER")).state.lastOkAt).toEqual(
      expect.any(String),
    );
    // What it does not find answered is not given as confirmed.
    const other = await callApi(app, owner, "POST", "/v1/search", {
      query: "What is Redis?",
      spaceId,
      vaultId,
    });
    expect(other.body.retrievalOutcome).toBe("EXPLORATORY_ONLY");
  });

  it("is not saved nor said to work with a name the server lacks", async () => {
    const wrong = { ...setting, model: "not-there:1" };
    const url = `/v1/spaces/${spaceId}/model-roles/IMAGE_READER`;
    const tried = await callApi(app, owner, "POST", `${url}/verify`, wrong);
    expect(tried.body.ok).toBe(false);
    const saved = await callApi(app, owner, "PUT", url, wrong);
    expect(saved.status, JSON.stringify(saved.body)).toBe(422);
    expect(saved.body.code).toBe("MODEL_NOT_INSTALLED");
    expect((await roleOf("IMAGE_READER")).setting.model).toBe(model);
  });

  it("is said to fail while it is off", async () => {
    off = true;
    try {
      await callApi(app, owner, "POST", "/v1/search", {
        query: "another question",
        spaceId,
        vaultId,
      });
      const { state } = await roleOf("QUERY_TRANSLATOR");
      expect(state.lastError).toMatch(/503|TRANSLATION|MODEL/u);
      expect(Date.parse(state.lastFailedAt)).toBeGreaterThanOrEqual(
        Date.parse(state.lastOkAt),
      );
    } finally {
      off = false;
    }
  });

  it("gets the documents approved without it when somebody asks", async () => {
    await db.pool.query(
      `update ingest_jobs set stage_outputs=jsonb_set(stage_outputs,
         '{compilation,pageReading}','{"status":"NOT_CONFIGURED","pages":[]}')
        where vault_id=$1`,
      [vaultId],
    );
    await db.pool.query(
      `update reviews set impact_manifest=impact_manifest #- '{compilation,pageReading}'
         || '{}'::jsonb where vault_id=$1`,
      [vaultId],
    );
    await db.pool.query(
      `update reviews set impact_manifest=jsonb_set(impact_manifest,
         '{compilation,pageReading}','{"status":"NOT_CONFIGURED","pages":[]}')
        where vault_id=$1`,
      [vaultId],
    );
    expect((await roleOf("IMAGE_READER")).state.without).toBe(1);
    const again = await callApi(
      app,
      owner,
      "POST",
      `/v1/spaces/${spaceId}/model-roles/IMAGE_READER/read-again`,
    );
    expect(again.status, JSON.stringify(again.body)).toBe(202);
    expect(again.body).toEqual({ asked: 1 });
  });
});
