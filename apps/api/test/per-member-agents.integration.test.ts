import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import { signInPerson } from "./support/person-web-session.js";

/**
 * Per-member agents sharing one vault (W4): two members each issue and own
 * their own agent principal. Agent A claims work and hands it to agent B,
 * which completes it; every step names the agent and its owning member. A
 * member cannot revoke another member's agent, an agent never exceeds its
 * owner, reducing the owner narrows the agent and removing the owner from the
 * vault revokes it.
 */

const spaceId = "00000000-0000-0000-0000-000000000003";
const vaultId = randomUUID();
const suffix = vaultId.slice(0, 8);
const adminId = randomUUID();
const memberAId = randomUUID();
const memberBId = randomUUID();
const viewerId = randomUUID();
const email = (id: string) => `${id}@example.test`;
const agentActions = [
  "workspace:read",
  "workspace:claim",
  "workspace:handoff",
  "workspace:event:append",
  "knowledge:read",
  "knowledge:propose",
];
const proposalPath = `knowledge/per-member-agents-${suffix}.md`;

let app: FastifyInstance;
let db: Postgres;
let managedRepository = "";
const previousManagedRepository = process.env.AKP_MANAGED_REPO;
let admin: Record<string, string> = {};
let memberA: Record<string, string> = {};
let memberB: Record<string, string> = {};
let viewer: Record<string, string> = {};
let sessionId = "";

async function post(
  url: string,
  headers: Record<string, string>,
  payload?: Record<string, unknown>,
) {
  return app.inject({
    method: "POST",
    url,
    headers,
    ...(payload ? { payload } : {}),
  });
}

async function issueAgent(
  headers: Record<string, string>,
  label: string,
  allowedActions: string[] = agentActions,
) {
  return post(`/v1/sessions/${sessionId}/agent-processes`, headers, {
    label,
    durationMinutes: 60,
    allowedActions,
  });
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for integration tests.");
  }
  process.env.NODE_ENV = "test";
  managedRepository = await mkdtemp(path.join(tmpdir(), "akp-per-member-"));
  process.env.AKP_MANAGED_REPO = managedRepository;
  db = new Postgres(process.env.DATABASE_URL);
  await db.pool.query(
    `insert into vaults(
       id,space_id,canonical_path,name,read_only,current_revision,vault_key,
       local_path,visibility,enabled
     ) values($1,$2,$3,'Shared team vault',true,'shared:r1',$4,$3,'PRIVATE',true)`,
    [vaultId, spaceId, `/tmp/per-member-${vaultId}`, `per-member-${suffix}`],
  );
  await db.pool.query(
    `insert into users(id,email,display_name) values
       ($1,$2,'Team Admin'),($3,$4,'Ana Member'),($5,$6,'Bruno Member'),
       ($7,$8,'Vera Viewer')`,
    [
      adminId,
      email(adminId),
      memberAId,
      email(memberAId),
      memberBId,
      email(memberBId),
      viewerId,
      email(viewerId),
    ],
  );
  await db.pool.query(
    `insert into memberships(user_id,space_id,role,path_prefix) values
       ($1,$5,'ADMIN',null),($2,$5,'CONTRIBUTOR',null),
       ($3,$5,'CONTRIBUTOR',null),($4,$5,'VIEWER',null)`,
    [adminId, memberAId, memberBId, viewerId, spaceId],
  );
  for (const [userId, role] of [
    [adminId, "ADMIN"],
    [memberAId, "CONTRIBUTOR"],
    [memberBId, "CONTRIBUTOR"],
    [viewerId, "VIEWER"],
  ] as const) {
    await grantVaultMembership(db, { userId, vaultId, role, pathPrefix: null });
  }
  app = (await import("../src/server.js")).buildServer();
  await app.ready();
  admin = await signInPerson(app, email(adminId));
  memberA = await signInPerson(app, email(memberAId));
  memberB = await signInPerson(app, email(memberBId));
  viewer = await signInPerson(app, email(viewerId));
});

afterAll(async () => {
  if (app) await app.close();
  if (previousManagedRepository === undefined) {
    delete process.env.AKP_MANAGED_REPO;
  } else {
    process.env.AKP_MANAGED_REPO = previousManagedRepository;
  }
  if (managedRepository) {
    await rm(managedRepository, { recursive: true, force: true });
  }
  if (db) {
    await db.pool.query("update vaults set enabled=false where id=$1", [
      vaultId,
    ]);
    await db.close();
  }
});

describe("per-member agents sharing one vault", () => {
  it("each member owns their agents; attribution, revocation and narrowing follow the owner", async () => {
    // A shared session over the vault, with every member taking part.
    const created = await post("/v1/sessions", memberA, {
      spaceId,
      vaultId,
      purpose: "Shared task across two members' agents",
      contextBudget: 2048,
    });
    expect(created.statusCode, created.body).toBe(201);
    sessionId = String(created.json().id);
    for (const userId of [memberBId, viewerId]) {
      const joined = await post(
        `/v1/sessions/${sessionId}/participants`,
        memberA,
        { userId },
      );
      expect(joined.statusCode, joined.body).toBe(201);
    }

    // Each member issues their own agent; the owner is that member.
    const issuedA = await issueAgent(memberA, "Ana's agent");
    expect(issuedA.statusCode, issuedA.body).toBe(201);
    const issuedB = await issueAgent(memberB, "Bruno's agent");
    expect(issuedB.statusCode, issuedB.body).toBe(201);
    const agentA = issuedA.json() as {
      token: string;
      principal: { id: string; userId: string; vaultId: string };
    };
    const agentB = issuedB.json() as typeof agentA;
    expect(agentA.principal).toMatchObject({ userId: memberAId, vaultId });
    expect(agentB.principal).toMatchObject({ userId: memberBId, vaultId });
    const agentAHeaders = { authorization: `Bearer ${agentA.token}` };
    const agentBHeaders = { authorization: `Bearer ${agentB.token}` };

    // An agent's actions are a subset of its owner's: a viewer cannot issue
    // an agent that proposes, only one that reads.
    const viewerTooWide = await issueAgent(viewer, "Vera's agent");
    expect(viewerTooWide.statusCode).toBe(403);
    expect(viewerTooWide.json()).toMatchObject({
      code: "AGENT_ACTION_EXCEEDS_OWNER",
      actions: ["knowledge:propose"],
    });
    const viewerReader = await issueAgent(viewer, "Vera's reader", [
      "workspace:read",
      "knowledge:read",
    ]);
    expect(viewerReader.statusCode, viewerReader.body).toBe(201);

    // Members see only their own agents; the administrator sees every
    // member's agents, grouped by owner.
    const listedA = await app.inject({
      method: "GET",
      url: "/v1/agent-processes",
      headers: memberA,
    });
    expect(listedA.statusCode, listedA.body).toBe(200);
    const listedABody = listedA.json() as {
      ownerUserId: string;
      agents: Array<{ id: string }>;
      sessions: Array<{ id: string }>;
    };
    expect(listedABody.ownerUserId).toBe(memberAId);
    expect(listedABody.agents.map((agent) => agent.id)).toEqual([
      agentA.principal.id,
    ]);
    expect(listedABody.sessions.map((session) => session.id)).toContain(
      sessionId,
    );
    const listedB = await app.inject({
      method: "GET",
      url: "/v1/agent-processes",
      headers: memberB,
    });
    expect(
      (listedB.json() as { agents: Array<{ id: string }> }).agents.map(
        (agent) => agent.id,
      ),
    ).toEqual([agentB.principal.id]);
    const agentCannotList = await app.inject({
      method: "GET",
      url: "/v1/agent-processes",
      headers: agentAHeaders,
    });
    expect(agentCannotList.statusCode).toBe(403);

    const team = await app.inject({
      method: "GET",
      url: "/v1/operator/team",
      headers: admin,
    });
    expect(team.statusCode, team.body).toBe(200);
    const teamAgents = (
      team.json() as {
        principalCredentials: Array<{
          principalId: string;
          ownerUserId: string;
          ownerDisplayName: string;
          revocable: boolean;
        }>;
      }
    ).principalCredentials.filter((credential) =>
      [agentA.principal.id, agentB.principal.id].includes(
        credential.principalId,
      ),
    );
    expect(
      teamAgents
        .map((credential) => [
          credential.principalId,
          credential.ownerUserId,
          credential.ownerDisplayName,
          credential.revocable,
        ])
        .sort(),
    ).toEqual(
      [
        [agentA.principal.id, memberAId, "Ana Member", true],
        [agentB.principal.id, memberBId, "Bruno Member", true],
      ].sort(),
    );
    const memberCannotSeeTeam = await app.inject({
      method: "GET",
      url: "/v1/operator/team",
      headers: memberA,
    });
    expect(memberCannotSeeTeam.statusCode).toBe(403);

    // Agent A claims the work and records a finding.
    const workKey = `task:per-member-${suffix}`;
    const claimed = await post(
      `/v1/sessions/${sessionId}/claims`,
      agentAHeaders,
      { workKey, leaseSeconds: 300 },
    );
    expect(claimed.statusCode, claimed.body).toBe(201);
    expect(claimed.json()).toMatchObject({
      ownerId: memberAId,
      ownerPrincipalId: agentA.principal.id,
      fencingToken: 1,
    });
    const claimId = String(claimed.json().id);
    const findingA = await post(
      `/v1/sessions/${sessionId}/events`,
      agentAHeaders,
      {
        eventType: "FINDING",
        claimId,
        fencingToken: 1,
        payload: { summary: "Agent A located the boundary to change." },
      },
    );
    expect(findingA.statusCode, findingA.body).toBe(201);

    // Agent A hands the work to agent B, another member's agent.
    const handedOff = await post(
      `/v1/sessions/${sessionId}/claims/handoff`,
      agentAHeaders,
      {
        workKey,
        toUserId: memberBId,
        toPrincipalId: agentB.principal.id,
        fencingToken: 1,
        leaseSeconds: 300,
        summary: "Boundary located; write the note and propose it.",
        completed: ["Located the boundary."],
        remaining: ["Propose the note for review."],
        blockers: [],
        changedResourceRefs: [],
        evidenceRefs: ["workspace:finding:boundary"],
        testOutcomes: [],
        questions: [],
      },
    );
    expect(handedOff.statusCode, handedOff.body).toBe(200);
    expect(handedOff.json()).toMatchObject({
      ownerId: memberBId,
      ownerPrincipalId: agentB.principal.id,
      fencingToken: 2,
    });

    // Agent B finds the handoff with the claim it now holds, completes the
    // work: a finding, a proposal and the release of the claim.
    const inbox = await app.inject({
      method: "GET",
      url: `/v1/workspace/handoffs/inbox?spaceId=${spaceId}&vaultId=${vaultId}`,
      headers: agentBHeaders,
    });
    expect(inbox.statusCode, inbox.body).toBe(200);
    const handoff = (
      inbox.json() as {
        handoffs: Array<{
          sourceSessionId: string;
          workKey: string;
          claim: { claimId: string; fencingToken: number } | null;
        }>;
      }
    ).handoffs.find(
      (entry) =>
        entry.sourceSessionId === sessionId && entry.workKey === workKey,
    );
    expect(handoff?.claim).toMatchObject({ claimId, fencingToken: 2 });
    const findingB = await post(
      `/v1/sessions/${sessionId}/events`,
      agentBHeaders,
      {
        eventType: "FINDING",
        claimId,
        fencingToken: 2,
        payload: { summary: "Agent B wrote the note." },
      },
    );
    expect(findingB.statusCode, findingB.body).toBe(201);
    const proposal = await post("/v1/proposals", agentBHeaders, {
      spaceId,
      vaultId,
      summary: "Propose the boundary note",
      changes: [
        {
          path: proposalPath,
          content:
            "---\ntype: rule\nstatus: proposed\nknowledge_layer: project\n---\n# Boundary note\n\nThe boundary is changed only through review.\n",
          reason: "Completes the handed-off task.",
        },
      ],
    });
    expect(proposal.statusCode, proposal.body).toBe(201);
    const reviewId = String(proposal.json().reviewId);
    const released = await post(
      `/v1/sessions/${sessionId}/claims/release`,
      agentBHeaders,
      { workKey, fencingToken: 2 },
    );
    expect(released.statusCode, released.body).toBe(200);

    // The review names agent B and its owner.
    const review = await app.inject({
      method: "GET",
      url: `/v1/reviews/${reviewId}`,
      headers: admin,
    });
    expect(review.statusCode, review.body).toBe(200);
    expect(review.json()).toMatchObject({
      author_id: memberBId,
      author_principal_id: agentB.principal.id,
    });

    // The workspace events name the acting agent and its owner.
    const events = await db.pool.query<{
      event_type: string;
      actor_id: string;
      actor_principal_id: string;
      payload: Record<string, unknown>;
    }>(
      `select event_type,actor_id,actor_principal_id,payload
         from workspace_events
        where session_id=$1 and event_type in ('FINDING','CLAIM_HANDOFF')
        order by id`,
      [sessionId],
    );
    expect(
      events.rows.map((row) => [
        row.event_type,
        row.actor_id,
        row.actor_principal_id,
      ]),
    ).toEqual([
      ["FINDING", memberAId, agentA.principal.id],
      ["CLAIM_HANDOFF", memberAId, agentA.principal.id],
      ["FINDING", memberBId, agentB.principal.id],
    ]);
    expect(events.rows[1]?.payload).toMatchObject({
      fromUserId: memberAId,
      fromPrincipalId: agentA.principal.id,
      toUserId: memberBId,
      toPrincipalId: agentB.principal.id,
    });

    // The audit trail names agent and owner for every step.
    const audit = await app.inject({
      method: "GET",
      url: `/v1/audit-events?limit=500`,
      headers: admin,
    });
    expect(audit.statusCode, audit.body).toBe(200);
    const auditEvents = (
      audit.json() as {
        events: Array<{
          action: string;
          actor_id: string;
          principal_id: string;
          resource_id: string;
        }>;
      }
    ).events.filter(
      (event) =>
        event.resource_id === sessionId || event.resource_id === reviewId,
    );
    const step = (action: string) =>
      auditEvents
        .filter((event) => event.action === action)
        .map((event) => [event.actor_id, event.principal_id]);
    expect(step("workspace.claim.acquire")).toEqual([
      [memberAId, agentA.principal.id],
    ]);
    expect(step("workspace.claim.handoff")).toEqual([
      [memberAId, agentA.principal.id],
    ]);
    expect(step("workspace.claim.release")).toEqual([
      [memberBId, agentB.principal.id],
    ]);
    expect(step("knowledge.propose")).toEqual([
      [memberBId, agentB.principal.id],
    ]);
    expect(step("workspace.event.append").sort()).toEqual(
      [
        [memberAId, agentA.principal.id],
        [memberBId, agentB.principal.id],
      ].sort(),
    );

    // A member cannot revoke another member's agent; it keeps working.
    const crossRevoke = await post(
      `/v1/agent-processes/${agentB.principal.id}/revoke`,
      memberA,
    );
    expect(crossRevoke.statusCode).toBe(404);
    expect(crossRevoke.json()).toMatchObject({
      code: "AGENT_PROCESS_NOT_FOUND",
    });
    const agentBStillWorks = await app.inject({
      method: "GET",
      url: `/v1/sessions/${sessionId}/state`,
      headers: agentBHeaders,
    });
    expect(agentBStillWorks.statusCode).toBe(200);

    // Reducing A's access narrows agent A at once: it still reads but can no
    // longer propose, and A cannot issue a proposing agent any more.
    const reduced = await post(
      `/v1/operator/team/vaults/${vaultId}/members/${memberAId}/access`,
      admin,
      { role: "VIEWER" },
    );
    expect(reduced.statusCode, reduced.body).toBe(200);
    expect(reduced.json()).toMatchObject({
      role: "VIEWER",
      enabled: true,
      revokedAgents: [],
    });
    expect(reduced.json().permissions).not.toContain("knowledge:propose");
    const narrowedRead = await app.inject({
      method: "GET",
      url: `/v1/sessions/${sessionId}/state`,
      headers: agentAHeaders,
    });
    expect(narrowedRead.statusCode, narrowedRead.body).toBe(200);
    const narrowedPropose = await post("/v1/proposals", agentAHeaders, {
      spaceId,
      vaultId,
      summary: "Must be refused after the owner was reduced",
      changes: [
        {
          path: `knowledge/per-member-refused-${suffix}.md`,
          content:
            "---\ntype: rule\nstatus: proposed\nknowledge_layer: project\n---\n# Refused\n\nRefused.\n",
        },
      ],
    });
    expect(narrowedPropose.statusCode).toBe(403);
    const tooWideAfterReduction = await issueAgent(memberA, "Ana's wide agent");
    expect(tooWideAfterReduction.statusCode).toBe(403);
    expect(tooWideAfterReduction.json()).toMatchObject({
      code: "AGENT_ACTION_EXCEEDS_OWNER",
      actions: ["knowledge:propose"],
    });

    // Removing A from the vault revokes agent A; agent B is untouched.
    const removed = await post(
      `/v1/operator/team/vaults/${vaultId}/members/${memberAId}/remove`,
      admin,
    );
    expect(removed.statusCode, removed.body).toBe(200);
    expect(removed.json()).toMatchObject({ enabled: false, permissions: [] });
    expect(
      (
        removed.json() as { revokedAgents: Array<{ id: string }> }
      ).revokedAgents.map((agent) => agent.id),
    ).toEqual([agentA.principal.id]);
    const revokedAgentA = await app.inject({
      method: "GET",
      url: `/v1/sessions/${sessionId}/state`,
      headers: agentAHeaders,
    });
    expect(revokedAgentA.statusCode).toBe(401);
    const revocationEvent = await db.pool.query<{
      payload: Record<string, unknown>;
    }>(
      `select payload from event_outbox
        where event_type='PrincipalRevoked' and resource_id=$1`,
      [agentA.principal.id],
    );
    expect(revocationEvent.rows.map((row) => row.payload)).toEqual([
      expect.objectContaining({
        principalId: agentA.principal.id,
        ownerUserId: memberAId,
        authority: "OWNER_ACCESS_REMOVED",
      }),
    ]);
    const agentBAfterRemoval = await app.inject({
      method: "GET",
      url: `/v1/sessions/${sessionId}/state`,
      headers: agentBHeaders,
    });
    expect(agentBAfterRemoval.statusCode).toBe(200);

    // The administrator may revoke any member's agent; the owner then sees
    // it revoked in their own list.
    const agentBCredential = (
      team.json() as {
        principalCredentials: Array<{ id: string; principalId: string }>;
      }
    ).principalCredentials.find(
      (credential) => credential.principalId === agentB.principal.id,
    );
    const adminRevoke = await post(
      `/v1/operator/team/credentials/${agentBCredential!.id}/revoke`,
      admin,
      { kind: "PRINCIPAL_CREDENTIAL" },
    );
    expect(adminRevoke.statusCode, adminRevoke.body).toBe(200);
    const listedBAfter = await app.inject({
      method: "GET",
      url: "/v1/agent-processes",
      headers: memberB,
    });
    expect(
      (listedBAfter.json() as { agents: Array<{ id: string; state: string }> })
        .agents,
    ).toEqual([
      expect.objectContaining({ id: agentB.principal.id, state: "REVOKED" }),
    ]);

    // An administrator cannot lock themselves out of the vault.
    const selfRemoval = await post(
      `/v1/operator/team/vaults/${vaultId}/members/${adminId}/remove`,
      admin,
    );
    expect(selfRemoval.statusCode).toBe(409);
  }, 120_000);
});
