import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { GitKnowledgeStore } from "@akp/git-store";
import {
  Postgres,
  acknowledgeEventDelivery,
  claimNextEventDelivery,
  grantVaultMembership,
} from "@akp/postgres";
import { DurableEventWorker } from "../../worker/src/event-worker.js";
import { createIndexEventHandlers } from "../../worker/src/event-handlers.js";
import { repositoryPublicationKey } from "@akp/git-store";
import { personWebSessionHeaders } from "./support/person-web-session.js";

/**
 * One task carried through the whole collaborative chain: a person links a
 * ticket, two agent processes share the work through a claim and a structured
 * handoff, a person approves the promotion, the managed Git repository
 * receives the document, the worker indexes it, and the next session finds it.
 */

const spaceId = "00000000-0000-0000-0000-000000000003";
const personId = randomUUID();
const reviewerId = randomUUID();
const outsiderId = randomUUID();
const vaultId = randomUUID();
const personToken = `collab-journey-person-${randomUUID()}`;
const reviewerToken = `collab-journey-reviewer-${randomUUID()}`;
const outsiderToken = `collab-journey-outsider-${randomUUID()}`;
const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const personHeaders = { authorization: `Bearer ${personToken}` };
const reviewerHeaders = { authorization: `Bearer ${reviewerToken}` };
const consumerName = `collab-journey-${randomUUID()}`;
const suffix = vaultId.slice(0, 8);

const AGENT_ACTIONS = [
  "workspace:read",
  "workspace:claim",
  "workspace:handoff",
  "workspace:event:append",
  "knowledge:read",
  "knowledge:propose",
];

const seededPath = `knowledge/webhook-retry-budget-${suffix}.md`;
const seededContent =
  "---\ntype: claim\nstatus: proposed\nknowledge_layer: project\n---\n# Outbound webhook retry budget\n\nOutbound webhook deliveries retry at most five times with exponential backoff. A delivery that exhausts its retry budget is parked for an operator instead of being retried forever, so one failing receiver cannot starve the delivery queue.\n";

let app: FastifyInstance;
let db: Postgres;
let fixtureRoot: string;
let managedRepository: string;
const previousEnvironment = {
  managedRepository: process.env.AKP_MANAGED_REPO,
  embeddingProvider: process.env.AKP_EMBEDDING_PROVIDER,
  vectorEnabled: process.env.AKP_VECTOR_ENABLED,
};

async function insertToken(
  userId: string,
  token: string,
  label: string,
  permissions: string[],
): Promise<void> {
  await db.pool.query(
    `insert into api_tokens(user_id,token_hash,label,scopes)
     values($1,$2,$3,$4::jsonb)`,
    [
      userId,
      tokenHash(token),
      label,
      JSON.stringify({
        spaces: [{ spaceId, pathPrefix: null, permissions }],
      }),
    ],
  );
}

function indexWorker(workerId: string): DurableEventWorker {
  return new DurableEventWorker(db, {
    consumerName,
    workerId,
    listenNotify: false,
    handlers: createIndexEventHandlers(
      db,
      new GitKnowledgeStore(managedRepository),
    ),
  });
}

/** Run a fresh worker until no delivery for this consumer is claimable. */
async function drainWorker(workerId: string): Promise<void> {
  await indexWorker(workerId).run({ drain: true });
}

async function publishByPerson(
  summary: string,
  changePath: string,
  content: string,
): Promise<{ reviewId: string; mergedCommit: string }> {
  const proposal = await app.inject({
    method: "POST",
    url: "/v1/proposals",
    headers: personHeaders,
    payload: {
      spaceId,
      vaultId,
      summary,
      changes: [{ path: changePath, content, reason: summary }],
    },
  });
  expect(proposal.statusCode, proposal.body).toBe(201);
  const reviewId = (proposal.json() as { reviewId: string }).reviewId;
  const approval = await app.inject({
    method: "POST",
    url: `/v1/reviews/${reviewId}/decision`,
    headers: await personWebSessionHeaders(app, reviewerHeaders),
    payload: { decision: "APPROVE", reason: summary },
  });
  expect(approval.statusCode, approval.body).toBe(200);
  const approved = approval.json() as { status: string; mergedCommit: string };
  expect(approved.status).toBe("APPROVED");
  return { reviewId, mergedCommit: approved.mergedCommit };
}

async function createSession(purpose: string): Promise<{
  id: string;
  contextRevisionSetHash: string;
}> {
  const created = await app.inject({
    method: "POST",
    url: "/v1/sessions",
    headers: personHeaders,
    payload: { spaceId, vaultId, purpose, contextBudget: 4096 },
  });
  expect(created.statusCode, created.body).toBe(201);
  return created.json() as { id: string; contextRevisionSetHash: string };
}

async function issueAgent(
  sessionId: string,
  label: string,
): Promise<{ id: string; headers: { authorization: string } }> {
  const issued = await app.inject({
    method: "POST",
    url: `/v1/sessions/${sessionId}/agent-processes`,
    headers: personHeaders,
    payload: { label, durationMinutes: 30, allowedActions: AGENT_ACTIONS },
  });
  expect(issued.statusCode, issued.body).toBe(201);
  const body = issued.json() as {
    token: string;
    principal: { id: string; kind: string; sessionId: string };
  };
  expect(body.principal).toMatchObject({
    kind: "AGENT_PROCESS",
    sessionId,
  });
  return {
    id: body.principal.id,
    headers: { authorization: `Bearer ${body.token}` },
  };
}

async function searchAs(
  headers: { authorization: string },
  query: string,
): Promise<Array<{ document: { path: string }; trust: string }>> {
  const search = await app.inject({
    method: "POST",
    url: "/v1/search",
    headers,
    payload: { spaceId, vaultId, query },
  });
  expect(search.statusCode, search.body).toBe(200);
  return (
    search.json() as {
      hits: Array<{ document: { path: string }; trust: string }>;
    }
  ).hits;
}

async function claimState(sessionId: string, workKey: string) {
  const result = await db.pool.query<{
    owner_id: string;
    owner_principal_id: string;
    fencing_token: string;
    status: string;
    version: string;
  }>(
    `select owner_id,owner_principal_id,fencing_token,status,version
       from workspace_claims
      where session_id=$1 and work_key=$2`,
    [sessionId, workKey],
  );
  return result.rows[0];
}

async function sessionEventTypes(sessionId: string): Promise<string[]> {
  const result = await db.pool.query<{ event_type: string }>(
    "select event_type from workspace_events where session_id=$1 order by id",
    [sessionId],
  );
  return result.rows.map((row) => row.event_type);
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for integration tests.");
  }
  process.env.NODE_ENV = "test";
  fixtureRoot = await mkdtemp(path.join(tmpdir(), "akp-collab-journey-"));
  managedRepository = path.join(fixtureRoot, "managed");
  process.env.AKP_MANAGED_REPO = managedRepository;
  // Lexical indexing only: no embedding model is loaded by this suite.
  delete process.env.AKP_EMBEDDING_PROVIDER;
  process.env.AKP_VECTOR_ENABLED = "false";
  db = new Postgres(process.env.DATABASE_URL);

  await db.pool.query(
    `insert into vaults(
       id,space_id,canonical_path,name,read_only,current_revision,vault_key,
       local_path,visibility,enabled
     ) values($1,$2,$3,$4,false,'collab-journey:r0',$5,$3,'TEAM',true)`,
    [
      vaultId,
      spaceId,
      path.join(fixtureRoot, "vault"),
      "Collaborative journey integration vault",
      `collab-journey-${suffix}`,
    ],
  );
  await db.pool.query(
    `insert into users(id,email,display_name) values
      ($1,$2,'Journey Person'),
      ($3,$4,'Journey Reviewer'),
      ($5,$6,'Journey Outsider')`,
    [
      personId,
      `${personId}@example.test`,
      reviewerId,
      `${reviewerId}@example.test`,
      outsiderId,
      `${outsiderId}@example.test`,
    ],
  );
  await db.pool.query(
    `insert into memberships(user_id,space_id,role,path_prefix) values
      ($1,$4,'CONTRIBUTOR',null),
      ($2,$4,'REVIEWER',null),
      ($3,$4,'CONTRIBUTOR',null)`,
    [personId, reviewerId, outsiderId, spaceId],
  );
  for (const userId of [personId, outsiderId]) {
    await grantVaultMembership(db, {
      userId,
      vaultId,
      role: "CONTRIBUTOR",
      pathPrefix: null,
      permissions: ["knowledge:read", "knowledge:propose", "source:read"],
    });
  }
  await grantVaultMembership(db, {
    userId: reviewerId,
    vaultId,
    role: "REVIEWER",
    pathPrefix: null,
    permissions: ["knowledge:read", "knowledge:review", "source:read"],
  });
  await insertToken(personId, personToken, "journey person", [
    "knowledge:read",
    "knowledge:propose",
    "source:read",
  ]);
  await insertToken(reviewerId, reviewerToken, "journey reviewer", [
    "knowledge:read",
    "knowledge:review",
    "source:read",
  ]);
  await insertToken(outsiderId, outsiderToken, "journey outsider", [
    "knowledge:read",
    "knowledge:propose",
    "source:read",
  ]);

  // A dedicated outbox consumer for this suite. Events written before it
  // existed belong to other suites and are marked consumed; every event this
  // suite writes enters PENDING through the delivery trigger.
  await indexWorker("collab-journey-register").register();
  await db.pool.query(
    `update event_deliveries
        set status='SUCCEEDED',completed_at=now()
      where consumer_name=$1`,
    [consumerName],
  );

  const module = await import("../src/server.js");
  app = module.buildServer();

  // The reviewed knowledge the agents will find: proposed by the person,
  // approved by the reviewer, published to managed Git and indexed by the
  // worker, exactly as any canonical document.
  await publishByPerson(
    "Record the outbound webhook retry budget",
    seededPath,
    seededContent,
  );
  await drainWorker("collab-journey-seed");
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
  if (previousEnvironment.managedRepository === undefined)
    delete process.env.AKP_MANAGED_REPO;
  else process.env.AKP_MANAGED_REPO = previousEnvironment.managedRepository;
  if (previousEnvironment.embeddingProvider === undefined)
    delete process.env.AKP_EMBEDDING_PROVIDER;
  else
    process.env.AKP_EMBEDDING_PROVIDER = previousEnvironment.embeddingProvider;
  if (previousEnvironment.vectorEnabled === undefined)
    delete process.env.AKP_VECTOR_ENABLED;
  else process.env.AKP_VECTOR_ENABLED = previousEnvironment.vectorEnabled;
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
});

describe("collaborative journey", () => {
  it("carries one ticket from two agents' shared work through human review to the next session's bootstrap", async () => {
    // 1. A person opens the session and issues two agent processes.
    const session = await createSession(
      "Make outbound webhook retries safe for slow receivers",
    );
    const sessionId = session.id;
    const agentA = await issueAgent(sessionId, "Journey Agent A");
    const agentB = await issueAgent(sessionId, "Journey Agent B");
    expect(agentA.id).not.toBe(agentB.id);

    // 2. The ticket is linked to the session. Recording external references
    //    is a person's act: an agent principal is refused it.
    const ticketPayload = {
      provider: "github",
      objectType: "issue",
      externalId: `WEBHOOK-${suffix}`,
      title: "Webhook retries overwhelm slow receivers",
      canonicalUrl: `https://example.test/issues/WEBHOOK-${suffix}`,
      workObjectClass: "WORK_ITEM",
    };
    const agentTicket = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/external-refs`,
      headers: agentA.headers,
      payload: ticketPayload,
    });
    expect(agentTicket.statusCode).toBe(403);
    expect(agentTicket.json()).toMatchObject({
      code: "PRINCIPAL_ROUTE_DENIED",
    });
    const ticket = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/external-refs`,
      headers: personHeaders,
      payload: ticketPayload,
    });
    expect(ticket.statusCode, ticket.body).toBe(201);
    const ticketId = (ticket.json() as { id: string }).id;

    // 3. Agent A reads the ticket linked to its session and bootstraps on it.
    const refsForA = await app.inject({
      method: "GET",
      url: `/v1/sessions/${sessionId}/external-refs`,
      headers: agentA.headers,
    });
    expect(refsForA.statusCode, refsForA.body).toBe(200);
    expect((refsForA.json() as { refs: unknown[] }).refs).toEqual([
      expect.objectContaining({
        id: ticketId,
        provider: "github",
        externalId: `WEBHOOK-${suffix}`,
        title: "Webhook retries overwhelm slow receivers",
        workObjectClass: "WORK_ITEM",
      }),
    ]);
    const bootstrapA = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/bootstrap`,
      headers: agentA.headers,
      payload: {
        query: "webhook retry budget",
        intent: "WORKFLOW_EXECUTION",
        objectRefId: ticketId,
      },
    });
    expect(bootstrapA.statusCode, bootstrapA.body).toBe(200);
    expect(bootstrapA.json()).toMatchObject({
      revisionSetHash: session.contextRevisionSetHash,
      authorization: {
        principalId: agentA.id,
        principalKind: "AGENT_PROCESS",
      },
      suggestedActions: expect.arrayContaining(["CLAIM_WORK"]),
    });
    const ticketPacket = await db.pool.query<{ actor_id: string }>(
      `select actor_id from context_packets
        where session_id=$1 and object_ref_id=$2`,
      [sessionId, ticketId],
    );
    expect(ticketPacket.rows).toEqual([{ actor_id: personId }]);

    // 4. Agent A claims the work, bound to the ticket.
    const workKey = `ticket:webhook-${suffix}`;
    const claim = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/claims`,
      headers: agentA.headers,
      payload: { workKey, objectRefId: ticketId, leaseSeconds: 300 },
    });
    expect(claim.statusCode, claim.body).toBe(201);
    const claimBody = claim.json() as { id: string };
    expect(claim.json()).toMatchObject({
      ownerId: personId,
      ownerPrincipalId: agentA.id,
      objectRefId: ticketId,
      workKey,
      fencingToken: 1,
    });

    // 5. Agent A searches the knowledge base and finds the reviewed document.
    const hitsForA = await searchAs(agentA.headers, "webhook retry budget");
    const seededHit = hitsForA.find(
      (hit) => hit.document.path === `managed/${seededPath}`,
    );
    expect(seededHit, JSON.stringify(hitsForA)).toBeDefined();

    // 6. Agent A records a finding that cites what it found.
    const finding = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/events`,
      headers: agentA.headers,
      payload: {
        eventType: "FINDING",
        claimId: claimBody.id,
        fencingToken: 1,
        payload: {
          summary:
            "Retries to a slow receiver need jitter on top of the existing retry budget.",
          citations: [seededHit!.document.path],
          ticket: `WEBHOOK-${suffix}`,
        },
      },
    });
    expect(finding.statusCode, finding.body).toBe(201);
    const findingId = String((finding.json() as { id: string }).id);

    // 7. Agent A hands the claim to agent B with a structured handoff. Both
    //    agents belong to the same person; the claim moves between principals.
    const handoff = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/claims/handoff`,
      headers: agentA.headers,
      payload: {
        workKey,
        toUserId: personId,
        toPrincipalId: agentB.id,
        fencingToken: 1,
        leaseSeconds: 300,
        summary:
          "The retry budget is documented; jitter for slow receivers is the missing piece.",
        completed: ["Found the reviewed retry budget document."],
        remaining: ["Promote the jitter finding through review."],
        blockers: [],
        changedResourceRefs: [],
        evidenceRefs: [
          `workspace-event:${findingId}`,
          seededHit!.document.path,
        ],
        questions: [],
      },
    });
    expect(handoff.statusCode, handoff.body).toBe(200);
    expect(handoff.json()).toMatchObject({
      ownerId: personId,
      ownerPrincipalId: agentB.id,
      fencingToken: 2,
    });

    // A is fenced out of the work it handed over.
    const staleA = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/events`,
      headers: agentA.headers,
      payload: {
        eventType: "NOTE",
        claimId: claimBody.id,
        fencingToken: 1,
        payload: { summary: "A writes after handing off." },
      },
    });
    expect(staleA.statusCode).toBe(409);
    expect(staleA.json()).toMatchObject({ code: "WORK_CLAIM_FENCE_STALE" });

    // 8. Agent B picks the handoff up from its inbox and its bootstrap, then
    //    continues under the new fence. (Importing a handoff is for carrying
    //    it into a different session; B works in the same one.)
    const inbox = await app.inject({
      method: "GET",
      url: `/v1/workspace/handoffs/inbox?spaceId=${spaceId}&vaultId=${vaultId}`,
      headers: agentB.headers,
    });
    expect(inbox.statusCode, inbox.body).toBe(200);
    expect(
      (inbox.json() as { handoffs: Array<Record<string, unknown>> }).handoffs,
    ).toContainEqual(
      expect.objectContaining({
        sourceSessionId: sessionId,
        workKey,
        fromPrincipalId: agentA.id,
        toPrincipalId: agentB.id,
        evidenceRefs: [
          `workspace-event:${findingId}`,
          seededHit!.document.path,
        ],
      }),
    );
    const handoffEventId = (
      inbox.json() as {
        handoffs: Array<{ handoffEventId: string; workKey: string }>;
      }
    ).handoffs.find((entry) => entry.workKey === workKey)!.handoffEventId;
    const sameSessionImport = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/handoffs/${handoffEventId}/import`,
      headers: agentB.headers,
    });
    expect(sameSessionImport.statusCode).toBe(409);
    expect(sameSessionImport.json()).toMatchObject({
      code: "WORKSPACE_HANDOFF_NEW_SESSION_REQUIRED",
    });

    const bootstrapB = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/bootstrap`,
      headers: agentB.headers,
      payload: {
        query: "webhook retry jitter",
        intent: "WORKFLOW_EXECUTION",
        objectRefId: ticketId,
      },
    });
    expect(bootstrapB.statusCode, bootstrapB.body).toBe(200);
    const bootstrapBBody = bootstrapB.json() as {
      openWork: Array<{
        workKey: string;
        ownerPrincipalId: string;
        fencingToken: number;
      }>;
      handoffs: Array<{ payload: Record<string, unknown> }>;
      findings: Array<{ id: string | number }>;
      suggestedActions: string[];
    };
    expect(bootstrapBBody.openWork).toContainEqual(
      expect.objectContaining({
        workKey,
        ownerPrincipalId: agentB.id,
        fencingToken: 2,
      }),
    );
    expect(bootstrapBBody.handoffs).toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({
          fromPrincipalId: agentA.id,
          toPrincipalId: agentB.id,
          remaining: ["Promote the jitter finding through review."],
        }),
      }),
    );
    expect(bootstrapBBody.findings.map((event) => String(event.id))).toContain(
      findingId,
    );
    expect(bootstrapBBody.suggestedActions).toContain("CONTINUE_OPEN_WORK");

    const resumed = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/events`,
      headers: agentB.headers,
      payload: {
        eventType: "NOTE",
        claimId: claimBody.id,
        fencingToken: 2,
        payload: { summary: "B verified the finding against the ticket." },
      },
    });
    expect(resumed.statusCode, resumed.body).toBe(201);
    expect(resumed.json()).toMatchObject({
      actor_principal_id: agentB.id,
    });

    // 9. Agent B requests the promotion of the finding.
    const publishedPath = `knowledge/webhook-retry-jitter-${suffix}.md`;
    const promotion = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/promotions`,
      headers: agentB.headers,
      payload: {
        evidenceEventIds: [findingId],
        summary: "Promote webhook retry jitter",
        changes: [
          {
            path: publishedPath,
            content:
              "---\ntype: claim\nstatus: proposed\nknowledge_layer: project\n---\n# Webhook retry jitter\n\nRetries to a slow webhook receiver add random jitter to each backoff interval, within the existing retry budget, so that many parked deliveries do not retry against the same receiver at the same moment.\n",
            reason: "Promote the jitter finding recorded for the ticket.",
          },
        ],
      },
    });
    expect(promotion.statusCode, promotion.body).toBe(201);
    const promotionBody = promotion.json() as {
      reviewId: string;
      promotionEventId: string;
    };

    // 10. Neither agent can approve its own promotion.
    for (const agent of [agentA, agentB]) {
      const agentApproval = await app.inject({
        method: "POST",
        url: `/v1/reviews/${promotionBody.reviewId}/decision`,
        headers: agent.headers,
        payload: { decision: "APPROVE", reason: "Agent self-approval." },
      });
      expect(agentApproval.statusCode).toBe(403);
      expect(agentApproval.json()).toMatchObject({
        code: "PRINCIPAL_ROUTE_DENIED",
      });
    }
    // It does read what it proposed, whole, to correct it when it is asked to;
    // and nothing of what its person proposed.
    const reads = (id: string, what = "") =>
      app.inject({
        method: "GET",
        url: `/v1/reviews/${id}${what}`,
        headers: agentB.headers,
      });
    const own = await reads(promotionBody.reviewId);
    expect(own.statusCode, own.body).toBe(200);
    const files = await reads(promotionBody.reviewId, "/files");
    expect(files.statusCode, files.body).toBe(200);
    expect(files.json().files[0].content).toContain("random jitter");
    const byPerson = await app.inject({
      method: "POST",
      url: "/v1/proposals",
      headers: personHeaders,
      payload: {
        spaceId,
        vaultId,
        summary: "Written by the person",
        changes: [
          {
            path: `knowledge/by-person-${suffix}.md`,
            content:
              "---\ntype: claim\nstatus: proposed\nknowledge_layer: project\n---\n# Written by the person\n\nOnly people read it before it is approved.\n",
          },
        ],
      },
    });
    expect(byPerson.statusCode, byPerson.body).toBe(201);
    const { reviewId: notItsOwn } = byPerson.json() as { reviewId: string };
    for (const what of ["", "/files"])
      expect((await reads(notItsOwn, what)).statusCode).toBe(404);
    const taken = await app.inject({
      method: "POST",
      url: `/v1/reviews/${notItsOwn}/submit`,
      headers: agentB.headers,
      payload: {},
    });
    expect([403, 409]).toContain(taken.statusCode);
    const stillPending = await db.pool.query<{ status: string }>(
      "select status from reviews where id=$1",
      [promotionBody.reviewId],
    );
    expect(stillPending.rows[0]?.status).toBe("PENDING");

    // 11. The reviewer approves; the document is committed to managed Git.
    const approval = await app.inject({
      method: "POST",
      url: `/v1/reviews/${promotionBody.reviewId}/decision`,
      headers: await personWebSessionHeaders(app, reviewerHeaders),
      payload: {
        decision: "APPROVE",
        reason: "The finding cites reviewed knowledge and the ticket.",
      },
    });
    expect(approval.statusCode, approval.body).toBe(200);
    const approved = approval.json() as {
      status: string;
      mergedCommit: string;
    };
    expect(approved.status).toBe("APPROVED");
    expect(approved.mergedCommit).toMatch(/^[a-f0-9]{40}$/);

    const store = new GitKnowledgeStore(managedRepository);
    expect(await store.revision()).toBe(approved.mergedCommit);
    expect(
      await store.hasFileAtRevision(approved.mergedCommit, publishedPath),
    ).toBe(true);
    expect(
      await store.showFile(approved.mergedCommit, publishedPath),
    ).toContain("# Webhook retry jitter");
    const parentCommit = (await store.commitMetadata(approved.mergedCommit))
      .parents[0];
    expect(parentCommit).toBeTruthy();
    expect(await store.hasFileAtRevision(parentCommit!, publishedPath)).toBe(
      false,
    );

    // 12. The worker indexes the publication; the document is retrievable.
    await drainWorker("collab-journey-journey");
    const publishedDocument = await db.pool.query<{ id: string }>(
      "select id from knowledge_documents where vault_id=$1 and path=$2",
      [vaultId, `managed/${publishedPath}`],
    );
    expect(publishedDocument.rows).toHaveLength(1);
    const document = await app.inject({
      method: "GET",
      url: `/v1/documents/${publishedDocument.rows[0]!.id}`,
      headers: personHeaders,
    });
    expect(document.statusCode, document.body).toBe(200);
    expect(document.json()).toMatchObject({
      path: `managed/${publishedPath}`,
      lifecycle: "ACTIVE",
      current_revision: approved.mergedCommit,
      body: expect.stringContaining("# Webhook retry jitter"),
    });

    // The old session is pinned to the revision before publication.
    const staleBootstrap = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/bootstrap`,
      headers: agentB.headers,
      payload: { query: "webhook retry jitter" },
    });
    expect(staleBootstrap.statusCode).toBe(409);
    expect(staleBootstrap.json()).toMatchObject({
      code: "CONTEXT_REVISION_CHANGED",
    });

    // 13. The next session's agent finds the published knowledge.
    const nextSession = await createSession(
      "Follow-up on webhook delivery behaviour",
    );
    expect(nextSession.contextRevisionSetHash).not.toBe(
      session.contextRevisionSetHash,
    );
    const nextAgent = await issueAgent(nextSession.id, "Journey Agent C");
    const nextBootstrap = await app.inject({
      method: "POST",
      url: `/v1/sessions/${nextSession.id}/bootstrap`,
      headers: nextAgent.headers,
      payload: {
        query: "webhook retry jitter slow receiver",
        intent: "WORKFLOW_EXECUTION",
        packetMode: "FULL_CONTEXT_PACKET",
      },
    });
    expect(nextBootstrap.statusCode, nextBootstrap.body).toBe(200);
    expect(JSON.stringify(nextBootstrap.json().context)).toContain(
      `managed/${publishedPath}`,
    );
    const nextHits = await searchAs(nextAgent.headers, "webhook retry jitter");
    expect(nextHits.map((hit) => hit.document.path)).toContain(
      `managed/${publishedPath}`,
    );

    // The durable record ties the published review back to the session work.
    const provenance = await db.pool.query<{
      promotion: { sessionId: string; evidenceEventIds: string[] };
    }>(
      "select impact_manifest->'promotionRequest' promotion from reviews where id=$1",
      [promotionBody.reviewId],
    );
    expect(provenance.rows[0]?.promotion).toMatchObject({
      sessionId,
      evidenceEventIds: [findingId],
    });
    expect(await sessionEventTypes(sessionId)).toEqual(
      expect.arrayContaining([
        "CLAIM_ACQUIRED",
        "FINDING",
        "CLAIM_HANDOFF",
        "NOTE",
        "PROMOTION_REQUESTED",
      ]),
    );
  });

  it("refuses a handoff or promotion against a stale fence or revision and changes nothing", async () => {
    const session = await createSession("Stale fence and revision conflicts");
    const agentA = await issueAgent(session.id, "Stale Agent A");
    const agentB = await issueAgent(session.id, "Stale Agent B");
    const workKey = `stale:${suffix}`;
    const claim = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/claims`,
      headers: agentA.headers,
      payload: { workKey, leaseSeconds: 300 },
    });
    expect(claim.statusCode, claim.body).toBe(201);
    const claimId = (claim.json() as { id: string }).id;
    const finding = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/events`,
      headers: agentA.headers,
      payload: {
        eventType: "FINDING",
        claimId,
        fencingToken: 1,
        payload: { summary: "A finding to promote later." },
      },
    });
    expect(finding.statusCode).toBe(201);
    const findingId = String((finding.json() as { id: string }).id);
    const claimBefore = await claimState(session.id, workKey);
    const eventsBefore = await sessionEventTypes(session.id);

    // A fence that is not the live one.
    const wrongFence = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/claims/handoff`,
      headers: agentA.headers,
      payload: {
        workKey,
        toUserId: personId,
        toPrincipalId: agentB.id,
        fencingToken: 2,
        leaseSeconds: 300,
      },
    });
    expect(wrongFence.statusCode).toBe(409);
    expect(wrongFence.json()).toMatchObject({ code: "WORK_CLAIM_FENCE_STALE" });
    expect(await claimState(session.id, workKey)).toEqual(claimBefore);
    expect(await sessionEventTypes(session.id)).toEqual(eventsBefore);

    // Someone publishes while the session is open: its pinned revision is
    // now stale, and neither a handoff nor a promotion may proceed on it.
    await publishByPerson(
      "Publish while a session is open",
      `knowledge/concurrent-publication-${suffix}.md`,
      "---\ntype: claim\nstatus: proposed\nknowledge_layer: project\n---\n# Concurrent publication\n\nThis document is published while a workspace session is open so that the session's pinned context revision becomes stale.\n",
    );
    const reviewsBefore = await db.pool.query<{ count: string }>(
      "select count(*)::text count from reviews where vault_id=$1",
      [vaultId],
    );

    const staleHandoff = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/claims/handoff`,
      headers: agentA.headers,
      payload: {
        workKey,
        toUserId: personId,
        toPrincipalId: agentB.id,
        fencingToken: 1,
        leaseSeconds: 300,
        summary: "Hand over on a stale revision.",
        completed: [],
        remaining: [],
        blockers: [],
        changedResourceRefs: [],
        evidenceRefs: [],
        questions: [],
      },
    });
    expect(staleHandoff.statusCode).toBe(409);
    expect(staleHandoff.json()).toMatchObject({
      code: "CONTEXT_REVISION_CHANGED",
    });

    const stalePromotion = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/promotions`,
      headers: agentA.headers,
      payload: {
        evidenceEventIds: [findingId],
        summary: "Promote on a stale revision",
        changes: [
          {
            path: `knowledge/stale-promotion-${suffix}.md`,
            content:
              "---\ntype: claim\nstatus: proposed\nknowledge_layer: project\n---\n# Stale promotion\n\nThis promotion is requested from a session whose pinned revision is no longer current and must not create a review.\n",
            reason: "Stale revision conflict.",
          },
        ],
      },
    });
    expect(stalePromotion.statusCode).toBe(409);
    expect(stalePromotion.json()).toMatchObject({
      code: "CONTEXT_REVISION_CHANGED",
    });

    expect(await claimState(session.id, workKey)).toEqual(claimBefore);
    expect(await sessionEventTypes(session.id)).toEqual(eventsBefore);
    const reviewsAfter = await db.pool.query<{ count: string }>(
      "select count(*)::text count from reviews where vault_id=$1",
      [vaultId],
    );
    expect(reviewsAfter.rows[0]?.count).toBe(reviewsBefore.rows[0]?.count);
    await drainWorker("collab-journey-stale");
  });

  it("blocks a handoff to a revoked, foreign, non-participant or same principal and changes nothing", async () => {
    const session = await createSession("Handoff recipient checks");
    const agentA = await issueAgent(session.id, "Recipient Agent A");
    const revokedAgent = await issueAgent(session.id, "Revoked Agent");
    const otherSession = await createSession("Another session");
    const foreignAgent = await issueAgent(otherSession.id, "Foreign Agent");

    const revoked = await app.inject({
      method: "POST",
      url: `/v1/agent-processes/${revokedAgent.id}/revoke`,
      headers: personHeaders,
    });
    expect(revoked.statusCode, revoked.body).toBe(200);

    const workKey = `recipient:${suffix}`;
    const claim = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/claims`,
      headers: agentA.headers,
      payload: { workKey, leaseSeconds: 300 },
    });
    expect(claim.statusCode, claim.body).toBe(201);
    const claimBefore = await claimState(session.id, workKey);
    const eventsBefore = await sessionEventTypes(session.id);

    const attempts: Array<{
      label: string;
      payload: Record<string, unknown>;
      status: number;
      code: string;
    }> = [
      {
        label: "revoked agent principal",
        payload: { toUserId: personId, toPrincipalId: revokedAgent.id },
        status: 403,
        code: "WORKSPACE_PRINCIPAL_SCOPE_DENIED",
      },
      {
        label: "agent principal of another session",
        payload: { toUserId: personId, toPrincipalId: foreignAgent.id },
        status: 403,
        code: "WORKSPACE_PRINCIPAL_SCOPE_DENIED",
      },
      {
        label: "vault reader who is not a session participant",
        payload: { toUserId: outsiderId },
        status: 422,
        code: "WORKSPACE_HANDOFF_PARTICIPANT_REQUIRED",
      },
      {
        label: "the same principal",
        payload: { toUserId: personId, toPrincipalId: agentA.id },
        status: 400,
        code: "WORKSPACE_HANDOFF_SELF",
      },
    ];
    for (const attempt of attempts) {
      const response = await app.inject({
        method: "POST",
        url: `/v1/sessions/${session.id}/claims/handoff`,
        headers: agentA.headers,
        payload: {
          workKey,
          fencingToken: 1,
          leaseSeconds: 300,
          summary: `Hand over to ${attempt.label}.`,
          completed: [],
          remaining: [],
          blockers: [],
          changedResourceRefs: [],
          evidenceRefs: [],
          questions: [],
          ...attempt.payload,
        },
      });
      expect(response.statusCode, attempt.label).toBe(attempt.status);
      expect(response.json(), attempt.label).toMatchObject({
        code: attempt.code,
      });
      expect(await claimState(session.id, workKey), attempt.label).toEqual(
        claimBefore,
      );
      expect(await sessionEventTypes(session.id), attempt.label).toEqual(
        eventsBefore,
      );
    }
    expect(claimBefore).toMatchObject({
      owner_principal_id: agentA.id,
      fencing_token: "1",
      status: "ACTIVE",
    });

    // Handed to a person, without saying to which assistant: any of theirs
    // goes on with it, once, and nobody else's may.
    const toPerson = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/claims/handoff`,
      headers: agentA.headers,
      payload: {
        workKey,
        toUserId: personId,
        fencingToken: 1,
        leaseSeconds: 300,
        summary: "The rest is for whoever goes on.",
        completed: [],
        remaining: [],
        blockers: [],
        changedResourceRefs: [],
        evidenceRefs: [],
        questions: [],
      },
    });
    expect(toPerson.statusCode, toPerson.body).toBe(200);
    const take = () =>
      app.inject({
        method: "POST",
        url: `/v1/sessions/${session.id}/claims`,
        headers: agentA.headers,
        payload: { workKey, leaseSeconds: 300 },
      });
    const taken = await take();
    expect(taken.statusCode, taken.body).toBe(201);
    expect(taken.json()).toMatchObject({
      ownerPrincipalId: agentA.id,
      fencingToken: 3,
    });
    expect((await take()).json()).toMatchObject({ code: "WORK_CLAIM_HELD" });
  });

  it("completes indexing that a crashed worker left unfinished once its lease lapses", async () => {
    await drainWorker("collab-journey-before-crash");
    const crashPath = `knowledge/delivery-receipts-${suffix}.md`;
    const { reviewId, mergedCommit } = await publishByPerson(
      "Record delivery receipts",
      crashPath,
      "---\ntype: claim\nstatus: proposed\nknowledge_layer: project\n---\n# Delivery receipts\n\nEvery accepted webhook delivery stores a signed delivery receipt so that a receiver can prove which payload it acknowledged and when.\n",
    );

    // Worker 1 takes the corpus publication event and dies before finishing:
    // the delivery stays CLAIMED under its lease and nothing is indexed.
    let crashed: Awaited<ReturnType<typeof claimNextEventDelivery>> = null;
    for (;;) {
      const next = await claimNextEventDelivery(
        db,
        consumerName,
        "collab-journey-crashed-worker",
      );
      if (!next) break;
      if (
        next.event.eventType === "CorpusRevisionPublished" &&
        next.event.resourceId === reviewId
      ) {
        crashed = next;
        break;
      }
      // Events this suite does not index are acknowledged as the worker's
      // default handler would.
      await acknowledgeEventDelivery(db, next);
    }
    expect(crashed).not.toBeNull();
    const indexedBefore = await db.pool.query(
      "select id from knowledge_documents where vault_id=$1 and path=$2",
      [vaultId, `managed/${crashPath}`],
    );
    expect(indexedBefore.rowCount).toBe(0);

    // A restarted worker does not take work under a live lease, and the
    // follow-up index requests wait for their parent event.
    await drainWorker("collab-journey-restart-early");
    const whileLeased = await db.pool.query<{
      event_type: string;
      status: string;
    }>(
      `select e.event_type,d.status
         from event_deliveries d
         join event_outbox e on e.event_id=d.event_id
        where d.consumer_name=$1 and e.resource_id=$2
        order by e.event_type`,
      [consumerName, reviewId],
    );
    expect(
      whileLeased.rows.find(
        (row) => row.event_type === "CorpusRevisionPublished",
      )?.status,
    ).toBe("CLAIMED");
    expect(
      whileLeased.rows
        .filter((row) => row.event_type.endsWith("Requested"))
        .every((row) => row.status === "PENDING"),
    ).toBe(true);
    expect(
      (
        await db.pool.query(
          "select id from knowledge_documents where vault_id=$1 and path=$2",
          [vaultId, `managed/${crashPath}`],
        )
      ).rowCount,
    ).toBe(0);

    // The crashed worker's lease lapses (time is advanced rather than waited
    // for); the next worker completes the unfinished work.
    await db.pool.query(
      `update event_deliveries
          set lease_expires_at=now()-interval '1 second'
        where consumer_name=$1 and event_id=$2 and status='CLAIMED'`,
      [consumerName, crashed!.event.eventId],
    );
    await drainWorker("collab-journey-restart");

    const afterRestart = await db.pool.query<{
      event_type: string;
      status: string;
      attempts: number;
    }>(
      `select e.event_type,d.status,d.attempts
         from event_deliveries d
         join event_outbox e on e.event_id=d.event_id
        where d.consumer_name=$1 and e.resource_id=$2`,
      [consumerName, reviewId],
    );
    expect(afterRestart.rows.length).toBeGreaterThan(0);
    expect(afterRestart.rows.every((row) => row.status === "SUCCEEDED")).toBe(
      true,
    );
    expect(
      afterRestart.rows.find(
        (row) => row.event_type === "CorpusRevisionPublished",
      ),
    ).toMatchObject({ attempts: 2 });

    const indexed = await db.pool.query<{ current_revision: string }>(
      `select current_revision from knowledge_documents
        where vault_id=$1 and path=$2 and lifecycle='ACTIVE'`,
      [vaultId, `managed/${crashPath}`],
    );
    expect(indexed.rows[0]?.current_revision).toBe(mergedCommit);
    const hits = await searchAs(personHeaders, "signed delivery receipt");
    expect(hits.map((hit) => hit.document.path)).toContain(
      `managed/${crashPath}`,
    );
  });
});
