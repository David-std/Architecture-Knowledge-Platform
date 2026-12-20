import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  KnowledgeProfileV1,
  NEUTRAL_KNOWLEDGE_PROFILE_V1,
  canonicalKnowledgeProfileJson,
} from "@akp/contracts/knowledge-profile";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import { reviewPolicyState } from "../src/review-policy.js";
import { personWebSessionHeaders } from "./support/person-web-session.js";

const spaceId = "00000000-0000-0000-0000-000000000003";
const adminId = "00000000-0000-0000-0000-000000000002";
const reviewerOneId = randomUUID();
const reviewerTwoId = randomUUID();
const vaultId = randomUUID();
const adminToken = `review-policy-admin-${randomUUID()}`;
const reviewerOneToken = `review-policy-one-${randomUUID()}`;
const reviewerTwoToken = `review-policy-two-${randomUUID()}`;
const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const adminHeaders = { authorization: `Bearer ${adminToken}` };
const reviewerOneHeaders = { authorization: `Bearer ${reviewerOneToken}` };
const reviewerTwoHeaders = { authorization: `Bearer ${reviewerTwoToken}` };

let app: FastifyInstance;
let db: Postgres;
let fixtureRoot: string;
let activeProfileRevisionId: string;
const reviewIds = new Set<string>();
const previousManagedRepository = process.env.AKP_MANAGED_REPO;

function profile(version: string, allowedRoles = ["REVIEWER"]) {
  return KnowledgeProfileV1.parse({
    ...NEUTRAL_KNOWLEDGE_PROFILE_V1,
    version,
    reviewPolicies: {
      ...NEUTRAL_KNOWLEDGE_PROFILE_V1.reviewPolicies,
      "neutral-review": {
        required: true,
        minimumApprovals: 2,
        allowedRoles,
      },
    },
  });
}

async function activateProfile(
  version: string,
  allowedRoles?: string[],
): Promise<string> {
  const candidate = profile(version, allowedRoles);
  const canonical = canonicalKnowledgeProfileJson(candidate);
  const hash = createHash("sha256").update(canonical).digest("hex");
  const revisionId = randomUUID();
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update knowledge_profile_revisions
          set status='SUPERSEDED',superseded_at=now(),updated_at=now()
        where vault_id=$1 and status='ACTIVE'`,
      [vaultId],
    );
    await client.query(
      `
      insert into knowledge_profile_revisions(
        id,space_id,vault_id,profile_id,version,profile_hash,canonical_profile,
        status,compatibility_class,created_by,validation_report,validated_at,activated_at
      ) values($1,$2,$3,$4,$5,$6,$7,'ACTIVE','NON_BREAKING',$8,'{}'::jsonb,now(),now())
      `,
      [
        revisionId,
        spaceId,
        vaultId,
        candidate.profileId,
        version,
        hash,
        canonical,
        adminId,
      ],
    );
    await client.query(
      "update vaults set active_knowledge_profile_revision_id=$2 where id=$1 and space_id=$3",
      [vaultId, revisionId, spaceId],
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  activeProfileRevisionId = revisionId;
  return revisionId;
}

function documentContent(type = "note"): string {
  return `---
type: ${type}
title: Review policy integration fixture
status: DRAFT
knowledge_layer: notes
---

# Review policy integration fixture

This deliberately substantive document proves durable profile-bound review
policy enforcement with multiple distinct human reviewers and a pinned profile
revision. The body is intentionally longer than the validation thin-content
threshold so the integration path exercises review governance rather than a
content warning.
`;
}

async function propose(type = "note", headers = adminHeaders) {
  const response = await app.inject({
    method: "POST",
    url: "/v1/proposals",
    headers,
    payload: {
      spaceId,
      vaultId,
      summary: `review policy ${type}`,
      changes: [
        {
          path: `knowledge/${type}/${randomUUID()}.md`,
          content: documentContent(type),
        },
      ],
    },
  });
  if (response.statusCode === 201) {
    reviewIds.add((response.json() as { reviewId: string }).reviewId);
  }
  return response;
}

async function approve(reviewId: string, headers: Record<string, string>) {
  return app.inject({
    method: "POST",
    url: `/v1/reviews/${reviewId}/decision`,
    headers: await personWebSessionHeaders(app, headers),
    payload: { decision: "APPROVE", reason: "profile policy approval" },
  });
}

async function requestChanges(
  reviewId: string,
  headers: Record<string, string>,
) {
  return app.inject({
    method: "POST",
    url: `/v1/reviews/${reviewId}/decision`,
    headers: await personWebSessionHeaders(app, headers),
    payload: {
      decision: "REQUEST_CHANGES",
      reason: "profile policy revision requested",
    },
  });
}

async function proposedPath(reviewId: string): Promise<string> {
  const result = await db.pool.query<{
    impact_manifest: { proposedChanges?: Array<{ path?: string }> };
  }>("select impact_manifest from reviews where id=$1", [reviewId]);
  const candidate = result.rows[0]?.impact_manifest.proposedChanges?.[0]?.path;
  if (!candidate) throw new Error("TEST_REVIEW_PATH_REQUIRED");
  return candidate;
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for integration tests.");
  }
  process.env.NODE_ENV = "test";
  fixtureRoot = await mkdtemp(path.join(tmpdir(), "akp-review-policy-"));
  process.env.AKP_MANAGED_REPO = path.join(fixtureRoot, "managed-repository");
  db = new Postgres(process.env.DATABASE_URL);
  await db.pool.query(
    `
    insert into vaults(
      id,space_id,canonical_path,name,read_only,current_revision,vault_key,
      local_path,visibility,enabled
    ) values($1,$2,$3,$4,true,'fixture:initial',$5,$3,'PRIVATE',true)
    `,
    [
      vaultId,
      spaceId,
      path.join(fixtureRoot, "canonical-vault"),
      "Review policy integration vault",
      `review-policy-${vaultId.slice(0, 8)}`,
    ],
  );
  await db.pool.query(
    `insert into users(id,email,display_name) values
      ($1,$2,'Review Policy One'),($3,$4,'Review Policy Two')`,
    [
      reviewerOneId,
      `${reviewerOneId}@example.test`,
      reviewerTwoId,
      `${reviewerTwoId}@example.test`,
    ],
  );
  await db.pool.query(
    `insert into memberships(user_id,space_id,role,path_prefix) values
      ($1,$3,'REVIEWER',null),($2,$3,'REVIEWER',null)`,
    [reviewerOneId, reviewerTwoId, spaceId],
  );
  await grantVaultMembership(db, {
    userId: adminId,
    vaultId,
    role: "ADMIN",
    pathPrefix: null,
    permissions: [
      "knowledge:read",
      "source:read",
      "knowledge:propose",
      "knowledge:review",
      "admin",
    ],
  });
  for (const reviewerId of [reviewerOneId, reviewerTwoId]) {
    await grantVaultMembership(db, {
      userId: reviewerId,
      vaultId,
      role: "REVIEWER",
      pathPrefix: null,
      permissions: ["knowledge:read", "source:read", "knowledge:review"],
    });
  }
  const tokenRows = [
    {
      userId: adminId,
      token: adminToken,
      label: "review policy admin",
      permissions: [
        "knowledge:read",
        "source:read",
        "knowledge:propose",
        "knowledge:review",
        "admin",
      ],
    },
    {
      userId: reviewerOneId,
      token: reviewerOneToken,
      label: "review policy one",
      permissions: ["knowledge:read", "source:read", "knowledge:review"],
    },
    {
      userId: reviewerTwoId,
      token: reviewerTwoToken,
      label: "review policy two",
      permissions: ["knowledge:read", "source:read", "knowledge:review"],
    },
  ];
  for (const tokenRow of tokenRows) {
    await db.pool.query(
      `insert into api_tokens(user_id,token_hash,label,scopes)
       values($1,$2,$3,$4::jsonb)`,
      [
        tokenRow.userId,
        tokenHash(tokenRow.token),
        tokenRow.label,
        JSON.stringify({
          spaces: [
            { spaceId, pathPrefix: null, permissions: tokenRow.permissions },
          ],
        }),
      ],
    );
  }
  await activateProfile("1.0.1-review-policy");
  const module = await import("../src/server.js");
  app = module.buildServer();
});

afterAll(async () => {
  if (app) await app.close();
  if (db) {
    const ids = [...reviewIds];
    if (ids.length) {
      await db.pool.query(
        "delete from audit_events where resource_type='review' and resource_id=any($1::text[])",
        [ids],
      );
      await db.pool.query(
        "delete from error_book where metadata->>'reviewId'=any($1::text[])",
        [ids],
      );
      await db.pool.query("delete from reviews where id=any($1::uuid[])", [
        ids,
      ]);
    }
    await db.pool.query(
      "delete from api_tokens where token_hash=any($1::text[])",
      [
        [
          tokenHash(adminToken),
          tokenHash(reviewerOneToken),
          tokenHash(reviewerTwoToken),
        ],
      ],
    );
    await db.close();
  }
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
  if (previousManagedRepository === undefined) {
    delete process.env.AKP_MANAGED_REPO;
  } else {
    process.env.AKP_MANAGED_REPO = previousManagedRepository;
  }
});

describe("KnowledgeProfile review policy integration", () => {
  it("requires allowed roles and two distinct reviewers before publication", async () => {
    const proposed = await propose("note");
    expect(proposed.statusCode).toBe(201);
    const reviewId = (proposed.json() as { reviewId: string }).reviewId;
    const persisted = await db.pool.query<{
      impact_manifest: Record<string, unknown>;
    }>("select impact_manifest from reviews where id=$1", [reviewId]);
    expect(persisted.rows[0]?.impact_manifest).toMatchObject({
      reviewKinds: ["note"],
      reviewPolicyPinned: true,
      reviewPolicy: {
        minimumApprovals: 2,
        allowedRoles: ["REVIEWER"],
        profileRevisionId: activeProfileRevisionId,
      },
    });

    const adminApproval = await approve(reviewId, adminHeaders);
    expect(adminApproval.statusCode).toBe(403);
    expect(adminApproval.json()).toMatchObject({
      code: "REVIEW_ROLE_NOT_ALLOWED",
    });

    const first = await approve(reviewId, reviewerOneHeaders);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      status: "PENDING",
      approvalProgress: { count: 1, minimumApprovals: 2 },
    });
    const duplicate = await approve(reviewId, reviewerOneHeaders);
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json()).toMatchObject({
      status: "PENDING",
      approvalProgress: { count: 1, minimumApprovals: 2, duplicate: true },
    });
    const beforeFinal = await db.pool.query<{ status: string }>(
      "select status from reviews where id=$1",
      [reviewId],
    );
    expect(beforeFinal.rows[0]?.status).toBe("PENDING");

    const second = await approve(reviewId, reviewerTwoHeaders);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({
      status: "APPROVED",
      approvalProgress: { count: 2, minimumApprovals: 2 },
    });
    const approvals = await db.pool.query<{ count: number }>(
      "select count(distinct reviewer_id)::int count from review_approvals where review_id=$1",
      [reviewId],
    );
    expect(approvals.rows[0]?.count).toBe(2);
  });

  it("fails closed when the active profile revision changes after review creation", async () => {
    const proposed = await propose("note");
    expect(proposed.statusCode).toBe(201);
    const reviewId = (proposed.json() as { reviewId: string }).reviewId;
    await activateProfile("1.0.2-review-policy");

    const stale = await approve(reviewId, reviewerOneHeaders);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: "REVIEW_PROFILE_STALE" });
    const approvals = await db.pool.query<{ count: number }>(
      "select count(*)::int count from review_approvals where review_id=$1",
      [reviewId],
    );
    expect(approvals.rows[0]?.count).toBe(0);
  });

  it("rejects a direct proposal kind not declared by the durable profile", async () => {
    const response = await propose("rule");
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      code: "KNOWLEDGE_PROFILE_KIND_NOT_ALLOWED",
      kind: "rule",
    });
  });

  it("revalidates revised kinds instead of reusing the original review policy", async () => {
    const proposed = await propose("note");
    expect(proposed.statusCode).toBe(201);
    const reviewId = (proposed.json() as { reviewId: string }).reviewId;
    const path = await proposedPath(reviewId);
    const before = await db.pool.query<{
      head_commit: string;
      impact_manifest: Record<string, unknown>;
    }>("select head_commit,impact_manifest from reviews where id=$1", [
      reviewId,
    ]);

    const requested = await requestChanges(reviewId, reviewerOneHeaders);
    expect(requested.statusCode).toBe(200);
    expect(requested.json()).toMatchObject({ status: "CHANGES_REQUESTED" });

    const revised = await app.inject({
      method: "POST",
      url: `/v1/reviews/${reviewId}/revise`,
      headers: await personWebSessionHeaders(app, adminHeaders),
      payload: {
        summary: "attempt disallowed kind revision",
        changes: [{ path, content: documentContent("rule") }],
      },
    });
    expect(revised.statusCode).toBe(422);
    expect(revised.json()).toMatchObject({
      code: "KNOWLEDGE_PROFILE_KIND_NOT_ALLOWED",
      kind: "rule",
    });

    const after = await db.pool.query<{
      head_commit: string;
      impact_manifest: Record<string, unknown>;
    }>("select head_commit,impact_manifest from reviews where id=$1", [
      reviewId,
    ]);
    expect(after.rows[0]?.head_commit).toBe(before.rows[0]?.head_commit);
    expect(after.rows[0]?.impact_manifest).toMatchObject({
      reviewKinds: ["note"],
      reviewPolicy: { profileRevisionId: activeProfileRevisionId },
    });
  });

  it("pins new v0.3-default proposals so later profile activation makes them stale", async () => {
    await db.pool.query(
      "update vaults set active_knowledge_profile_revision_id=null where id=$1 and space_id=$2",
      [vaultId, spaceId],
    );
    await db.pool.query(
      `update knowledge_profile_revisions
          set status='SUPERSEDED',superseded_at=now(),updated_at=now()
        where vault_id=$1 and status='ACTIVE'`,
      [vaultId],
    );

    const proposed = await propose("rule");
    expect(proposed.statusCode).toBe(201);
    const reviewId = (proposed.json() as { reviewId: string }).reviewId;
    const persisted = await db.pool.query<{
      impact_manifest: Record<string, unknown>;
    }>("select impact_manifest from reviews where id=$1", [reviewId]);
    expect(persisted.rows[0]?.impact_manifest).toMatchObject({
      reviewKinds: ["rule"],
      reviewPolicyPinned: true,
      reviewPolicy: {
        profileSource: "V03_DEFAULT",
        profileRevisionId: null,
      },
    });

    await activateProfile("1.0.3-default-stale");
    const stale = await approve(reviewId, reviewerOneHeaders);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: "REVIEW_PROFILE_STALE" });
  });

  it("rejects source-summary as a direct semantic proposal under the v0.3 default profile", async () => {
    await db.pool.query(
      "update vaults set active_knowledge_profile_revision_id=null where id=$1 and space_id=$2",
      [vaultId, spaceId],
    );
    await db.pool.query(
      `update knowledge_profile_revisions
          set status='SUPERSEDED',superseded_at=now(),updated_at=now()
        where vault_id=$1 and status='ACTIVE'`,
      [vaultId],
    );

    const proposed = await propose("source-summary");
    expect(proposed.statusCode).toBe(422);
    expect(proposed.json()).toMatchObject({
      code: "KNOWLEDGE_PROFILE_KIND_NOT_ALLOWED",
      kind: "source-summary",
    });

    await activateProfile("1.0.3-source-summary-guard");
  });

  it("rebinds an explicit revision to the current profile policy snapshot", async () => {
    const proposed = await propose("note");
    expect(proposed.statusCode).toBe(201);
    const reviewId = (proposed.json() as { reviewId: string }).reviewId;
    const path = await proposedPath(reviewId);
    const requested = await requestChanges(reviewId, reviewerOneHeaders);
    expect(requested.statusCode).toBe(200);

    const newRevisionId = await activateProfile("1.0.4-review-rebind");
    const revised = await app.inject({
      method: "POST",
      url: `/v1/reviews/${reviewId}/revise`,
      headers: await personWebSessionHeaders(app, adminHeaders),
      payload: {
        summary: "rebind review to current profile",
        changes: [{ path, content: documentContent("note") }],
      },
    });
    expect(revised.statusCode).toBe(200);

    const persisted = await db.pool.query<{
      impact_manifest: Record<string, unknown>;
    }>("select impact_manifest from reviews where id=$1", [reviewId]);
    expect(persisted.rows[0]?.impact_manifest).toMatchObject({
      reviewKinds: ["note"],
      reviewPolicyPinned: true,
      reviewPolicy: {
        minimumApprovals: 2,
        allowedRoles: ["REVIEWER"],
        profileRevisionId: newRevisionId,
      },
    });
  });
  it("revalidates a compiler review with the exact material kind snapshot", () => {
    const state = reviewPolicyState({
      impact_manifest: {
        reviewContext: {
          reviewKinds: ["note"],
          knowledgeCandidates: [{ kind: "note" }, { kind: "procedure" }],
          reviewPolicy: {
            required: true,
            minimumApprovals: 2,
            allowedRoles: ["REVIEWER"],
            profileSource: "DURABLE_REVISION",
            profileRevisionId: activeProfileRevisionId,
            profileHash: "a".repeat(64),
            profileId: "neutral-notes",
            profileVersion: "1.0.1-review-policy",
          },
        },
      },
    });
    expect(state.kinds).toEqual(["note"]);
  });

  it("keeps agents from approving their own side's proposals unless the policy allows it", async () => {
    await activateProfile("1.0.8-self-approval", ["ARCHITECT"]);
    const permissions = [
      "knowledge:read",
      "source:read",
      "knowledge:propose",
      "knowledge:review",
    ];
    const tokens: string[] = [];
    const createOwner = async () => {
      const id = randomUUID();
      const token = `self-approval-${randomUUID()}`;
      tokens.push(tokenHash(token));
      await db.pool.query(
        "insert into users(id,email,display_name) values($1,$2,'Agent owner')",
        [id, `${id}@example.test`],
      );
      await db.pool.query(
        "insert into memberships(user_id,space_id,role,path_prefix) values($1,$2,'ARCHITECT',null)",
        [id, spaceId],
      );
      await grantVaultMembership(db, {
        userId: id,
        vaultId,
        role: "ARCHITECT",
        pathPrefix: null,
      });
      await db.pool.query(
        `insert into api_tokens(user_id,token_hash,label,scopes)
         values($1,$2,'self approval',$3::jsonb)`,
        [
          id,
          tokenHash(token),
          JSON.stringify({
            spaces: [{ spaceId, pathPrefix: null, permissions }],
          }),
        ],
      );
      const headers = { authorization: `Bearer ${token}` };
      const session = await app.inject({
        method: "POST",
        url: "/v1/sessions",
        headers,
        payload: {
          spaceId,
          vaultId,
          purpose: "Self-approval",
          contextBudget: 2048,
        },
      });
      expect(session.statusCode, session.body).toBe(201);
      const issueAgent = async () => {
        const issued = await app.inject({
          method: "POST",
          url: `/v1/sessions/${String(session.json().id)}/agent-processes`,
          headers,
          payload: {
            label: "Reviewer agent",
            allowedActions: [
              "knowledge:read",
              "knowledge:propose",
              "knowledge:review",
            ],
          },
        });
        expect(issued.statusCode, issued.body).toBe(201);
        return {
          id: String(issued.json().principal.id),
          headers: { authorization: `Bearer ${String(issued.json().token)}` },
        };
      };
      return { id, headers, issueAgent };
    };
    const decide = (
      reviewId: string,
      headers: Record<string, string>,
      decision = "APPROVE",
    ) =>
      app.inject({
        method: "POST",
        url: `/v1/reviews/${reviewId}/decision`,
        headers,
        payload: { decision, reason: "agent decision" },
      });
    const policy = async (action: string, agentPrincipalId: string | null) => {
      const response = await app.inject({
        method: "PUT",
        url: "/v1/team-policies",
        headers: await personWebSessionHeaders(app, adminHeaders),
        payload: {
          spaceId,
          vaultId,
          agentPrincipalId,
          action,
          decision: "ALLOW",
        },
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json() as { warning?: string };
    };
    const proposalBy = async (headers: Record<string, string>) => {
      const response = await propose("note", headers);
      expect(response.statusCode, response.body).toBe(201);
      return String(response.json().reviewId);
    };
    const ownerA = await createOwner();
    const ownerB = await createOwner();
    const a1 = await ownerA.issueAgent();
    const a2 = await ownerA.issueAgent();
    const b1 = await ownerB.issueAgent();
    await policy("REVIEW_DECISION", null);

    const byAgent = await proposalBy(a1.headers);
    const byOwner = await proposalBy(ownerA.headers);
    for (const [reviewId, agent] of [
      [byAgent, a1], // itself
      [byAgent, a2], // another agent of the same owner
      [byOwner, a1], // its owner
    ] as const) {
      const refused = await decide(reviewId, agent.headers);
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json().code).toBe("REVIEW_SELF_APPROVAL_DENIED");
    }
    const denied = await db.pool.query<{ principal_id: string }>(
      `select principal_id::text from audit_events
        where resource_id=$1 and action='review.agent_self_approval_denied'
        order by created_at`,
      [byAgent],
    );
    expect(denied.rows.map((row) => row.principal_id)).toEqual([a1.id, a2.id]);

    // Another owner's agent may approve; its owner then adds nothing.
    expect((await decide(byAgent, b1.headers)).json()).toMatchObject({
      status: "PENDING",
      approvalProgress: { count: 1, minimumApprovals: 2, duplicate: false },
    });
    expect((await approve(byAgent, ownerB.headers)).json()).toMatchObject({
      status: "PENDING",
      approvalProgress: { count: 1, duplicate: true },
    });
    // A person approving their own proposal is not restricted.
    expect((await approve(byOwner, ownerA.headers)).json()).toMatchObject({
      approvalProgress: { count: 1, duplicate: false },
    });

    // Allowed for one agent only, and still one approval for the owner side.
    const allowed = await policy("REVIEW_SELF_APPROVAL", a1.id);
    expect(allowed.warning).toContain("WARNING");
    const own = await proposalBy(a1.headers);
    expect((await decide(own, a1.headers)).json()).toMatchObject({
      status: "PENDING",
      approvalProgress: { count: 1, duplicate: false },
    });
    expect((await decide(own, a2.headers)).json().code).toBe(
      "REVIEW_SELF_APPROVAL_DENIED",
    );
    expect((await approve(own, ownerA.headers)).json()).toMatchObject({
      status: "PENDING",
      approvalProgress: { count: 1, duplicate: true },
    });
    const recorded = await db.pool.query<{ self: boolean | null }>(
      `select (metadata->>'agentSelfApproval')::boolean self from audit_events
        where resource_id=$1 and action='review.approval_recorded'
        order by created_at`,
      [own],
    );
    expect(recorded.rows.map((row) => row.self)).toEqual([true, null]);

    // Rejecting one's own side stays allowed while self-approval is denied.
    const rejected = await decide(byOwner, a2.headers, "REJECT");
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(rejected.json().status).toBe("REJECTED");
    await db.pool.query(
      "delete from api_tokens where token_hash=any($1::text[])",
      [tokens],
    );
  });
});
