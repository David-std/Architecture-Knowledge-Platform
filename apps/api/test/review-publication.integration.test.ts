import { createHash, randomUUID } from "node:crypto";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import { GitKnowledgeStore } from "@akp/git-store";
import { personWebSessionHeaders } from "./support/person-web-session.js";

const execFileAsync = promisify(execFile);

const defaultSpace = "00000000-0000-0000-0000-000000000003";
const admin = "00000000-0000-0000-0000-000000000002";
const token = `review-publication-integration-${randomUUID()}`;
const tokenHash = createHash("sha256").update(token).digest("hex");
const headers = { authorization: `Bearer ${token}` };
const maintenanceToken = `review-maintenance-${randomUUID()}`;
const maintenanceTokenHash = createHash("sha256")
  .update(maintenanceToken)
  .digest("hex");
const maintenanceHeaders = {
  authorization: `Bearer ${maintenanceToken}`,
};

let app: FastifyInstance;
let db: Postgres;
let fixtureRoot: string;
let defaultVault: string;
let createdVault = false;
let maintenancePrincipalId = "";
const createdReviewIds = new Set<string>();
const previousManagedRepository = process.env.AKP_MANAGED_REPO;

async function pathExists(candidate: string): Promise<boolean> {
  try {
    await access(candidate);
    return true;
  } catch {
    return false;
  }
}

function repositoryFor(testName: string): string {
  const repository = path.join(fixtureRoot, testName, "managed-repository");
  process.env.AKP_MANAGED_REPO = repository;
  return repository;
}

function documentContent(id = `TEST-REVIEW-${randomUUID()}`): string {
  return `---
id: ${id}
type: rule
title: Review publication integration fixture
status: ACTIVE
knowledge_layer: rules
---

# Review publication fixture

This deliberately substantive document exercises the isolated draft and
publication workflow through the real Fastify route, PostgreSQL transaction,
and managed Git repository. It is disposable test content.
`;
}

async function git(workingDirectory: string, args: string[]): Promise<string> {
  const result = await execFileAsync("git", ["-C", workingDirectory, ...args], {
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  });
  return String(result.stdout).trim();
}

async function propose(repository: string, label: string) {
  const relativePath = `integration/reviews/${label}-${randomUUID()}.md`;
  const response = await app.inject({
    method: "POST",
    url: "/v1/proposals",
    headers,
    payload: {
      spaceId: defaultSpace,
      vaultId: defaultVault,
      summary: `integration review ${label}`,
      changes: [{ path: relativePath, content: documentContent() }],
    },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as {
    reviewId: string;
    branchName: string;
    headCommit: string;
    status: string;
  };
  expect(body.status).toBe("PENDING");
  createdReviewIds.add(body.reviewId);
  return { ...body, relativePath, repository };
}

async function decide(
  reviewId: string,
  decision: "APPROVE" | "REJECT" | "REQUEST_CHANGES",
  reason: string,
) {
  return app.inject({
    method: "POST",
    url: `/v1/reviews/${reviewId}/decision`,
    headers: await personWebSessionHeaders(app, headers),
    payload: { decision, reason },
  });
}

/** Move a draft branch's tip behind the review's back. */
async function mutateDraftTip(
  repository: string,
  branchName: string,
): Promise<void> {
  const tip = (await git(repository, ["rev-parse", branchName])).trim();
  const moved = (
    await git(repository, [
      "-c",
      "user.name=Architecture Knowledge Platform",
      "-c",
      "user.email=akp@localhost",
      "commit-tree",
      `${tip}^{tree}`,
      "-p",
      tip,
      "-m",
      "test: mutate draft branch tip",
    ])
  ).trim();
  await git(repository, ["update-ref", `refs/heads/${branchName}`, moved]);
}

async function branchExists(
  repository: string,
  branchName: string,
): Promise<boolean> {
  return (
    (await git(repository, ["branch", "--list", branchName])).trim() !== ""
  );
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for integration tests.");
  }
  process.env.NODE_ENV = "test";
  fixtureRoot = await mkdtemp(path.join(tmpdir(), "akp-review-publication-"));
  db = new Postgres(process.env.DATABASE_URL);
  const vault = await db.pool.query<{ id: string }>(
    "select id from vaults where space_id=$1 and enabled=true order by created_at limit 1",
    [defaultSpace],
  );
  defaultVault = vault.rows[0]?.id ?? randomUUID();
  createdVault = !vault.rows[0];
  if (createdVault) {
    await db.pool.query(
      `insert into vaults(
         id,space_id,canonical_path,name,read_only,current_revision,
         vault_key,local_path,visibility,enabled
       ) values($1,$2,$3,$4,true,$5,$6,$3,'PRIVATE',true)`,
      [
        defaultVault,
        defaultSpace,
        path.join(fixtureRoot, "canonical-vault"),
        "Review publication integration vault",
        "fixture:initial",
        `review-fixture-${defaultVault.slice(0, 8)}`,
      ],
    );
  }
  // A PRIVATE vault grants nothing by space membership alone, so this fixture
  // needs its own explicit grant. Without it the file only passed when another
  // integration file had already granted membership on the vault it happened to
  // select, which made a run against a fresh database order-dependent.
  await grantVaultMembership(db, {
    userId: admin,
    vaultId: defaultVault,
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
  await db.pool.query(
    `
    insert into api_tokens(user_id,token_hash,label,scopes)
    values($1,$2,$3,$4::jsonb)
    `,
    [
      admin,
      tokenHash,
      "review publication integration",
      JSON.stringify({
        spaces: [
          {
            spaceId: defaultSpace,
            pathPrefix: null,
            permissions: [
              "knowledge:read",
              "source:read",
              "knowledge:propose",
              "knowledge:review",
              "admin",
            ],
          },
        ],
      }),
    ],
  );
  const humanPrincipal = await db.pool.query<{ id: string }>(
    "select id from principals where kind='HUMAN' and user_id=$1",
    [admin],
  );
  const parentPrincipalId = humanPrincipal.rows[0]?.id;
  if (!parentPrincipalId) {
    throw new Error("review fixture human principal missing");
  }
  const maintenancePrincipal = await db.pool.query<{
    id: string;
    policy_revision: number;
  }>(
    `insert into principals(
       kind,user_id,parent_principal_id,vault_id,display_name,allowed_actions
     ) values(
       'MAINTENANCE_JOB',$1,$2,$3,$4,array['knowledge:read']::text[]
     )
     returning id,policy_revision`,
    [
      admin,
      parentPrincipalId,
      defaultVault,
      "Review publication maintenance adversary",
    ],
  );
  maintenancePrincipalId = String(maintenancePrincipal.rows[0]?.id ?? "");
  if (!maintenancePrincipalId) {
    throw new Error("maintenance principal fixture create failed");
  }
  await db.pool.query(
    `insert into principal_credentials(
       principal_id,user_id,token_hash,label,scopes,allowed_actions,
       policy_revision,expires_at
     ) values(
       $1,$2,$3,$4,$5::jsonb,array['knowledge:read']::text[],$6,
       now()+interval '1 hour'
     )`,
    [
      maintenancePrincipalId,
      admin,
      maintenanceTokenHash,
      "review maintenance adversary",
      JSON.stringify({
        spaces: [
          {
            spaceId: defaultSpace,
            pathPrefix: null,
            permissions: ["knowledge:read", "knowledge:review", "admin"],
          },
        ],
      }),
      Number(maintenancePrincipal.rows[0]?.policy_revision ?? 1),
    ],
  );

  const module = await import("../src/server.js");
  app = module.buildServer();
});

afterAll(async () => {
  if (app) await app.close();
  if (db) {
    const ids = [...createdReviewIds];
    if (ids.length) {
      await db.pool.query(
        "delete from audit_events where resource_type='review' and resource_id=any($1::text[])",
        [ids],
      );
      await db.pool.query(
        "delete from error_book where metadata->>'reviewId'=any($1::text[])",
        [ids],
      );
      await db.pool.query(
        "delete from review_comments where review_id=any($1::uuid[])",
        [ids],
      );
      // Publication events are append-only evidence.  Tests must never
      // delete them: the database trigger deliberately rejects mutations of
      // event_outbox and its delivery history.  The test resources are
      // uniquely identified, so those durable records remain traceable
      // without affecting later fixtures.
      await db.pool.query("delete from reviews where id=any($1::uuid[])", [
        ids,
      ]);
    }
    await db.pool.query(
      "delete from principal_credentials where token_hash=$1",
      [maintenanceTokenHash],
    );
    if (maintenancePrincipalId) {
      await db.pool.query("delete from principals where id=$1", [
        maintenancePrincipalId,
      ]);
    }
    await db.pool.query("delete from api_tokens where token_hash=$1", [
      tokenHash,
    ]);
    if (createdVault) {
      // Only the grant this file created is removed, so a pre-existing
      // environment is left exactly as it was found.
      await db.pool.query(
        "delete from vault_memberships where user_id=$1 and vault_id=$2",
        [admin, defaultVault],
      );
    }
    await db.close();
  }
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
  if (previousManagedRepository === undefined) {
    delete process.env.AKP_MANAGED_REPO;
  } else {
    process.env.AKP_MANAGED_REPO = previousManagedRepository;
  }
});

describe("review publication integration", () => {
  it("rejects an invalid proposal before creating a repository, branch, or worktree", async () => {
    const repository = repositoryFor("invalid-proposal");
    const response = await app.inject({
      method: "POST",
      url: "/v1/proposals",
      headers,
      payload: {
        spaceId: defaultSpace,
        vaultId: defaultVault,
        summary: "invalid review fixture",
        changes: [
          {
            path: "integration/invalid.md",
            content: "---\ntype: rule\n---\ninvalid frontmatter",
          },
        ],
      },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: "DRAFT_VALIDATION_FAILED" });
    expect(await pathExists(repository)).toBe(false);
    expect(await pathExists(`${repository}-drafts`)).toBe(false);
  });

  it("rejects duplicate proposal paths before creating any Git draft", async () => {
    const repository = repositoryFor("duplicate-paths");
    const relativePath = "integration/duplicate.md";
    const response = await app.inject({
      method: "POST",
      url: "/v1/proposals",
      headers,
      payload: {
        spaceId: defaultSpace,
        summary: "duplicate review fixture",
        changes: [
          { path: relativePath, content: documentContent("TEST-DUPLICATE-A") },
          { path: relativePath, content: documentContent("TEST-DUPLICATE-B") },
        ],
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      code: "DUPLICATE_PROPOSAL_PATH",
      paths: [relativePath],
    });
    expect(await pathExists(repository)).toBe(false);
    expect(await pathExists(`${repository}-drafts`)).toBe(false);
  });

  it("denies a maintenance principal that attempts to publish a pending review", async () => {
    const repository = repositoryFor("maintenance-publish-denied");
    const proposal = await propose(repository, "maintenance-publish-denied");

    const identity = await app.inject({
      method: "GET",
      url: "/v1/auth/session",
      headers: maintenanceHeaders,
    });
    expect(identity.statusCode).toBe(200);
    expect(identity.json()).toMatchObject({
      actor: {
        principalId: maintenancePrincipalId,
        principalKind: "MAINTENANCE_JOB",
      },
    });

    const before = await db.pool.query<{ count: number }>(
      `select count(*)::int count
         from event_outbox
        where resource_id=$1
          and event_type in ('KnowledgePublished','CorpusRevisionPublished')`,
      [proposal.reviewId],
    );

    const attempted = await app.inject({
      method: "POST",
      url: `/v1/reviews/${proposal.reviewId}/decision`,
      headers: maintenanceHeaders,
      payload: {
        decision: "APPROVE",
        reason: "maintenance agent must not publish",
      },
    });
    expect(attempted.statusCode).toBe(403);
    expect(attempted.json()).toEqual({
      code: "MAINTENANCE_PRINCIPAL_MUTATION_DENIED",
    });

    const persisted = await db.pool.query<{
      status: string;
      merged_commit: string | null;
    }>("select status,merged_commit from reviews where id=$1", [
      proposal.reviewId,
    ]);
    expect(persisted.rows[0]).toMatchObject({
      status: "PENDING",
      merged_commit: null,
    });

    const after = await db.pool.query<{ count: number }>(
      `select count(*)::int count
         from event_outbox
        where resource_id=$1
          and event_type in ('KnowledgePublished','CorpusRevisionPublished')`,
      [proposal.reviewId],
    );
    expect(after.rows[0]?.count).toBe(before.rows[0]?.count ?? 0);
  });

  it("commits approval and outbox events without synchronously indexing the vault", async () => {
    const repository = repositoryFor("approval-outbox");
    const proposal = await propose(repository, "approval-outbox");
    const response = await decide(
      proposal.reviewId,
      "APPROVE",
      "publish and queue durable indexing",
    );
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id: proposal.reviewId,
      status: "APPROVED",
      indexing: "PENDING",
    });

    const persisted = await db.pool.query<{
      status: string;
      merged_commit: string | null;
    }>("select status,merged_commit from reviews where id=$1", [
      proposal.reviewId,
    ]);
    expect(persisted.rows[0]).toMatchObject({
      status: "APPROVED",
      merged_commit: expect.any(String),
    });

    const events = await db.pool.query<{
      event_id: string;
      event_type: string;
      vault_id: string;
      causation_id: string | null;
    }>(
      "select event_id,event_type,vault_id,causation_id from event_outbox where resource_id=$1",
      [proposal.reviewId],
    );
    const eventTypes = events.rows.map((row) => row.event_type).sort();
    expect(eventTypes).toEqual(
      [
        "KnowledgePublished",
        "CorpusRevisionPublished",
        "LexicalIndexUpdateRequested",
        "VectorIndexUpdateRequested",
        "GraphIndexUpdateRequested",
        "ContextPackInvalidationRequested",
        "ImpactedEvalRunRequested",
      ].sort(),
    );
    expect(events.rows.every((row) => row.vault_id === defaultVault)).toBe(
      true,
    );
    const published = events.rows.find(
      (row) => row.event_type === "KnowledgePublished",
    );
    const corpus = events.rows.find(
      (row) => row.event_type === "CorpusRevisionPublished",
    );
    expect(published?.causation_id).toBeNull();
    expect(corpus?.causation_id).toBe(published?.event_id);
    expect(
      events.rows
        .filter((row) => row.event_type.endsWith("Requested"))
        .every((row) => row.causation_id === corpus?.event_id),
    ).toBe(true);

    const indexed = await db.pool.query<{ count: number }>(
      "select count(*)::int count from knowledge_documents where vault_id=$1 and path=$2",
      [defaultVault, `managed/${proposal.relativePath}`],
    );
    expect(indexed.rows[0]?.count).toBe(0);
  });

  it("serializes concurrent approval publication and emits one publication lifecycle", async () => {
    const repository = repositoryFor("concurrent-approval");
    const proposal = await propose(repository, "concurrent-approval");

    const responses = await Promise.all([
      decide(proposal.reviewId, "APPROVE", "concurrent approval A"),
      decide(proposal.reviewId, "APPROVE", "concurrent approval B"),
    ]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      200, 409,
    ]);
    const conflict = responses.find((response) => response.statusCode === 409);
    expect([
      "PUBLICATION_LOCKED",
      "REVIEW_ALREADY_DECIDED",
      "REVIEW_APPROVAL_CONTEXT_CHANGED",
    ]).toContain(conflict?.json().code);

    const persisted = await db.pool.query<{
      status: string;
      merged_commit: string | null;
    }>("select status,merged_commit from reviews where id=$1", [
      proposal.reviewId,
    ]);
    expect(persisted.rows[0]).toMatchObject({
      status: "APPROVED",
      merged_commit: expect.any(String),
    });

    const events = await db.pool.query<{
      event_type: string;
      count: number;
    }>(
      `select event_type,count(*)::int count
         from event_outbox
        where resource_id=$1
          and event_type=any($2::text[])
        group by event_type
        order by event_type`,
      [
        proposal.reviewId,
        [
          "KnowledgePublished",
          "CorpusRevisionPublished",
          "LexicalIndexUpdateRequested",
          "VectorIndexUpdateRequested",
          "GraphIndexUpdateRequested",
          "ContextPackInvalidationRequested",
          "ImpactedEvalRunRequested",
        ],
      ],
    );
    expect(
      Object.fromEntries(events.rows.map((row) => [row.event_type, row.count])),
    ).toEqual({
      KnowledgePublished: 1,
      CorpusRevisionPublished: 1,
      LexicalIndexUpdateRequested: 1,
      VectorIndexUpdateRequested: 1,
      GraphIndexUpdateRequested: 1,
      ContextPackInvalidationRequested: 1,
      ImpactedEvalRunRequested: 1,
    });
  });

  it("preserves review feedback, creates a new validated draft revision, resubmits, and approves it", async () => {
    const repository = repositoryFor("requested-changes");
    const proposal = await propose(repository, "requested-changes");

    const comment = await app.inject({
      method: "POST",
      url: `/v1/reviews/${proposal.reviewId}/comments`,
      headers,
      payload: {
        body: "Clarify the operational invariant before publication.",
        path: proposal.relativePath,
        line: 12,
      },
    });
    expect(comment.statusCode).toBe(201);

    const requested = await decide(
      proposal.reviewId,
      "REQUEST_CHANGES",
      "Apply the reviewer feedback",
    );
    expect(requested.statusCode).toBe(200);
    expect(requested.json()).toMatchObject({
      id: proposal.reviewId,
      status: "CHANGES_REQUESTED",
    });
    expect(await branchExists(repository, proposal.branchName)).toBe(true);

    const expandedPath = `integration/reviews/unreviewed-${randomUUID()}.md`;
    const expanded = await app.inject({
      method: "POST",
      url: `/v1/reviews/${proposal.reviewId}/revise`,
      headers: await personWebSessionHeaders(app, headers),
      payload: {
        changes: [
          { path: proposal.relativePath, content: documentContent() },
          { path: expandedPath, content: documentContent() },
        ],
      },
    });
    expect(expanded.statusCode).toBe(400);
    expect(expanded.json()).toMatchObject({
      code: "REVISION_PATH_SET_CHANGED",
    });
    expect(await branchExists(repository, proposal.branchName)).toBe(true);

    const corrected = `${documentContent("TEST-REVISED-DRAFT")}
## Corrected invariant

The corrected draft explicitly preserves review feedback and cannot bypass
validation, resubmission, or human approval.
`;
    const revised = await app.inject({
      method: "POST",
      url: `/v1/reviews/${proposal.reviewId}/revise`,
      headers: await personWebSessionHeaders(app, headers),
      payload: {
        summary: "Apply requested review correction",
        changes: [
          {
            path: proposal.relativePath,
            content: corrected,
            reason: "Reviewer requested an explicit invariant",
          },
        ],
      },
    });
    expect(revised.statusCode).toBe(200);
    const revisedBody = revised.json() as {
      status: string;
      branch_name: string;
      head_commit: string;
      draftRevision: number;
    };
    expect(revisedBody).toMatchObject({
      status: "CHANGES_REQUESTED",
      draftRevision: 2,
    });
    expect(revisedBody.branch_name).not.toBe(proposal.branchName);
    expect(revisedBody.head_commit).not.toBe(proposal.headCommit);
    expect(await branchExists(repository, proposal.branchName)).toBe(false);

    const resubmitted = await app.inject({
      method: "POST",
      url: `/v1/reviews/${proposal.reviewId}/submit`,
      headers: await personWebSessionHeaders(app, headers),
      payload: {},
    });
    expect(resubmitted.statusCode).toBe(200);
    expect(resubmitted.json()).toMatchObject({ status: "PENDING" });

    const approved = await decide(
      proposal.reviewId,
      "APPROVE",
      "Correction verified against the feedback",
    );
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({ status: "APPROVED" });
    expect(
      await new GitKnowledgeStore(repository).showFile(
        await new GitKnowledgeStore(repository).revision(),
        proposal.relativePath,
      ),
    ).toContain("Corrected invariant");

    const stored = await db.pool.query<{
      status: string;
      impact_manifest: { draftRevision?: number };
      comment_count: number;
    }>(
      `select r.status,r.impact_manifest,
              (select count(*)::int from review_comments c where c.review_id=r.id) comment_count
         from reviews r where r.id=$1`,
      [proposal.reviewId],
    );
    expect(stored.rows[0]).toMatchObject({
      status: "APPROVED",
      impact_manifest: { draftRevision: 2 },
      comment_count: 1,
    });
  });

  it("does not let a second reject or approve overwrite the first decision", async () => {
    const repository = repositoryFor("atomic-decision");
    const proposal = await propose(repository, "atomic");

    const first = await decide(proposal.reviewId, "REJECT", "first decision");
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      id: proposal.reviewId,
      status: "REJECTED",
    });

    const secondReject = await decide(
      proposal.reviewId,
      "REJECT",
      "attempted overwrite",
    );
    expect(secondReject.statusCode).toBe(409);
    expect(secondReject.json()).toMatchObject({
      code: "REVIEW_ALREADY_DECIDED",
      status: "REJECTED",
    });

    const secondApprove = await decide(
      proposal.reviewId,
      "APPROVE",
      "attempted approve after reject",
    );
    expect(secondApprove.statusCode).toBe(409);
    expect(secondApprove.json()).toMatchObject({
      code: "REVIEW_ALREADY_DECIDED",
      status: "REJECTED",
    });

    const stored = await db.pool.query<{
      status: string;
      decision_reason: string;
    }>("select status,decision_reason from reviews where id=$1", [
      proposal.reviewId,
    ]);
    expect(stored.rows[0]).toMatchObject({
      status: "REJECTED",
      decision_reason: "first decision",
    });
  });

  it("returns a publication conflict when the draft branch tip changes after proposal", async () => {
    const repository = repositoryFor("mutated-tip");
    const proposal = await propose(repository, "mutated-tip");
    expect(await branchExists(repository, proposal.branchName)).toBe(true);

    const mainBefore = await new GitKnowledgeStore(repository).revision();
    await mutateDraftTip(repository, proposal.branchName);

    try {
      const response = await decide(
        proposal.reviewId,
        "APPROVE",
        "approval must reject a stale branch tip",
      );
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ code: "PUBLICATION_CONFLICT" });
      expect(await new GitKnowledgeStore(repository).revision()).toBe(
        mainBefore,
      );

      const stored = await db.pool.query<{
        status: string;
        merged_commit: string | null;
      }>("select status,merged_commit from reviews where id=$1", [
        proposal.reviewId,
      ]);
      expect(stored.rows[0]).toMatchObject({
        status: "CHANGES_REQUESTED",
        merged_commit: null,
      });
    } finally {
      await new GitKnowledgeStore(repository)
        .cleanupDraft(proposal.branchName)
        .catch(() => undefined);
    }
  });

  it("publishes reviews cut from the same revision one after another when they touch different files", async () => {
    const repository = repositoryFor("disjoint-batch");
    const first = await propose(repository, "batch-first");
    const second = await propose(repository, "batch-second");
    const firstDecision = await decide(first.reviewId, "APPROVE", "first");
    expect(firstDecision.statusCode, firstDecision.body).toBe(200);
    const secondDecision = await decide(second.reviewId, "APPROVE", "second");
    expect(secondDecision.statusCode, secondDecision.body).toBe(200);
    expect(secondDecision.json()).toMatchObject({ status: "APPROVED" });
    for (const proposal of [first, second]) {
      expect(
        await pathExists(path.join(repository, proposal.relativePath)),
      ).toBe(true);
    }
  });

  it("sends a stale review that edits the same file back for revision, and publishes the revision", async () => {
    const repository = repositoryFor("same-file");
    const sharedPath = `integration/reviews/shared-${randomUUID()}.md`;
    const proposeShared = async (label: string) => {
      const response = await app.inject({
        method: "POST",
        url: "/v1/proposals",
        headers,
        payload: {
          spaceId: defaultSpace,
          vaultId: defaultVault,
          summary: `shared ${label}`,
          changes: [{ path: sharedPath, content: documentContent() }],
        },
      });
      expect(response.statusCode, response.body).toBe(201);
      const body = response.json() as { reviewId: string };
      createdReviewIds.add(body.reviewId);
      return body.reviewId;
    };
    const first = await proposeShared("first");
    const second = await proposeShared("second");
    expect((await decide(first, "APPROVE", "first")).statusCode).toBe(200);
    const mainAfterFirst = await new GitKnowledgeStore(repository).revision();

    const stale = await decide(second, "APPROVE", "stale");
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ code: "PUBLICATION_CONFLICT" });
    expect(await new GitKnowledgeStore(repository).revision()).toBe(
      mainAfterFirst,
    );
    const stored = await db.pool.query<{ status: string }>(
      "select status from reviews where id=$1",
      [second],
    );
    expect(stored.rows[0]?.status).toBe("CHANGES_REQUESTED");

    const revised = await app.inject({
      method: "POST",
      url: `/v1/reviews/${second}/revise`,
      headers: await personWebSessionHeaders(app, headers),
      payload: {
        summary: "restated against the published version",
        changes: [
          {
            path: sharedPath,
            content: documentContent("TEST-REVISED-SHARED"),
            reason: "resolve the conflict with the published version",
          },
        ],
      },
    });
    expect(revised.statusCode, revised.body).toBe(200);
    const approved = await decide(second, "APPROVE", "revised");
    expect(approved.statusCode, approved.body).toBe(200);
    const published = await new GitKnowledgeStore(repository).revision();
    expect(published).not.toBe(mainAfterFirst);
    expect(await git(repository, ["show", `HEAD:${sharedPath}`])).toContain(
      "TEST-REVISED-SHARED",
    );
  });

  it("lets two bases that share the repository use the same id", async () => {
    repositoryFor("shared-root");
    const id = `TEST-SHARED-ID-${randomUUID()}`;
    const other = randomUUID();
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,read_only,
                          current_revision,vault_key,local_path,managed_root)
       values($1::uuid,$2,$1::text,'Shared root',true,'r0',$1::text,$1::text,'')`,
      [other, defaultSpace],
    );
    await db.pool.query("update vaults set managed_root='' where id=$1", [
      defaultVault,
    ]);
    await grantVaultMembership(db, {
      userId: admin,
      vaultId: other,
      role: "ADMIN",
    });
    for (const vaultId of [other, defaultVault]) {
      const proposed = await app.inject({
        method: "POST",
        url: "/v1/proposals",
        headers,
        payload: {
          spaceId: defaultSpace,
          vaultId,
          summary: "shared root",
          changes: [
            {
              path: `integration/${vaultId}-${id}.md`,
              content: documentContent(id),
            },
          ],
        },
      });
      expect(proposed.statusCode, proposed.body).toBe(201);
      const { reviewId } = proposed.json() as { reviewId: string };
      createdReviewIds.add(reviewId);
      const approved = await decide(reviewId, "APPROVE", "shared root");
      expect(approved.statusCode, approved.body).toBe(200);
    }
  });

  it("neither proposes nor publishes a second document with the same id", async () => {
    const repository = repositoryFor("same-id");
    const id = `TEST-SAME-ID-${randomUUID()}`;
    const proposeWithId = (label: string, content = documentContent(id)) =>
      app.inject({
        method: "POST",
        url: "/v1/proposals",
        headers,
        payload: {
          spaceId: defaultSpace,
          vaultId: defaultVault,
          summary: label,
          changes: [{ path: `integration/${label}-${id}.md`, content }],
        },
      });
    const [first, waiting] = [
      await proposeWithId("one"),
      await proposeWithId("two"),
    ].map((response) => {
      expect(response.statusCode, response.body).toBe(201);
      const { reviewId } = response.json() as { reviewId: string };
      createdReviewIds.add(reviewId);
      return reviewId;
    }) as [string, string];
    expect((await decide(first, "APPROVE", "first")).statusCode).toBe(200);
    const main = await new GitKnowledgeStore(repository).revision();

    const late = await proposeWithId("three");
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({ code: "DOCUMENT_ID_TAKEN" });
    const approved = await decide(waiting, "APPROVE", "second");
    expect(approved.statusCode).toBe(409);
    expect(approved.json()).toMatchObject({ code: "DOCUMENT_ID_TAKEN" });
    expect(await new GitKnowledgeStore(repository).revision()).toBe(main);
    const stored = await db.pool.query<{ status: string }>(
      "select status from reviews where id=$1",
      [waiting],
    );
    expect(stored.rows[0]?.status).toBe("PENDING");

    // The one that is published can be corrected with its id, not without it.
    const documentPath = `managed/integration/one-${id}.md`;
    await db.pool.query(
      `insert into knowledge_documents(
         space_id,vault_id,path,external_id,title,type,lifecycle,trust_tier,
         current_revision,body_cache,frontmatter)
       values($1,$2,$3,$4,'One','rule','ACTIVE','HUMAN_REVIEWED',$5,'',$6)`,
      [defaultSpace, defaultVault, documentPath, id, main, { id }],
    );
    try {
      const renamed = await proposeWithId("one", documentContent(`${id}-B`));
      expect(renamed.statusCode).toBe(409);
      expect(renamed.json()).toMatchObject({ code: "DOCUMENT_ID_CHANGED" });
      const corrected = await proposeWithId("one");
      expect(corrected.statusCode, corrected.body).toBe(201);
      createdReviewIds.add((corrected.json() as { reviewId: string }).reviewId);
    } finally {
      await db.pool.query(
        "delete from knowledge_documents where vault_id=$1 and path=$2",
        [defaultVault, documentPath],
      );
    }
  });

  it("goes on publishing after a rollback that a later change prevents", async () => {
    const repository = repositoryFor("late-rollback");
    const id = `TEST-LATE-ROLLBACK-${randomUUID()}`;
    const proposeEdition = async (text: string) => {
      const response = await app.inject({
        method: "POST",
        url: "/v1/proposals",
        headers,
        payload: {
          spaceId: defaultSpace,
          vaultId: defaultVault,
          summary: text,
          changes: [
            {
              path: `integration/${id}.md`,
              content: `${documentContent(id)}\n${text}\n`,
            },
          ],
        },
      });
      expect(response.statusCode, response.body).toBe(201);
      const { reviewId } = response.json() as { reviewId: string };
      createdReviewIds.add(reviewId);
      return reviewId;
    };
    const publish = async (text: string) => {
      const reviewId = await proposeEdition(text);
      const response = await decide(reviewId, "APPROVE", text);
      expect(response.statusCode, response.body).toBe(200);
      return reviewId;
    };
    const first = await publish("First edition.");
    await publish("Second edition.");
    const main = await new GitKnowledgeStore(repository).revision();

    const rollback = await app.inject({
      method: "POST",
      url: `/v1/reviews/${first}/rollback`,
      headers: await personWebSessionHeaders(app, headers),
      payload: { reason: "Undo the first edition" },
    });
    expect(rollback.statusCode).toBe(409);
    expect(rollback.json()).toEqual({ code: "ROLLBACK_CONFLICT" });
    const stored = await db.pool.query(
      `select r.status,v.current_revision from reviews r
         join vaults v on v.id=r.vault_id where r.id=$1`,
      [first],
    );
    expect(stored.rows[0]).toEqual({
      status: "APPROVED",
      current_revision: main,
    });

    await publish("Third edition.");
  });

  it("does not propose a source again while its changes are being made", async () => {
    const repository = repositoryFor("requested-source-changes");
    const proposal = await propose(repository, "requested-source-changes");
    const jobId = randomUUID();
    await db.pool.query(
      `insert into ingest_jobs(id,space_id,vault_id,source_uri,state,payload)
       values($1,$2,$3,'upload:changes','REVIEW_REQUIRED','{}')`,
      [jobId, defaultSpace, defaultVault],
    );
    try {
      await db.pool.query(
        `update reviews
            set impact_manifest=impact_manifest||jsonb_build_object('jobId',$2::text)
          where id=$1`,
        [proposal.reviewId, jobId],
      );
      const requested = await decide(
        proposal.reviewId,
        "REQUEST_CHANGES",
        "Say who decided it",
      );
      expect(requested.statusCode, requested.body).toBe(200);
      // The worker takes any job in a state before the review.
      const waiting = await db.pool.query(
        "select state,result->>'reviewDecision' decision from ingest_jobs where id=$1",
        [jobId],
      );
      expect(waiting.rows[0]).toEqual({
        state: "REVIEW_REQUIRED",
        decision: "REQUEST_CHANGES",
      });
    } finally {
      await db.pool.query("delete from ingest_jobs where id=$1", [jobId]);
    }
  });

  it("keeps a pending draft as a branch without a worktree and removes it after rejection", async () => {
    const repository = repositoryFor("reject-cleanup");
    const proposal = await propose(repository, "reject-cleanup");
    expect(await pathExists(`${repository}-drafts`)).toBe(false);
    expect(
      (await git(repository, ["branch", "--list", proposal.branchName])).trim(),
    ).not.toBe("");

    const response = await decide(
      proposal.reviewId,
      "REJECT",
      "discard disposable draft",
    );
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id: proposal.reviewId,
      status: "REJECTED",
    });
    expect(
      (await git(repository, ["branch", "--list", proposal.branchName])).trim(),
    ).toBe("");

    const persisted = await db.pool.query<{ status: string }>(
      "select status from reviews where id=$1",
      [proposal.reviewId],
    );
    expect(persisted.rows[0]?.status).toBe("REJECTED");
  });
});
