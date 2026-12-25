import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { GitKnowledgeStore, repositoryPublicationKey } from "@akp/git-store";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import { DurableEventWorker } from "../../worker/src/event-worker.js";
import { createIndexEventHandlers } from "../../worker/src/event-handlers.js";
import { personWebSessionHeaders } from "./support/person-web-session.js";

/**
 * Every vault publishes into the one managed repository. When two vaults
 * publish before the worker runs, each vault must be projected (the newest
 * commit may be the other vault's) and must receive only its own files: a
 * restricted vault's document never becomes part of a team vault, whichever
 * vault published last.
 */

const spaceId = "00000000-0000-0000-0000-000000000003";
const teamVaultId = randomUUID();
const restrictedVaultId = randomUUID();
const personId = randomUUID();
const securityId = randomUUID();
const reviewerId = randomUUID();
const suffix = teamVaultId.slice(0, 8);
const consumerName = `multi-vault-${suffix}`;
const tokens = {
  person: `multi-vault-person-${randomUUID()}`,
  security: `multi-vault-security-${randomUUID()}`,
  reviewer: `multi-vault-reviewer-${randomUUID()}`,
};
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const page = (title: string, body: string) =>
  `---\ntype: concept\nstatus: accepted\nknowledge_layer: project\n---\n# ${title}\n\n${body}\n`;
const teamFirst = `knowledge/team/retry-budget-${suffix}.md`;
const teamSecond = `knowledge/team/receiver-timeouts-${suffix}.md`;
const restrictedFirst = `knowledge/restricted/incident-${suffix}.md`;
const restrictedSecond = `knowledge/restricted/payout-rule-${suffix}.md`;

let app: FastifyInstance;
let db: Postgres;
let fixtureRoot: string;
let managedRepository: string;
const previous = {
  managedRepository: process.env.AKP_MANAGED_REPO,
  vectorEnabled: process.env.AKP_VECTOR_ENABLED,
  embeddingProvider: process.env.AKP_EMBEDDING_PROVIDER,
};

async function publish(
  token: string,
  vaultId: string,
  changePath: string,
  content: string,
): Promise<void> {
  const proposal = await app.inject({
    method: "POST",
    url: "/v1/proposals",
    headers: { authorization: `Bearer ${token}` },
    payload: {
      spaceId,
      vaultId,
      summary: `Publish ${changePath}`,
      changes: [{ path: changePath, content, reason: "multi-vault test" }],
    },
  });
  expect(proposal.statusCode, proposal.body).toBe(201);
  const approval = await app.inject({
    method: "POST",
    url: `/v1/reviews/${(proposal.json() as { reviewId: string }).reviewId}/decision`,
    // A person decides reviews in a Web session, not with an API token.
    headers: await personWebSessionHeaders(app, {
      authorization: `Bearer ${tokens.reviewer}`,
    }),
    payload: { decision: "APPROVE", reason: "multi-vault test" },
  });
  expect(approval.statusCode, approval.body).toBe(200);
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

async function documentsByVault(): Promise<Record<string, string[]>> {
  const result = await db.pool.query<{ vault_id: string; path: string }>(
    `select vault_id::text vault_id, path from knowledge_documents
      where vault_id = any($1::uuid[]) and lifecycle <> 'DELETED_TOMBSTONE'
      order by path`,
    [[teamVaultId, restrictedVaultId]],
  );
  const byVault: Record<string, string[]> = {
    [teamVaultId]: [],
    [restrictedVaultId]: [],
  };
  for (const row of result.rows) byVault[row.vault_id]!.push(row.path);
  return byVault;
}

async function teamSearch(query: string) {
  const response = await app.inject({
    method: "POST",
    url: "/v1/search",
    headers: { authorization: `Bearer ${tokens.person}` },
    payload: { spaceId, vaultId: teamVaultId, query, limit: 10 },
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as {
    hits: Array<{ document: { path: string } }>;
    exploratoryHits?: Array<{ document: { path: string } }>;
    warnings: string[];
  };
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL)
    throw new Error("DATABASE_URL is required for integration tests.");
  process.env.NODE_ENV = "test";
  fixtureRoot = await mkdtemp(path.join(tmpdir(), "akp-multi-vault-"));
  managedRepository = path.join(fixtureRoot, "managed");
  process.env.AKP_MANAGED_REPO = managedRepository;
  delete process.env.AKP_EMBEDDING_PROVIDER;
  process.env.AKP_VECTOR_ENABLED = "false";
  db = new Postgres(process.env.DATABASE_URL);
  for (const [id, name, visibility] of [
    [teamVaultId, "Delivery team", "TEAM"],
    [restrictedVaultId, "Payments security", "PRIVATE"],
  ] as const)
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,vault_key,local_path,visibility,enabled)
       values($1,$2,$3,$4,false,'multi-vault:r0',$5,$3,$6,true)`,
      [
        id,
        spaceId,
        path.join(fixtureRoot, id),
        name,
        `multi-vault-${id.slice(0, 8)}`,
        visibility,
      ],
    );
  await db.pool.query(
    `insert into users(id,email,display_name) values ($1,$2,'Team Person'),($3,$4,'Security Person'),($5,$6,'Reviewer')`,
    [
      personId,
      `${personId}@example.test`,
      securityId,
      `${securityId}@example.test`,
      reviewerId,
      `${reviewerId}@example.test`,
    ],
  );
  await db.pool.query(
    `insert into memberships(user_id,space_id,role,path_prefix) values ($1,$4,'CONTRIBUTOR',null),($2,$4,'CONTRIBUTOR',null),($3,$4,'REVIEWER',null)`,
    [personId, securityId, reviewerId, spaceId],
  );
  const write = ["knowledge:read", "knowledge:propose", "source:read"];
  const review = ["knowledge:read", "knowledge:review", "source:read"];
  for (const [userId, vaultId, role, permissions] of [
    [personId, teamVaultId, "CONTRIBUTOR", write],
    [securityId, restrictedVaultId, "CONTRIBUTOR", write],
    [reviewerId, teamVaultId, "REVIEWER", review],
    [reviewerId, restrictedVaultId, "REVIEWER", review],
  ] as const)
    await grantVaultMembership(db, {
      userId,
      vaultId,
      role,
      pathPrefix: null,
      permissions: [...permissions],
    });
  for (const [userId, token, permissions] of [
    [personId, tokens.person, write],
    [securityId, tokens.security, write],
    [reviewerId, tokens.reviewer, review],
  ] as const)
    await db.pool.query(
      `insert into api_tokens(user_id,token_hash,label,scopes) values($1,$2,'multi-vault',$3::jsonb)`,
      [
        userId,
        hash(token),
        JSON.stringify({
          spaces: [{ spaceId, pathPrefix: null, permissions }],
        }),
      ],
    );
  const worker = new DurableEventWorker(db, {
    consumerName,
    workerId: "multi-vault-register",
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
    await db.pool.query(
      "update vaults set enabled=false where id = any($1::uuid[])",
      [[teamVaultId, restrictedVaultId]],
    );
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

describe("publication into one managed repository from several vaults", () => {
  it("projects each vault, with only its own files, whichever vault published last", async () => {
    // Round 1: the restricted vault publishes last, so the newest commit
    // and the only current event belong to it.
    await publish(
      tokens.person,
      teamVaultId,
      teamFirst,
      page("Retry budget", "Deliveries are retried at most five times."),
    );
    await publish(
      tokens.security,
      restrictedVaultId,
      restrictedFirst,
      page(
        "Payout incident",
        "Receiver payouts-eu-7 was knocked over by delivery retries.",
      ),
    );
    await drain("multi-vault-round-1");
    let byVault = await documentsByVault();
    expect(byVault[teamVaultId]).toEqual([`managed/${teamFirst}`]);
    expect(byVault[restrictedVaultId]).toEqual([`managed/${restrictedFirst}`]);

    // Round 2: now the team vault publishes last, after another restricted
    // file, so the team vault's catch-up diff contains that file.
    await publish(
      tokens.security,
      restrictedVaultId,
      restrictedSecond,
      page(
        "Payout retry rule",
        "Payments receivers are retried at most twice during deliveries.",
      ),
    );
    await publish(
      tokens.person,
      teamVaultId,
      teamSecond,
      page(
        "Receiver timeouts",
        "Each delivery request times out after ten seconds.",
      ),
    );
    await drain("multi-vault-round-2");
    byVault = await documentsByVault();
    expect(byVault[teamVaultId]).toEqual([
      `managed/${teamSecond}`,
      `managed/${teamFirst}`,
    ]);
    expect(byVault[restrictedVaultId]).toEqual([
      `managed/${restrictedFirst}`,
      `managed/${restrictedSecond}`,
    ]);

    const result = await teamSearch("deliveries retried retries payouts");
    const paths = [...result.hits, ...(result.exploratoryHits ?? [])].map(
      (hit) => hit.document.path,
    );
    expect(paths).toContain(`managed/${teamFirst}`);
    expect(paths.some((value) => value.includes("restricted"))).toBe(false);
    expect(result.warnings.join(",")).not.toContain("INDEX_REVISION_MISMATCH");
  }, 120_000);
});
