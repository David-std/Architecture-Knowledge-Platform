import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { GitKnowledgeStore, repositoryPublicationKey } from "@akp/git-store";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import { DurableEventWorker } from "../../worker/src/event-worker.js";
import { createIndexEventHandlers } from "../../worker/src/event-handlers.js";
import type { AnswerWriterProvider } from "../src/answer-writer-ollama.js";
import { personWebSessionHeaders } from "./support/person-web-session.js";

/**
 * As-of search (ADR 0007, phase 1): after a document changes and another is
 * added, a search at the earlier revision returns the earlier text with that
 * revision's citation and leaves out the document added later.
 */

const spaceId = "00000000-0000-0000-0000-000000000003";
const personId = randomUUID();
const reviewerId = randomUUID();
const vaultId = randomUUID();
const personToken = `as-of-person-${randomUUID()}`;
const reviewerToken = `as-of-reviewer-${randomUUID()}`;
const suffix = vaultId.slice(0, 8);
const consumerName = `as-of-${suffix}`;
const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const personHeaders = { authorization: `Bearer ${personToken}` };

const budgetPath = `knowledge/retry-budget-${suffix}.md`;
const restrictedPath = `knowledge/restricted/escape-hatch-${suffix}.md`;
const revivedPath = `knowledge/open/revived-rule-${suffix}.md`;
const scopedId = randomUUID();
const scopedToken = `as-of-scoped-${randomUUID()}`;
const scopedHeaders = { authorization: `Bearer ${scopedToken}` };
const fallbackPath = `knowledge/carrier-fallback-${suffix}.md`;
const page = (title: string, body: string) =>
  `---\ntype: rule\nstatus: proposed\nknowledge_layer: project\n---\n# ${title}\n\n${body}\n`;

let app: FastifyInstance;
let db: Postgres;
let fixtureRoot: string;
let managedRepository: string;
let firstRevision = "";
let writerPrompts: string[] = [];
const writer: AnswerWriterProvider = {
  id: "as-of-writer",
  model: "as-of-model",
  modelDigestSha256: createHash("sha256").update("as-of-model").digest("hex"),
  codeCommitSha: "c".repeat(40),
  generate: async (bytes: Uint8Array) => {
    const request = JSON.parse(Buffer.from(bytes).toString("utf8")) as {
      messages: { content: string }[];
    };
    const prompt = request.messages[1]!.content;
    writerPrompts.push(prompt);
    const content = JSON.stringify({
      statements: [
        {
          text: prompt.includes("three times")
            ? "Deliveries retried at most three times."
            : "Deliveries retried at most five times.",
          citationId: "SECTION1",
        },
      ],
      abstained: false,
    });
    return new TextEncoder().encode(
      JSON.stringify({
        model: "as-of-model",
        message: { role: "assistant", content },
        done: true,
        done_reason: "stop",
        prompt_eval_count: 10,
        eval_count: 5,
      }),
    );
  },
};
let between = "";
const previous = {
  managedRepository: process.env.AKP_MANAGED_REPO,
  vectorEnabled: process.env.AKP_VECTOR_ENABLED,
  embeddingProvider: process.env.AKP_EMBEDDING_PROVIDER,
};

async function publish(changePath: string, content: string): Promise<string> {
  const proposal = await app.inject({
    method: "POST",
    url: "/v1/proposals",
    headers: personHeaders,
    payload: {
      spaceId,
      vaultId,
      summary: `Publish ${changePath}`,
      changes: [{ path: changePath, content, reason: "as-of test" }],
    },
  });
  expect(proposal.statusCode, proposal.body).toBe(201);
  const approval = await app.inject({
    method: "POST",
    url: `/v1/reviews/${(proposal.json() as { reviewId: string }).reviewId}/decision`,
    headers: await personWebSessionHeaders(app, {
      authorization: `Bearer ${reviewerToken}`,
    }),
    payload: { decision: "APPROVE", reason: "as-of test" },
  });
  expect(approval.statusCode, approval.body).toBe(200);
  return (approval.json() as { mergedCommit: string }).mergedCommit;
}

async function drain(workerId: string): Promise<void> {
  await new DurableEventWorker(db, {
    consumerName,
    workerId,
    listenNotify: false,
    handlers: createIndexEventHandlers(
      db,
      new GitKnowledgeStore(managedRepository),
    ),
  }).run({ drain: true });
}

async function search(query: string, asOf?: string) {
  const response = await app.inject({
    method: "POST",
    url: "/v1/search",
    headers: personHeaders,
    payload: {
      spaceId,
      vaultId,
      query,
      limit: 5,
      ...(asOf ? { asOf } : {}),
    },
  });
  return response;
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL)
    throw new Error("DATABASE_URL is required for integration tests.");
  process.env.NODE_ENV = "test";
  fixtureRoot = await mkdtemp(path.join(tmpdir(), "akp-as-of-"));
  managedRepository = path.join(fixtureRoot, "managed");
  process.env.AKP_MANAGED_REPO = managedRepository;
  delete process.env.AKP_EMBEDDING_PROVIDER;
  process.env.AKP_VECTOR_ENABLED = "false";
  db = new Postgres(process.env.DATABASE_URL);
  await db.pool.query(
    `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,vault_key,local_path,visibility,enabled)
     values($1,$2,$3,'As-of vault',false,'as-of:r0',$4,$3,'TEAM',true)`,
    [vaultId, spaceId, path.join(fixtureRoot, "vault"), `as-of-${suffix}`],
  );
  await db.pool.query(
    `insert into users(id,email,display_name) values ($1,$2,'As-of Person'),($3,$4,'As-of Reviewer')`,
    [
      personId,
      `${personId}@example.test`,
      reviewerId,
      `${reviewerId}@example.test`,
    ],
  );
  await db.pool.query(
    `insert into memberships(user_id,space_id,role,path_prefix) values ($1,$3,'CONTRIBUTOR',null),($2,$3,'REVIEWER',null)`,
    [personId, reviewerId, spaceId],
  );
  await grantVaultMembership(db, {
    userId: personId,
    vaultId,
    role: "CONTRIBUTOR",
    pathPrefix: null,
    permissions: ["knowledge:read", "knowledge:propose", "source:read"],
  });
  await grantVaultMembership(db, {
    userId: reviewerId,
    vaultId,
    role: "REVIEWER",
    pathPrefix: null,
    permissions: ["knowledge:read", "knowledge:review", "source:read"],
  });
  await db.pool.query(
    `insert into users(id,email,display_name) values ($1,$2,'As-of Scoped')`,
    [scopedId, `${scopedId}@example.test`],
  );
  await db.pool.query(
    `insert into memberships(user_id,space_id,role,path_prefix) values ($1,$2,'CONTRIBUTOR',null)`,
    [scopedId, spaceId],
  );
  await grantVaultMembership(db, {
    userId: scopedId,
    vaultId,
    role: "CONTRIBUTOR",
    pathPrefix: "managed/knowledge/open",
    permissions: ["knowledge:read"],
  });
  await db.pool.query(
    `insert into api_tokens(user_id,token_hash,label,scopes) values($1,$2,'as-of scoped',$3::jsonb)`,
    [
      scopedId,
      tokenHash(scopedToken),
      JSON.stringify({
        spaces: [
          { spaceId, pathPrefix: null, permissions: ["knowledge:read"] },
        ],
      }),
    ],
  );
  for (const [userId, token, permissions] of [
    [
      personId,
      personToken,
      ["knowledge:read", "knowledge:propose", "source:read"],
    ],
    [
      reviewerId,
      reviewerToken,
      ["knowledge:read", "knowledge:review", "source:read"],
    ],
  ] as const)
    await db.pool.query(
      `insert into api_tokens(user_id,token_hash,label,scopes) values($1,$2,'as-of',$3::jsonb)`,
      [
        userId,
        tokenHash(token),
        JSON.stringify({
          spaces: [{ spaceId, pathPrefix: null, permissions }],
        }),
      ],
    );
  const worker = new DurableEventWorker(db, {
    consumerName,
    workerId: "as-of-register",
    listenNotify: false,
    handlers: createIndexEventHandlers(
      db,
      new GitKnowledgeStore(managedRepository),
    ),
  });
  await worker.register();
  await db.pool.query(
    "update event_deliveries set status='SUCCEEDED',completed_at=now() where consumer_name=$1",
    [consumerName],
  );
  const module = await import("../src/server.js");
  app = module.buildServer({ answerWriterProvider: writer });

  await publish(
    restrictedPath,
    page(
      "Escape hatch",
      "Operators may force a delivery to retry at most seven times through the escape hatch.",
    ),
  );
  await publish(
    revivedPath,
    page(
      "Mirror delivery rule",
      "Mirrored deliveries replay through the standby relay.",
    ).replace("status: proposed", "status: superseded"),
  );
  // Revision 1: the budget allows three attempts.
  firstRevision = await publish(
    budgetPath,
    page(
      "Outbound webhook retry budget",
      "Outbound webhook deliveries retry at most three times before they are parked.",
    ),
  );
  await drain("as-of-first");
  // Git commit times have one-second resolution.
  await delay(1_200);
  between = new Date().toISOString();
  await delay(1_200);
  // Later: the budget changes and a new document appears.
  await publish(
    budgetPath,
    page(
      "Outbound webhook retry budget",
      "Outbound webhook deliveries retry at most five times before they are parked.",
    ),
  );
  await publish(
    restrictedPath,
    page(
      "Escape hatch",
      "Operators may force a delivery to retry at most nine times through the escape hatch.",
    ),
  );
  await publish(
    revivedPath,
    page(
      "Mirror delivery rule",
      "Mirrored deliveries replay through the standby relay.",
    ),
  );
  await publish(
    fallbackPath,
    page(
      "Carrier fallback",
      "Webhook deliveries that keep failing retry through the carrier fallback queue.",
    ),
  );
  await drain("as-of-second");
  // Seven publications through a signed-in reviewer and two index drains.
}, 120_000);

afterAll(async () => {
  if (app) await app.close();
  if (db) {
    await db.pool.query(
      "update event_consumers set enabled=false where consumer_name=$1",
      [consumerName],
    );
    await db.pool.query(
      "delete from repository_publication_locks where repository_key=$1",
      [repositoryPublicationKey(managedRepository)],
    );
    await db.pool.query("update vaults set enabled=false where id=$1", [
      vaultId,
    ]);
    await db.close();
  }
  for (const [key, value] of [
    ["AKP_MANAGED_REPO", previous.managedRepository],
    ["AKP_VECTOR_ENABLED", previous.vectorEnabled],
    ["AKP_EMBEDDING_PROVIDER", previous.embeddingProvider],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
});

type SearchBody = {
  hits: Array<{
    excerpt: string;
    revision: string;
    citations: string[];
    document: { path: string };
  }>;
  exploratoryHits: Array<{ document: { path: string } }>;
  asOf?: { requested: string; revision: string; committedAt: string };
  warnings: string[];
};

describe("as-of search", () => {
  it("returns the current text without asOf", async () => {
    const response = await search("webhook deliveries retry at most");
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as SearchBody;
    expect(body.asOf).toBeUndefined();
    const texts = body.hits.map((hit) => hit.excerpt).join("\n");
    expect(texts).toContain("five times");
    expect(texts).not.toContain("three times");
  });

  it("returns the text as it stood at an earlier time, citing that revision", async () => {
    const response = await search("webhook deliveries retry at most", between);
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as SearchBody;
    expect(body.asOf).toMatchObject({
      requested: between,
      revision: firstRevision,
    });
    expect(body.warnings).toContain("AS_OF_MANAGED_KNOWLEDGE_ONLY");
    const budget = body.hits.find(
      (hit) => hit.document.path === `managed/${budgetPath}`,
    );
    expect(budget, response.body).toBeDefined();
    expect(budget!.excerpt).toContain("three times");
    expect(budget!.revision).toBe(firstRevision);
    expect(budget!.citations).toEqual([
      `managed/${budgetPath}@${firstRevision}`,
    ]);
    const all = [...body.hits, ...body.exploratoryHits].map(
      (hit) => hit.document.path,
    );
    expect(all).not.toContain(`managed/${fallbackPath}`);
    expect(JSON.stringify(body.hits)).not.toContain("five times");
  });

  it("accepts a managed commit as the as-of point", async () => {
    const response = await search(
      "webhook deliveries retry at most",
      firstRevision,
    );
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as SearchBody;
    expect(body.asOf?.revision).toBe(firstRevision);
    expect(body.hits.map((hit) => hit.excerpt).join("\n")).toContain(
      "three times",
    );
  });

  it("refuses a time before the first managed revision", async () => {
    const response = await search("webhook", "2000-01-01T00:00:00Z");
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: "AS_OF_BEFORE_FIRST_REVISION",
    });
  });

  it("answers from the text at the revision and cites it", async () => {
    const ask = (asOf?: string) =>
      app.inject({
        method: "POST",
        url: "/v1/answer",
        headers: personHeaders,
        payload: {
          spaceId,
          vaultId,
          language: "en",
          query: "How many times are outbound webhook deliveries retried?",
          ...(asOf ? { asOf } : {}),
        },
      });
    writerPrompts = [];
    const then = await ask(between);
    expect(then.statusCode, then.body).toBe(200);
    const thenBody = then.json() as {
      status: string;
      asOf?: { revision: string };
      claims: Array<{ citation: { path: string; revision: string } }>;
    };
    expect(thenBody.status, then.body).toBe("ANSWERED");
    expect(thenBody.asOf?.revision).toBe(firstRevision);
    expect(writerPrompts.join("\n")).toContain("three times");
    expect(writerPrompts.join("\n")).not.toContain("five times");
    expect(thenBody.claims[0]!.citation).toMatchObject({
      revision: firstRevision,
    });

    writerPrompts = [];
    const now = await ask();
    expect(now.statusCode, now.body).toBe(200);
    expect(writerPrompts.join("\n")).toContain("five times");
    const nowBody = now.json() as {
      asOf?: unknown;
      claims: Array<{ citation: { revision: string } }>;
    };
    expect(nowBody.asOf).toBeUndefined();
    expect(nowBody.claims[0]!.citation.revision).not.toBe(firstRevision);
  });

  it("builds a context packet from the text at the revision", async () => {
    const context = (payload: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: "/v1/context",
        headers: personHeaders,
        payload: {
          spaceId,
          vaultId,
          query: "webhook deliveries retry at most",
          ...payload,
        },
      });
    const then = await context({ asOf: between });
    expect(then.statusCode, then.body).toBe(200);
    const packet = then.json() as {
      identity?: { corpusRevision: string };
      corpusRevision?: string;
    };
    expect(packet.identity?.corpusRevision ?? packet.corpusRevision).toBe(
      `as-of:managed:${firstRevision}`,
    );
    expect(then.body).toContain("three times");
    expect(then.body).not.toContain("five times");
    expect(then.body).not.toContain(fallbackPath);

    const planned = await context({ asOf: between, reasoningMode: "PLAN" });
    expect(planned.statusCode).toBe(400);
    expect(planned.json()).toMatchObject({ code: "AS_OF_PLAN_UNSUPPORTED" });
  });

  it("never returns history the caller cannot read now (S2.11)", async () => {
    const scopedSearch = (asOf?: string) =>
      app.inject({
        method: "POST",
        url: "/v1/search",
        headers: scopedHeaders,
        payload: {
          spaceId,
          vaultId,
          query: "force a delivery to retry escape hatch",
          limit: 5,
          ...(asOf ? { asOf } : {}),
        },
      });
    for (const asOf of [undefined, between]) {
      const response = await scopedSearch(asOf);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).not.toContain("escape hatch");
      expect(response.body).not.toContain(restrictedPath);
    }
    // The scoped caller does read its own folder, so the denial is the scope.
    const own = await app.inject({
      method: "POST",
      url: "/v1/search",
      headers: scopedHeaders,
      payload: {
        spaceId,
        vaultId,
        query: "mirrored deliveries standby relay",
        limit: 5,
      },
    });
    expect(own.statusCode, own.body).toBe(200);
    expect(own.body).toContain(revivedPath);
    // The person who can read it sees the text as it stood.
    const person = await search(
      "force a delivery to retry escape hatch",
      between,
    );
    expect(person.body).toContain("seven times");
    expect(person.body).not.toContain("nine times");
  });

  it("leaves out a document that was superseded at the revision (S2.11)", async () => {
    const now = await search("mirrored deliveries standby relay");
    expect(now.body).toContain(revivedPath);
    const then = await search("mirrored deliveries standby relay", between);
    expect(then.statusCode, then.body).toBe(200);
    const body = then.json() as SearchBody;
    expect(body.hits.map((hit) => hit.document.path)).not.toContain(
      `managed/${revivedPath}`,
    );
  });

  it("returns a managed document as it stood at an earlier revision", async () => {
    const id = (
      await db.pool.query<{ id: string }>(
        "select id from knowledge_documents where vault_id=$1 and path=$2",
        [vaultId, `managed/${budgetPath}`],
      )
    ).rows[0]!.id;
    const then = await app.inject({
      method: "GET",
      url: `/v1/documents/${id}?revision=${firstRevision}`,
      headers: personHeaders,
    });
    expect(then.statusCode, then.body).toBe(200);
    expect(then.json()).toMatchObject({ revision: firstRevision });
    expect(then.json().body).toContain("three times");
    expect(then.json().current_revision).not.toBe(firstRevision);
    const scoped = await app.inject({
      method: "GET",
      url: `/v1/documents/${id}?revision=${firstRevision}`,
      headers: scopedHeaders,
    });
    expect(scoped.statusCode).toBe(404);
    const invalid = await app.inject({
      method: "GET",
      url: `/v1/documents/${id}?revision=main`,
      headers: personHeaders,
    });
    expect(invalid.statusCode).toBe(400);
  });

  it("says when an active vector index is switched off by configuration", async () => {
    await db.pool.query(
      `insert into embedding_generations(
         space_id,vault_id,corpus_revision,provider,model,model_revision,dimensions,
         normalization,input_strategy,configuration_version,runtime,configuration_hash,status)
       values($1,$2,'as-of-test','test','m','1',2,'l2','body-v1','1','test',repeat('a',64),'ACTIVE')`,
      [spaceId, vaultId],
    );
    try {
      const response = await search("webhook deliveries retry at most");
      expect(response.json().warnings).toContain(
        "VECTOR_CHANNEL_DISABLED_BY_CONFIGURATION",
      );
    } finally {
      await db.pool.query(
        "delete from embedding_generations where vault_id=$1 and corpus_revision='as-of-test'",
        [vaultId],
      );
    }
  });
});
