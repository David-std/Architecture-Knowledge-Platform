import { randomUUID } from "node:crypto";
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

let db: Postgres;
let app: FastifyInstance;
let owner: ConsoleSession;
let scope: { spaceId: string; vaultId: string };
let documentId: string;

const call = (
  method: "GET" | "POST" | "DELETE",
  url: string,
  body?: object,
  who = owner,
) => callApi(app, who, method, url, body);
const base = () => new URLSearchParams(scope).toString();

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  db = new Postgres(process.env.DATABASE_URL!);
  const { buildServer } = await import("../src/server.js");
  app = buildServer();
  const email = `eva-${run}@example.test`;
  const id = await createAccount(db, { email, name: "eva", password });
  owner = await signInAtConsole(app, { email, password });
  await db.pool.query(
    `insert into organization_memberships(organization_id,user_id,role)
     select id,$1,'OWNER' from organizations where slug='local'`,
    [id],
  );
  const { organization } = (
    await call("POST", "/v1/organizations", { name: `Measured ${run}` })
  ).body;
  const spaceId = (
    await call("POST", `/v1/organizations/${organization.id}/spaces`, {
      name: "Course",
    })
  ).body.space.id;
  const vaultId = (
    await call("POST", `/v1/spaces/${spaceId}/bases`, { name: `Notes ${run}` })
  ).body.base.id;
  scope = { spaceId, vaultId };
  const document = await db.pool.query<{ id: string }>(
    `insert into knowledge_documents(
       space_id,vault_id,path,external_id,title,type,lifecycle,trust_tier,
       current_revision,body_cache,frontmatter,aliases,layer,content_hash,
       token_estimate,raw_links)
     values($1,$2,'rules/retries.md',$3,'Retries','rule','ACTIVE',
            'HUMAN_REVIEWED',$4,'Retries are spread with random jitter.',
            '{}'::jsonb,'{}','rules',$5,10,'[]'::jsonb) returning id`,
    [spaceId, vaultId, `DOC-${run}`, "b".repeat(40), "c".repeat(64)],
  );
  documentId = document.rows[0]!.id;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.pool.end().catch(() => undefined);
});

describe("the questions a team measures its base with", () => {
  it("keeps them with the document that has to come out", async () => {
    const added = await call("POST", "/v1/evals/questions", {
      ...scope,
      query: "How are retries spread?",
      documentId,
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const { questions } = (await call("GET", `/v1/evals/questions?${base()}`))
      .body;
    expect(questions).toEqual([
      {
        id: added.body.id,
        query: "How are retries spread?",
        documentId,
        documentTitle: "Retries",
      },
    ]);
  });

  it("evaluates with them alone, through the search people use", async () => {
    const done = await call("POST", "/v1/evals/run", scope);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const { runs } = (await call("GET", `/v1/evals?vaultId=${scope.vaultId}`))
      .body;
    const made = runs.find(
      ({ metrics }: { metrics: { cases?: number } }) => metrics.cases,
    );
    expect(made.metrics.cases).toBe(1);
    expect(made.metrics.results[0].query).toBe("How are retries spread?");
  });

  it("refuses a document of another base and whoever may not evaluate", async () => {
    const foreign = await call("POST", "/v1/evals/questions", {
      ...scope,
      query: "How are retries spread?",
      documentId: randomUUID(),
    });
    expect(foreign.body.code).toBe("DOCUMENT_NOT_FOUND");
    const email = `otro-${run}@example.test`;
    await createAccount(db, { email, name: "otro", password });
    const other = await signInAtConsole(app, { email, password });
    const seen = await call(
      "GET",
      `/v1/evals/questions?${base()}`,
      undefined,
      other,
    );
    expect(seen.status).toBe(403);
  });

  it("stops asking the ones that are taken out", async () => {
    const [question] = (await call("GET", `/v1/evals/questions?${base()}`)).body
      .questions;
    const remove = () =>
      call("DELETE", `/v1/evals/questions/${question.id}?${base()}`);
    expect((await remove()).status).toBe(200);
    expect((await remove()).status).toBe(404);
    expect(
      (await call("GET", `/v1/evals/questions?${base()}`)).body.questions,
    ).toEqual([]);
  });
});
