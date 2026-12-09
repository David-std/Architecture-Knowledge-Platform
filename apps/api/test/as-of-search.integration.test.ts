import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { GitKnowledgeStore } from "@akp/git-store";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import { DurableEventWorker } from "../../worker/src/event-worker.js";
import { createIndexEventHandlers } from "../../worker/src/event-handlers.js";
import { repositoryPublicationKey } from "../src/projections.js";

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
const fallbackPath = `knowledge/carrier-fallback-${suffix}.md`;
const page = (title: string, body: string) =>
  `---\ntype: rule\nstatus: proposed\nknowledge_layer: project\n---\n# ${title}\n\n${body}\n`;

let app: FastifyInstance;
let db: Postgres;
let fixtureRoot: string;
let managedRepository: string;
let firstRevision = "";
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
    headers: { authorization: `Bearer ${reviewerToken}` },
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
  app = module.buildServer();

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
    fallbackPath,
    page(
      "Carrier fallback",
      "Webhook deliveries that keep failing retry through the carrier fallback queue.",
    ),
  );
  await drain("as-of-second");
});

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
});
