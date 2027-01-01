import { wantedVault } from "../wanted-vault.js";
import {
  knowledgeStoreOf,
  managedRepositoryPath,
  withManagedRepositoryDraft,
} from "../managed-repository.js";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  REVIEW_PERSON_SELF_APPROVAL_DENIED,
  REVIEW_SELF_APPROVAL_DENIED,
  PUBLICATION_CONFLICT_REASON,
  resolveGovernedActionDecision,
} from "@akp/contracts";
import {
  acquireRepositoryPublicationLock,
  waitForRepositoryPublicationLock,
  advanceVaultCurrentRevision,
  approvePublishingReview,
  claimReviewRollback,
  completePublishedReviewIngestJob,
  completeReviewRollback,
  decideReview,
  ingestJobMatchesReviewScope,
  ingestReviewSourceIsCurrent,
  insertReviewComment,
  listReviewComments,
  listReviews,
  vaultGovernancePolicyRules,
  persistPublicationCompensation,
  persistRollbackRecovery,
  readReview,
  readReviewAffectedEvals,
  readReviewAffectedTests,
  readReviewAssuranceFindings,
  readReviewCodeImpact,
  readReviewEvidenceDetails,
  readReviewGraphImpact,
  readReviewInSpaces,
  wasProposedByAgentOf,
  readReviewPublicationState,
  readReviewTemporalFacts,
  readReviewTemporalHead,
  readRevisableReview,
  readRollbackableReview,
  readSubmittableReview,
  recordReviewDecisionOnIngestJob,
  recordReviewEscape,
  releaseRepositoryPublicationLock,
  renewRepositoryPublicationLock,
  requirePublicationReconciliation,
  requirePublicationRecovery,
  requireRollbackRecovery,
  returnConflictedPublicationToAuthor,
  reviseReviewDraft,
  submitReview,
  withPostgresTransaction,
  finalizeDecisionCandidatePublicationInTransaction,
  pathMatchesVaultPrefix,
  resolveAuthorizedVaultScope,
  type AppendOutboxEventInput,
  type Postgres,
} from "@akp/postgres";
import {
  ManagedRepositoryUnavailableError,
  repositoryPublicationKey,
  RollbackConflictError,
} from "@akp/git-store";
import { assertSafeKnowledgePath } from "@akp/compiler";
import {
  parseKnowledgeDocumentMetadata,
  validateGovernedTrustBoundary,
  validateMarkdownDocument,
} from "@akp/validation";
import { withSpan } from "@akp/observability";
import { synchronizeManagedPaths, type ManagedChange } from "@akp/indexing";
import {
  actorOf,
  audit,
  hasPathAccess,
  hasPrincipalAction,
  hasSpaceAccess,
  hasUnrestrictedPathAccess,
  requirePermission,
  requirePrincipalAction,
  spaceIdsForPermission,
} from "../auth.js";
import {
  claimReviewForPublication,
  recordReviewApproval,
  resolveProposalReviewPolicy,
  reviewApprovalStatus,
  reviewPolicyState,
  vaultProfileContext,
} from "../review-policy.js";
import { createReviewDraft } from "../review-draft.js";
import {
  DocumentIdentityError,
  assertDocumentIdentities,
} from "../document-identity.js";

// Keep review routes importable by lightweight API tests that mock only the
// Postgres constructor. The helper is resolved lazily when a review is
// published, while still receiving the caller's transaction client.
type AppendHelper = (typeof import("@akp/postgres"))["appendOutboxEvent"];
type AppendTarget = Parameters<AppendHelper>[0];
type PublicationClient = Exclude<AppendTarget, Postgres>;
let reviewOutboxModule: Promise<typeof import("@akp/postgres")> | undefined;
async function appendReviewEvent(
  client: AppendTarget,
  input: AppendOutboxEventInput,
): Promise<Awaited<ReturnType<AppendHelper>>> {
  const module = await (reviewOutboxModule ??= import("@akp/postgres"));
  return module.appendOutboxEvent(client, input);
}

async function renewPublicationLock(
  db: Postgres,
  repositoryKey: string,
  owner: string,
): Promise<void> {
  if (!(await renewRepositoryPublicationLock(db, repositoryKey, owner))) {
    throw new Error("PUBLICATION_LOCK_LOST");
  }
}

/** `source-summary` is a v0.3 ingest/compiler provenance draft, not a
 * KnowledgeProfile kind. Only an already-persisted worker review whose
 * manifest points back to its durable ingest job may retain that legacy
 * shape while being revised. Direct proposals never reach this boundary. */
async function isLegacyWorkerSourceSummaryReview(
  db: Postgres,
  review: Record<string, unknown>,
  kinds: readonly string[],
): Promise<boolean> {
  if (
    kinds.length !== 1 ||
    kinds[0] !== "source-summary" ||
    reviewPolicyState(review).pinned
  ) {
    return false;
  }
  const manifest = (review.impact_manifest ?? {}) as Record<string, unknown>;
  const jobId = typeof manifest.jobId === "string" ? manifest.jobId : "";
  const spaceId = String(review.space_id ?? "");
  const vaultId = String(review.vault_id ?? "");
  const authorId =
    typeof review.author_id === "string" ? review.author_id : null;
  if (!jobId || !spaceId || !vaultId) return false;
  return ingestJobMatchesReviewScope(db, { jobId, spaceId, vaultId, authorId });
}

/** Reconcile changed Git paths only for rollback compensation. Publication
 * success and crash recovery use the durable outbox instead. */
async function indexMergedChanges(
  db: Postgres,
  review: Record<string, unknown>,
  revision: string,
): Promise<void> {
  const manifest = review.impact_manifest as {
    sourceId?: string;
    proposedChanges?: Array<{ path: string; operation?: "CREATE" | "UPDATE" }>;
  };
  const changes: ManagedChange[] = (manifest.proposedChanges ?? []).map(
    (change) => ({
      path: change.path,
      ...(change.operation ? { operation: change.operation } : {}),
    }),
  );
  const vaultId = String(review.vault_id ?? "");
  if (!vaultId) throw new Error("REVIEW_VAULT_SCOPE_REQUIRED");
  const store = await knowledgeStoreOf(db, String(review.vault_id));
  await synchronizeManagedPaths(db, store, {
    spaceId: String(review.space_id),
    vaultId,
    revision,
    changes,
    ...(typeof manifest.sourceId === "string"
      ? { sourceId: manifest.sourceId }
      : {}),
  });
}

interface PublicationLifecycle {
  reviewId: string;
  jobId?: string;
  spaceId: string;
  vaultId: string;
  revision: string;
  manifest: Record<string, unknown>;
}

/**
 * Persist the publication state and its downstream work requests together.
 * The review status is the business commit point; the outbox rows share that
 * transaction so a retry cannot publish without a durable event (or emit an
 * event for a publication that rolled back).
 */
async function appendPublicationLifecycle(
  client: AppendTarget,
  input: PublicationLifecycle,
): Promise<void> {
  const proposed = Array.isArray(input.manifest.proposedChanges)
    ? input.manifest.proposedChanges
    : [];
  const changedPaths = proposed
    .map((entry) =>
      entry && typeof entry === "object" && "path" in entry
        ? String((entry as Record<string, unknown>).path ?? "")
        : "",
    )
    .filter(Boolean);
  const tombstones = proposed
    .filter(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        String(
          (entry as Record<string, unknown>).operation ?? "",
        ).toUpperCase() === "DELETE",
    )
    .map((entry) => String((entry as Record<string, unknown>).path ?? ""))
    .filter(Boolean);
  const payload = {
    reviewId: input.reviewId,
    ...(input.jobId ? { jobId: input.jobId } : {}),
    revision: input.revision,
    changedPaths,
    tombstones,
    ...(typeof input.manifest.sourceId === "string"
      ? { sourceId: input.manifest.sourceId }
      : {}),
  };
  const published = await appendReviewEvent(client, {
    eventType: "KnowledgePublished",
    resourceId: input.reviewId,
    spaceId: input.spaceId,
    vaultId: input.vaultId,
    correlationId: input.jobId ?? input.reviewId,
    payload,
  });
  const corpus = await appendReviewEvent(client, {
    eventType: "CorpusRevisionPublished",
    resourceId: input.reviewId,
    spaceId: input.spaceId,
    vaultId: input.vaultId,
    correlationId: input.jobId ?? input.reviewId,
    causationId: published.eventId,
    payload,
  });
  const requested: Array<{
    eventType:
      | "LexicalIndexUpdateRequested"
      | "VectorIndexUpdateRequested"
      | "GraphIndexUpdateRequested"
      | "ContextPackInvalidationRequested"
      | "ImpactedEvalRunRequested";
  }> = [
    { eventType: "LexicalIndexUpdateRequested" },
    { eventType: "VectorIndexUpdateRequested" },
    { eventType: "GraphIndexUpdateRequested" },
    { eventType: "ContextPackInvalidationRequested" },
    { eventType: "ImpactedEvalRunRequested" },
  ];
  for (const request of requested) {
    await appendReviewEvent(client, {
      eventType: request.eventType,
      resourceId: input.reviewId,
      spaceId: input.spaceId,
      vaultId: input.vaultId,
      correlationId: input.jobId ?? input.reviewId,
      causationId: corpus.eventId,
      payload,
    });
  }
}

/** A review drafted from an ingest job publishes only while that job's source
 * and extracted artifact are still current. */
async function reviewSourceIsCurrent(
  client: { query: PublicationClient["query"] },
  manifest: Record<string, unknown>,
): Promise<boolean> {
  const jobId = manifest.jobId;
  if (typeof jobId !== "string") return true;
  return ingestReviewSourceIsCurrent(client, jobId);
}

async function finalizePublicationTransaction(
  client: PublicationClient,
  review: Record<string, unknown>,
  revision: string,
): Promise<boolean> {
  const manifest = (review.impact_manifest ?? {}) as Record<string, unknown>;
  if (!(await reviewSourceIsCurrent(client, manifest))) {
    throw new Error("SOURCE_REVISION_SUPERSEDED");
  }
  if (!(await approvePublishingReview(client, review.id as string, revision)))
    return false;
  await finalizeDecisionCandidatePublicationInTransaction(client, {
    reviewId: String(review.id),
    revision,
    impactManifest: manifest,
  });
  const jobId = manifest.jobId;
  if (typeof jobId === "string") {
    await completePublishedReviewIngestJob(client, {
      jobId,
      revision,
      spaceId: review.space_id as string,
      vaultId: review.vault_id as string,
    });
  }
  await appendPublicationLifecycle(client, {
    reviewId: String(review.id),
    ...(typeof jobId === "string" ? { jobId } : {}),
    spaceId: String(review.space_id),
    vaultId: String(review.vault_id ?? ""),
    revision,
    manifest,
  });
  return true;
}

export type PublicationReconciliationResult =
  | { status: "RECOVERED"; reviewId: string; revision: string }
  | { status: "ALREADY_COMMITTED"; reviewId: string; revision: string }
  | {
      status: "RECOVERY_REQUIRED";
      reviewId: string;
      currentRevision: string;
      reason: "MAIN_REVISION_MISMATCH" | "DRAFT_REVISION_UNAVAILABLE";
    }
  | { status: "NOT_RECOVERABLE"; reviewId: string; reviewStatus: string };

/**
 * Recover only a publication whose Git commit can be attributed exactly to
 * the durable PUBLISHING intent. Ambiguous main history is never reverted or
 * finalized automatically. The PUBLISHING -> APPROVED conditional update is
 * the idempotency fence: only its winner may append the publication outbox.
 */
async function reconcilePublishingReview(
  db: Postgres,
  reviewId: string,
): Promise<PublicationReconciliationResult> {
  const row = await readReview(db, reviewId);
  if (!row) throw new Error("REVIEW_NOT_FOUND");
  if (String(row.status) === "APPROVED" && row.merged_commit) {
    return {
      status: "ALREADY_COMMITTED",
      reviewId,
      revision: String(row.merged_commit),
    };
  }
  if (String(row.status) !== "PUBLISHING") {
    return {
      status: "NOT_RECOVERABLE",
      reviewId,
      reviewStatus: String(row.status),
    };
  }

  const publicationKey = repositoryPublicationKey(managedRepositoryPath());
  const lockOwner = `reconcile:${reviewId}:${randomUUID()}`;
  if (!(await acquireRepositoryPublicationLock(db, publicationKey, lockOwner)))
    throw new Error("PUBLICATION_LOCKED");
  const store = await knowledgeStoreOf(db, String(row.vault_id));
  try {
    const review = await readReview(db, reviewId);
    if (!review) throw new Error("REVIEW_NOT_FOUND");
    if (String(review.status) === "APPROVED" && review.merged_commit) {
      return {
        status: "ALREADY_COMMITTED",
        reviewId,
        revision: String(review.merged_commit),
      };
    }
    if (String(review.status) !== "PUBLISHING") {
      return {
        status: "NOT_RECOVERABLE",
        reviewId,
        reviewStatus: String(review.status),
      };
    }

    const current = await store.commitMetadata();
    const draft = await store
      .commitMetadata(String(review.head_commit))
      .catch(() => null);
    const expectedSubject = `review: publish ${String(review.branch_name)}`;
    const exact =
      draft !== null &&
      current.parents.length === 1 &&
      current.parents[0] === String(review.base_commit) &&
      current.tree === draft.tree &&
      current.subject === expectedSubject;
    if (!exact) {
      const reason = draft
        ? "MAIN_REVISION_MISMATCH"
        : "DRAFT_REVISION_UNAVAILABLE";
      await requirePublicationReconciliation(db, reviewId);
      await recordReviewEscape(
        db,
        String(review.space_id),
        "Publication reconciliation could not attribute current main",
        {
          reviewId,
          expectedBase: review.base_commit,
          currentRevision: current.revision,
          reason,
        },
      );
      return {
        status: "RECOVERY_REQUIRED",
        reviewId,
        currentRevision: current.revision,
        reason,
      };
    }

    const notFinalized = Symbol("notFinalized");
    const finalized = await withPostgresTransaction(db, async (client) => {
      if (
        !(await finalizePublicationTransaction(
          client,
          review,
          current.revision,
        ))
      ) {
        throw notFinalized;
      }
      return true;
    }).catch((error: unknown) => {
      if (error === notFinalized) return false;
      throw error;
    });
    if (!finalized) {
      const latest = await readReviewPublicationState(db, reviewId);
      if (latest?.status === "APPROVED" && latest?.merged_commit) {
        return {
          status: "ALREADY_COMMITTED",
          reviewId,
          revision: String(latest.merged_commit),
        };
      }
      return {
        status: "NOT_RECOVERABLE",
        reviewId,
        reviewStatus: String(latest?.status ?? "UNKNOWN"),
      };
    }
    await store.cleanupDraft(String(review.branch_name)).catch(async (error) =>
      recordReviewEscape(
        db,
        String(review.space_id),
        "Recovered publication draft cleanup failed",
        {
          reviewId,
          error: error instanceof Error ? error.message : String(error),
        },
      ),
    );
    return { status: "RECOVERED", reviewId, revision: current.revision };
  } finally {
    await releaseRepositoryPublicationLock(db, publicationKey, lockOwner);
  }
}

/**
 * Rollback is a publication of a new canonical corpus revision, not an
 * in-process projection mutation. The review state and root revision event
 * commit atomically, then the same causal projection fanout used by normal
 * publication is consumed by the durable worker.
 */
async function appendRollbackLifecycle(
  client: AppendTarget,
  input: PublicationLifecycle,
): Promise<void> {
  const proposed = Array.isArray(input.manifest.proposedChanges)
    ? input.manifest.proposedChanges
    : [];
  const changedPaths = proposed
    .map((entry) =>
      entry && typeof entry === "object" && "path" in entry
        ? String((entry as Record<string, unknown>).path ?? "")
        : "",
    )
    .filter(Boolean);
  // Reverting a CREATE removes the path from canonical Git. Reverting an
  // UPDATE (or a future DELETE) restores bytes from the prior revision, so it
  // remains a changed path but is not a tombstone.
  const tombstones = proposed
    .filter(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        String(
          (entry as Record<string, unknown>).operation ?? "",
        ).toUpperCase() === "CREATE",
    )
    .map((entry) => String((entry as Record<string, unknown>).path ?? ""))
    .filter(Boolean);
  const payload = {
    reviewId: input.reviewId,
    operation: "ROLLBACK",
    ...(input.jobId ? { jobId: input.jobId } : {}),
    revision: input.revision,
    changedPaths,
    tombstones,
    ...(typeof input.manifest.sourceId === "string"
      ? { sourceId: input.manifest.sourceId }
      : {}),
  };
  const corpus = await appendReviewEvent(client, {
    eventType: "CorpusRevisionPublished",
    resourceId: input.reviewId,
    spaceId: input.spaceId,
    vaultId: input.vaultId,
    correlationId: input.jobId ?? input.reviewId,
    payload,
  });
  const requested: Array<{
    eventType:
      | "LexicalIndexUpdateRequested"
      | "VectorIndexUpdateRequested"
      | "GraphIndexUpdateRequested"
      | "ContextPackInvalidationRequested"
      | "ImpactedEvalRunRequested";
  }> = [
    { eventType: "LexicalIndexUpdateRequested" },
    { eventType: "VectorIndexUpdateRequested" },
    { eventType: "GraphIndexUpdateRequested" },
    { eventType: "ContextPackInvalidationRequested" },
    { eventType: "ImpactedEvalRunRequested" },
  ];
  for (const request of requested) {
    await appendReviewEvent(client, {
      eventType: request.eventType,
      resourceId: input.reviewId,
      spaceId: input.spaceId,
      vaultId: input.vaultId,
      correlationId: input.jobId ?? input.reviewId,
      causationId: corpus.eventId,
      payload,
    });
  }
}

function reviewPaths(review: Record<string, unknown>): string[] {
  const manifest = review.impact_manifest as {
    proposedChanges?: Array<{ path?: string }>;
  };
  return (manifest.proposedChanges ?? [])
    .map((change) => change.path)
    .filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
}

function hasValidReviewManifest(review: Record<string, unknown>): boolean {
  const paths = reviewPaths(review);
  return paths.length > 0 && new Set(paths).size === paths.length;
}

/** Include compiler retrieval context in the authorization boundary. A review
 * cannot expose candidate metadata gathered from a path the current actor
 * cannot read, even when the proposed file itself is inside their prefix. */
export function reviewAccessPaths(review: Record<string, unknown>): string[] {
  const manifest = (review.impact_manifest ?? {}) as Record<string, unknown>;
  const context =
    manifest.reviewContext && typeof manifest.reviewContext === "object"
      ? (manifest.reviewContext as Record<string, unknown>)
      : null;
  const candidates = Array.isArray(context?.existingCandidates)
    ? context.existingCandidates
    : [];
  const candidatePaths = candidates
    .map((candidate) =>
      candidate && typeof candidate === "object" && "path" in candidate
        ? String((candidate as Record<string, unknown>).path ?? "")
        : "",
    )
    .filter(Boolean);
  return [...new Set([...reviewPaths(review), ...candidatePaths])];
}

const REVIEW_VAULT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ReviewVaultAccess = {
  pathPrefix: string | null;
  permissions: string[];
};

async function reviewVaultAccess(
  db: Postgres,
  actor: ReturnType<typeof actorOf>,
  review: Record<string, unknown>,
  permission:
    "knowledge:read" | "knowledge:propose" | "knowledge:review" | "admin",
): Promise<ReviewVaultAccess | null> {
  if (!actor) return null;
  const spaceId = String(review.space_id);
  const vaultId = String(review.vault_id ?? "");
  if (
    !hasValidReviewManifest(review) ||
    !hasSpaceAccess(actor, spaceId, permission) ||
    !REVIEW_VAULT_ID.test(vaultId)
  ) {
    return null;
  }
  try {
    const scope = await resolveAuthorizedVaultScope(db, {
      userId: actor.id,
      spaceId,
      vaultId,
      permission,
      federated: false,
    });
    return scope.accessByVault[vaultId] ?? null;
  } catch {
    return null;
  }
}

async function canAccessReview(
  db: Postgres,
  actor: ReturnType<typeof actorOf>,
  review: Record<string, unknown>,
  permission:
    "knowledge:read" | "knowledge:propose" | "knowledge:review" | "admin",
): Promise<boolean> {
  // An agent principal is bound to one vault and sees no other vault's
  // reviews, whatever its owner may see.
  if (
    actor?.principalKind === "AGENT_PROCESS" &&
    String(review.vault_id) !== actor.principalVaultId
  ) {
    return false;
  }
  // Without the review of others, it reaches what assistants of its person
  // proposed, and not what the person wrote.
  if (
    actor?.principalKind === "AGENT_PROCESS" &&
    (permission === "knowledge:propose" ||
      !hasPrincipalAction(actor, "knowledge:review")) &&
    !(await wasProposedByAgentOf(db, {
      userId: actor.id,
      authorId: review.author_id as string | null,
      authorPrincipalId: review.author_principal_id as string | null,
    }))
  ) {
    return false;
  }
  const access = await reviewVaultAccess(db, actor, review, permission);
  if (!access) return false;
  const spaceId = String(review.space_id);
  return reviewAccessPaths(review).every(
    (reviewPath) =>
      hasPathAccess(actor, spaceId, permission, reviewPath) &&
      pathMatchesVaultPrefix(reviewPath, access.pathPrefix),
  );
}

function reviewPolicyDecisionHttpStatus(code: string): 403 | 409 | null {
  if (
    code === "REVIEW_ROLE_NOT_ALLOWED" ||
    code === REVIEW_SELF_APPROVAL_DENIED ||
    code === REVIEW_PERSON_SELF_APPROVAL_DENIED
  )
    return 403;
  if (
    [
      "REVIEW_PROFILE_STALE",
      "REVIEW_POLICY_SNAPSHOT_INVALID",
      "REVIEW_POLICY_KINDS_REQUIRED",
      "REVIEW_ROUND_INVALID",
      "REVIEW_HEAD_REQUIRED",
      "REVIEW_ALREADY_DECIDED",
      "REVIEW_APPROVAL_CONTEXT_CHANGED",
      "REVIEW_APPROVAL_QUORUM_NOT_MET",
    ].includes(code)
  ) {
    return 409;
  }
  return null;
}

export function registerReviewRoutes(app: FastifyInstance, db: Postgres): void {
  app.post<{ Body: { reviewId?: string } }>(
    "/v1/operator/publications/reconcile",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const reviewId = request.body?.reviewId?.trim();
      if (!reviewId) {
        return reply.code(400).send({ code: "REVIEW_ID_REQUIRED" });
      }
      const actor = actorOf(request);
      const review = await readReviewInSpaces(
        db,
        reviewId,
        spaceIdsForPermission(actor, "admin"),
      );
      if (!review) return reply.code(404).send({ code: "REVIEW_NOT_FOUND" });
      if (
        !hasUnrestrictedPathAccess(actor, String(review.space_id), "admin") ||
        !(await canAccessReview(db, actor, review, "admin"))
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      try {
        const result = await reconcilePublishingReview(db, reviewId);
        await audit(
          db,
          request,
          "review.reconcile",
          "review",
          reviewId,
          { vaultId: String(review.vault_id), result: result.status },
          String(review.space_id),
        );
        return result;
      } catch (error) {
        if (String(error).includes("PUBLICATION_LOCKED")) {
          return reply.code(409).send({ code: "PUBLICATION_LOCKED" });
        }
        throw error;
      }
    },
  );

  app.post<{
    Body: {
      spaceId: string;
      vaultId: string;
      summary?: string;
      changes?: Array<{ path: string; content: string; reason?: string }>;
    };
  }>(
    "/v1/proposals",
    {
      preHandler: [
        requirePermission("knowledge:propose"),
        requirePrincipalAction("knowledge:propose"),
      ],
    },
    async (request, reply) => {
      const changes = request.body?.changes ?? [];
      if (!changes.length)
        return reply.code(400).send({ code: "PROPOSAL_CHANGES_REQUIRED" });
      const duplicatePaths = changes
        .map((change) => change.path)
        .filter((path, index, paths) => paths.indexOf(path) !== index);
      if (duplicatePaths.length) {
        return reply.code(400).send({
          code: "DUPLICATE_PROPOSAL_PATH",
          paths: [...new Set(duplicatePaths)],
        });
      }
      for (const change of changes) {
        try {
          assertSafeKnowledgePath(change.path);
        } catch {
          return reply
            .code(400)
            .send({ code: "UNSAFE_KNOWLEDGE_PATH", path: change.path });
        }
        if (!change.path.endsWith(".md")) {
          return reply
            .code(400)
            .send({ code: "MARKDOWN_ONLY", path: change.path });
        }
      }
      const spaceId = request.body?.spaceId;
      const vaultId = request.body?.vaultId;
      if (!spaceId || !vaultId) {
        return reply.code(400).send({ code: "VAULT_SCOPE_REQUIRED" });
      }
      if (!hasSpaceAccess(actorOf(request), spaceId, "knowledge:propose")) {
        return reply.code(403).send({ code: "SPACE_ACCESS_DENIED" });
      }
      const actor = actorOf(request);
      if (
        actor?.principalKind === "AGENT_PROCESS" &&
        actor.principalVaultId !== vaultId
      ) {
        return reply.code(403).send({ code: "PRINCIPAL_VAULT_SCOPE_DENIED" });
      }
      let vaultAccess: ReviewVaultAccess | null = null;
      try {
        const scope = await resolveAuthorizedVaultScope(db, {
          userId: actor?.id ?? "",
          spaceId,
          vaultId,
          permission: "knowledge:propose",
          federated: false,
        });
        vaultAccess = scope.accessByVault[vaultId] ?? null;
      } catch (error) {
        const code =
          error instanceof Error ? error.message : "VAULT_ACCESS_DENIED";
        return reply
          .code(code === "VAULT_SCOPE_NOT_FOUND" ? 404 : 403)
          .send({ code });
      }
      if (!vaultAccess) {
        return reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      }
      const deniedPath = changes.find(
        (change) =>
          !hasPathAccess(actor, spaceId, "knowledge:propose", change.path) ||
          !pathMatchesVaultPrefix(change.path, vaultAccess?.pathPrefix),
      );
      if (deniedPath) {
        return reply
          .code(403)
          .send({ code: "PATH_SCOPE_DENIED", path: deniedPath.path });
      }
      const issues = changes.flatMap((change) =>
        [
          ...validateMarkdownDocument(change.content),
          ...validateGovernedTrustBoundary(change.content),
        ].map((issue) => ({
          ...issue,
          path: change.path,
        })),
      );
      const errors = issues.filter((issue) => issue.severity === "ERROR");
      if (errors.length) {
        return reply
          .code(422)
          .send({ code: "DRAFT_VALIDATION_FAILED", issues });
      }
      const reviewKinds = changes.map(
        (change) => parseKnowledgeDocumentMetadata(change.content)?.type,
      );
      if (reviewKinds.some((kind) => !kind)) {
        return reply.code(422).send({ code: "KNOWLEDGE_KIND_REQUIRED" });
      }
      let resolvedReviewPolicy: Awaited<
        ReturnType<typeof resolveProposalReviewPolicy>
      >;
      try {
        resolvedReviewPolicy = await resolveProposalReviewPolicy(
          db,
          spaceId,
          vaultId,
          reviewKinds as string[],
        );
      } catch (error) {
        const code = error instanceof Error ? error.message : String(error);
        if (code.startsWith("COMPILER_PROFILE_KIND_NOT_DECLARED:")) {
          return reply.code(422).send({
            code: "KNOWLEDGE_PROFILE_KIND_NOT_ALLOWED",
            kind: code.split(":")[1] ?? "",
            // The proposer, often an agent, needs the kinds it can use.
            allowedKinds: await allowedKnowledgeKinds(db, spaceId, vaultId),
          });
        }
        if (code === "COMPILER_REVIEW_POLICY_ROLE_CONFLICT") {
          return reply
            .code(422)
            .send({ code: "KNOWLEDGE_PROFILE_REVIEW_POLICY_CONFLICT" });
        }
        if (code === "ACTIVE_KNOWLEDGE_PROFILE_BINDING_INVALID") {
          return reply.code(409).send({ code });
        }
        throw error;
      }
      const created = await createReviewDraft(db, {
        spaceId,
        vaultId,
        authorId: actorOf(request)?.id ?? null,
        authorPrincipalId: actorOf(request)?.principalId ?? null,
        summary: request.body.summary ?? "knowledge: direct proposal",
        changes,
        // Nobody said why: what it is about, in the words of who sent it.
        defaultReason: request.body.summary?.trim() ?? "",
        impactManifest: {
          summary: request.body.summary ?? "",
          reviewKinds: [...new Set(reviewKinds as string[])],
          reviewPolicy: resolvedReviewPolicy.policy,
          reviewPolicyPinned: resolvedReviewPolicy.pinned,
        },
        validationReport: { issues, errors: 0 },
      });
      await audit(
        db,
        request,
        "knowledge.propose",
        "review",
        created.reviewId,
        { vaultId },
        spaceId,
      );
      return reply.code(201).send({
        reviewId: created.reviewId,
        status: "PENDING",
        branchName: created.branchName,
        headCommit: created.headCommit,
      });
    },
  );

  app.get(
    "/v1/reviews",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const actor = actorOf(request);
      const status = String(
        (request.query as Record<string, unknown>).status ?? "",
      );
      const vaultId = wantedVault(request.query);
      if (vaultId === undefined)
        return reply.code(400).send({ code: "INVALID_REQUEST" });
      const result = await listReviews(
        db,
        status,
        spaceIdsForPermission(actor, "knowledge:read"),
        vaultId,
      );
      const visibleReviews = await Promise.all(
        result.map(async (review) =>
          (await canAccessReview(db, actor, review, "knowledge:read"))
            ? review
            : null,
        ),
      );
      return {
        reviews: visibleReviews.filter(
          (review): review is (typeof result)[number] => review !== null,
        ),
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/v1/reviews/:id/submit",
    { preHandler: requirePermission("knowledge:propose") },
    async (request, reply) => {
      const actor = actorOf(request);
      const review = await readSubmittableReview(
        db,
        request.params.id,
        actor?.id ?? null,
        spaceIdsForPermission(actor, "knowledge:propose"),
      );
      if (!review) {
        return reply.code(409).send({ code: "REVIEW_NOT_SUBMITTABLE" });
      }
      if (!(await canAccessReview(db, actor, review, "knowledge:propose"))) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const result = await submitReview(
        db,
        request.params.id,
        actor?.id ?? null,
        spaceIdsForPermission(actor, "knowledge:propose"),
      );
      if (!result) {
        return reply.code(409).send({ code: "REVIEW_NOT_SUBMITTABLE" });
      }
      await audit(
        db,
        request,
        "review.submit",
        "review",
        request.params.id,
        { vaultId: String(result.vault_id) },
        String(result.space_id),
      );
      return result;
    },
  );

  app.post<{
    Params: { id: string };
    Body: {
      summary?: string;
      changes?: Array<{ path: string; content: string; reason?: string }>;
    };
  }>(
    "/v1/reviews/:id/revise",
    { preHandler: requirePermission("knowledge:propose") },
    async (request, reply) => {
      const actor = actorOf(request);
      const changes = request.body?.changes ?? [];
      if (!changes.length) {
        return reply.code(400).send({ code: "REVISION_CHANGES_REQUIRED" });
      }
      const duplicatePaths = changes
        .map((change) => change.path)
        .filter(
          (candidate, index, paths) => paths.indexOf(candidate) !== index,
        );
      if (duplicatePaths.length) {
        return reply.code(400).send({
          code: "DUPLICATE_PROPOSAL_PATH",
          paths: [...new Set(duplicatePaths)],
        });
      }
      for (const change of changes) {
        try {
          assertSafeKnowledgePath(change.path);
        } catch {
          return reply
            .code(400)
            .send({ code: "UNSAFE_KNOWLEDGE_PATH", path: change.path });
        }
        if (!change.path.endsWith(".md")) {
          return reply
            .code(400)
            .send({ code: "MARKDOWN_ONLY", path: change.path });
        }
      }
      const review = await readRevisableReview(
        db,
        request.params.id,
        actor?.id ?? null,
        spaceIdsForPermission(actor, "knowledge:propose"),
      );
      if (!review) {
        return reply.code(409).send({ code: "REVIEW_NOT_REVISABLE" });
      }

      const reviewAccess = await reviewVaultAccess(
        db,
        actor,
        review,
        "knowledge:propose",
      );
      if (
        !reviewAccess ||
        !(await canAccessReview(db, actor, review, "knowledge:propose"))
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const previousPaths = [...new Set(reviewPaths(review))].sort();
      const revisedPaths = [
        ...new Set(changes.map((change) => change.path)),
      ].sort();
      if (
        previousPaths.length !== revisedPaths.length ||
        previousPaths.some((path, index) => path !== revisedPaths[index])
      ) {
        return reply.code(400).send({
          code: "REVISION_PATH_SET_CHANGED",
          expectedPaths: previousPaths,
          receivedPaths: revisedPaths,
        });
      }
      const deniedPath = changes.find(
        (change) =>
          !hasPathAccess(
            actor,
            String(review.space_id),
            "knowledge:propose",
            change.path,
          ) || !pathMatchesVaultPrefix(change.path, reviewAccess.pathPrefix),
      );
      if (deniedPath) {
        return reply
          .code(403)
          .send({ code: "PATH_SCOPE_DENIED", path: deniedPath.path });
      }
      const issues = changes.flatMap((change) =>
        [
          ...validateMarkdownDocument(change.content),
          ...validateGovernedTrustBoundary(change.content),
        ].map((issue) => ({
          ...issue,
          path: change.path,
        })),
      );
      if (issues.some((issue) => issue.severity === "ERROR")) {
        return reply
          .code(422)
          .send({ code: "DRAFT_VALIDATION_FAILED", issues });
      }
      const revisedReviewKinds = changes.map(
        (change) => parseKnowledgeDocumentMetadata(change.content)?.type,
      );
      if (revisedReviewKinds.some((kind) => !kind)) {
        return reply.code(422).send({ code: "KNOWLEDGE_KIND_REQUIRED" });
      }
      let revisedReviewPolicy: Awaited<
        ReturnType<typeof resolveProposalReviewPolicy>
      >;
      try {
        revisedReviewPolicy = await resolveProposalReviewPolicy(
          db,
          String(review.space_id),
          String(review.vault_id),
          revisedReviewKinds as string[],
        );
      } catch (error) {
        const code = error instanceof Error ? error.message : String(error);
        if (
          code === "COMPILER_PROFILE_KIND_NOT_DECLARED:source-summary" &&
          (await isLegacyWorkerSourceSummaryReview(
            db,
            review,
            revisedReviewKinds as string[],
          ))
        ) {
          const legacyState = reviewPolicyState(review);
          revisedReviewPolicy = {
            policy: legacyState.policy,
            pinned: false,
          };
        } else if (code.startsWith("COMPILER_PROFILE_KIND_NOT_DECLARED:")) {
          return reply.code(422).send({
            code: "KNOWLEDGE_PROFILE_KIND_NOT_ALLOWED",
            kind: code.split(":")[1] ?? "",
          });
        } else if (code === "COMPILER_REVIEW_POLICY_ROLE_CONFLICT") {
          return reply
            .code(422)
            .send({ code: "KNOWLEDGE_PROFILE_REVIEW_POLICY_CONFLICT" });
        } else if (code === "ACTIVE_KNOWLEDGE_PROFILE_BINDING_INVALID") {
          return reply.code(409).send({ code });
        } else {
          throw error;
        }
      }

      const previousManifest = (review.impact_manifest ?? {}) as Record<
        string,
        unknown
      >;
      const previousDraftRevision = Number(previousManifest.draftRevision ?? 1);
      const draftRevision = Number.isSafeInteger(previousDraftRevision)
        ? previousDraftRevision + 1
        : 2;
      return withManagedRepositoryDraft(
        db,
        managedRepositoryPath(),
        async () => {
          const store = await knowledgeStoreOf(db, String(review.vault_id));
          // A revision restates whole files, so it is drafted on the current
          // canonical revision. Drafting on the original base would keep a review
          // that main has since overtaken unpublishable forever.
          const baseRevision = await store.revision();
          await assertDocumentIdentities(
            db,
            store,
            String(review.vault_id),
            changes,
          );
          const branchName = await store.createDraftBranch(
            `${request.params.id}-r${draftRevision}`,
            baseRevision,
          );
          const proposedChanges = await Promise.all(
            changes.map(async (change) => ({
              path: change.path,
              operation: (await store.hasFileAtRevision(
                baseRevision,
                change.path,
              ))
                ? ("UPDATE" as const)
                : ("CREATE" as const),
              reasons: [change.reason ?? "Requested review correction"],
            })),
          );
          try {
            for (const change of changes) {
              await store.writeDraftFile(change.path, change.content);
            }
            const headCommit = await store.commitAll(
              request.body.summary ??
                `review: revise ${request.params.id} (${draftRevision})`,
              process.env.AKP_GIT_AUTHOR_NAME ??
                "Architecture Knowledge Platform",
              process.env.AKP_GIT_AUTHOR_EMAIL ?? "akp@localhost",
            );
            const updated = await reviseReviewDraft(db, {
              reviewId: request.params.id,
              branchName,
              headCommit,
              impactManifest: JSON.stringify({
                ...previousManifest,
                summary: request.body.summary ?? previousManifest.summary ?? "",
                draftRevision,
                proposedChanges,
                reviewKinds: [...new Set(revisedReviewKinds as string[])],
                reviewPolicy: revisedReviewPolicy.policy,
                reviewPolicyPinned: revisedReviewPolicy.pinned,
              }),
              validationReport: JSON.stringify({ issues, errors: 0 }),
              authorId: actor?.id ?? null,
              expectedHeadCommit: review.head_commit as string,
              expectedBranchName: review.branch_name as string,
              baseRevision,
            });
            if (!updated) {
              await store.cleanupDraft(branchName).catch(() => undefined);
              return reply.code(409).send({ code: "REVIEW_REVISION_CONFLICT" });
            }
            await audit(
              db,
              request,
              "review.revise",
              "review",
              request.params.id,
              { vaultId: String(review.vault_id), draftRevision },
              String(review.space_id),
            );
            await store
              .cleanupDraft(String(review.branch_name))
              .catch(async (cleanupError) =>
                recordReviewEscape(
                  db,
                  String(review.space_id),
                  "Superseded review draft cleanup failed",
                  {
                    reviewId: request.params.id,
                    branchName: review.branch_name,
                    error:
                      cleanupError instanceof Error
                        ? cleanupError.message
                        : String(cleanupError),
                  },
                ),
              );
            return { ...updated, draftRevision };
          } catch (error) {
            await store.cleanupDraft(branchName).catch(() => undefined);
            throw error;
          }
        },
      );
    },
  );

  // The proposed files whole, to correct them: a difference is not a file.
  app.get<{ Params: { id: string } }>(
    "/v1/reviews/:id/files",
    { preHandler: requirePermission("knowledge:propose") },
    async (request, reply) => {
      const actor = actorOf(request);
      const review = await readReviewInSpaces(
        db,
        request.params.id,
        spaceIdsForPermission(actor, "knowledge:propose"),
      );
      if (
        !review ||
        !(await canAccessReview(db, actor, review, "knowledge:propose"))
      )
        return reply.code(404).send({ code: "REVIEW_NOT_FOUND" });
      const store = await knowledgeStoreOf(db, String(review.vault_id));
      return {
        files: await Promise.all(
          [...new Set(reviewPaths(review))].map(async (path) => ({
            path,
            content: await store.showFile(String(review.head_commit), path),
          })),
        ),
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/v1/reviews/:id",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const review = await readReviewInSpaces(
        db,
        request.params.id,
        spaceIdsForPermission(actorOf(request), "knowledge:read"),
      );
      if (!review) return reply.code(404).send({ code: "REVIEW_NOT_FOUND" });
      if (
        !(await canAccessReview(db, actorOf(request), review, "knowledge:read"))
      ) {
        return reply.code(404).send({ code: "REVIEW_NOT_FOUND" });
      }
      const comments = await listReviewComments(db, request.params.id);
      const impactManifest =
        review.impact_manifest &&
        typeof review.impact_manifest === "object" &&
        !Array.isArray(review.impact_manifest)
          ? (review.impact_manifest as Record<string, unknown>)
          : {};
      const reviewContext =
        impactManifest.reviewContext &&
        typeof impactManifest.reviewContext === "object" &&
        !Array.isArray(impactManifest.reviewContext)
          ? (impactManifest.reviewContext as Record<string, unknown>)
          : {};
      const proposedChanges = Array.isArray(impactManifest.proposedChanges)
        ? impactManifest.proposedChanges
        : Array.isArray(impactManifest.proposed_changes)
          ? impactManifest.proposed_changes
          : [];
      const impactedRaw = Array.isArray(impactManifest.impactedDocumentIds)
        ? impactManifest.impactedDocumentIds
        : Array.isArray(impactManifest.impacted_document_ids)
          ? impactManifest.impacted_document_ids
          : [];
      const impactedDocumentIds = [
        ...new Set(
          impactedRaw.filter(
            (value): value is string =>
              typeof value === "string" &&
              /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
                value,
              ),
          ),
        ),
      ];
      const proposedPaths = [
        ...new Set(
          proposedChanges.flatMap((entry) => {
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
              return [];
            }
            const value = (entry as Record<string, unknown>).path;
            return typeof value === "string" && value.trim()
              ? [value.trim()]
              : [];
          }),
        ),
      ];
      const reviewEvidence = Array.isArray(reviewContext.evidence)
        ? reviewContext.evidence
        : [];
      const evidenceRaw = [
        ...(Array.isArray(impactManifest.evidenceIds)
          ? impactManifest.evidenceIds
          : Array.isArray(impactManifest.evidence_ids)
            ? impactManifest.evidence_ids
            : []),
        ...reviewEvidence.flatMap((entry) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            return [];
          }
          const id = (entry as Record<string, unknown>).id;
          return typeof id === "string" ? [id] : [];
        }),
      ];
      const evidenceIds = [
        ...new Set(
          evidenceRaw.filter(
            (value): value is string =>
              typeof value === "string" &&
              /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
                value,
              ),
          ),
        ),
      ];
      const vaultId =
        typeof review.vault_id === "string" ? review.vault_id : null;
      const relatedTargets = [
        ...new Set([
          ...impactedDocumentIds,
          ...proposedPaths,
          request.params.id,
        ]),
      ];

      const emptyRows = Promise.resolve([] as Record<string, unknown>[]);
      const spaceId = review.space_id as string;
      const [
        evidenceDetails,
        assuranceFindings,
        graphImpact,
        codeImpact,
        temporalHead,
        temporalFacts,
        affectedEvals,
        affectedTests,
      ] = await Promise.all([
        vaultId && evidenceIds.length
          ? readReviewEvidenceDetails(db, spaceId, vaultId, evidenceIds)
          : emptyRows,
        vaultId && relatedTargets.length
          ? readReviewAssuranceFindings(db, spaceId, vaultId, relatedTargets)
          : emptyRows,
        vaultId && impactedDocumentIds.length
          ? readReviewGraphImpact(db, spaceId, vaultId, impactedDocumentIds)
          : emptyRows,
        vaultId
          ? readReviewCodeImpact(
              db,
              spaceId,
              vaultId,
              request.params.id,
              impactedDocumentIds,
            )
          : emptyRows,
        vaultId ? readReviewTemporalHead(db, spaceId, vaultId) : emptyRows,
        vaultId && evidenceIds.length
          ? readReviewTemporalFacts(db, spaceId, vaultId, evidenceIds)
          : emptyRows,
        vaultId
          ? readReviewAffectedEvals(db, spaceId, vaultId, request.params.id)
          : emptyRows,
        vaultId
          ? readReviewAffectedTests(
              db,
              spaceId,
              vaultId,
              request.params.id,
              impactedDocumentIds,
            )
          : emptyRows,
      ]);

      const approvalStatus = await reviewApprovalStatus(db, review);
      const store = await knowledgeStoreOf(db, String(review.vault_id));
      const diff = await store
        .diff(String(review.base_commit), String(review.head_commit))
        .catch(() => "");
      return {
        ...review,
        comments,
        diff,
        reviewPolicy: approvalStatus.policy,
        approvalProgress: {
          reviewRound: approvalStatus.reviewRound,
          count: approvalStatus.approvalCount,
          minimumApprovals: approvalStatus.minimumApprovals,
          remainingApprovals: approvalStatus.remainingApprovals,
          pinned: approvalStatus.pinned,
        },
        approvals: approvalStatus.approvals,
        evidenceDetails,
        assuranceFindings,
        graphImpact,
        codeImpact,
        temporalImpact: {
          head: temporalHead[0] ?? null,
          facts: temporalFacts,
        },
        affectedEvals,
        affectedTests,
      };
    },
  );

  app.post<{
    Params: { id: string };
    Body: { decision: string; reason?: string };
  }>(
    "/v1/reviews/:id/decision",
    { preHandler: requirePermission("knowledge:review") },
    async (request, reply) => {
      const decision = String(request.body?.decision ?? "").toUpperCase();
      if (!["APPROVE", "REJECT", "REQUEST_CHANGES"].includes(decision)) {
        return reply.code(400).send({ code: "INVALID_REVIEW_DECISION" });
      }
      if (!request.body?.reason?.trim()) {
        return reply.code(400).send({ code: "REVIEW_REASON_REQUIRED" });
      }
      const review = await readReviewInSpaces(
        db,
        request.params.id,
        spaceIdsForPermission(actorOf(request), "knowledge:review"),
      );
      if (!review) return reply.code(404).send({ code: "REVIEW_NOT_FOUND" });
      if (
        !review ||
        !(await canAccessReview(
          db,
          actorOf(request),
          review,
          "knowledge:review",
        ))
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      if (!["PENDING", "CHANGES_REQUESTED"].includes(String(review.status))) {
        return reply
          .code(409)
          .send({ code: "REVIEW_ALREADY_DECIDED", status: review.status });
      }
      const actor = actorOf(request);
      // Agents decide reviews only when the team policy grants it to them
      // (REVIEW_DECISION, default DENY: people decide).
      if (actor?.principalKind === "AGENT_PROCESS") {
        const granted = resolveGovernedActionDecision(
          await vaultGovernancePolicyRules(db.pool, String(review.vault_id)),
          "REVIEW_DECISION",
          actor.principalId,
        );
        if (granted !== "ALLOW") {
          await audit(
            db,
            request,
            "review.agent_decision_denied",
            "review",
            request.params.id,
            { vaultId: String(review.vault_id), decision },
            String(review.space_id),
          );
          return reply.code(403).send({
            code: "TEAM_POLICY_DENIED",
            action: "REVIEW_DECISION",
          });
        }
      }
      if (decision === "APPROVE") {
        if (
          !hasUnrestrictedPathAccess(
            actor,
            String(review.space_id),
            "knowledge:review",
          )
        ) {
          return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
        }
        if (!actor)
          return reply.code(401).send({ code: "AUTHENTICATION_REQUIRED" });
        if (
          !(await reviewSourceIsCurrent(
            db.pool,
            (review.impact_manifest ?? {}) as Record<string, unknown>,
          ))
        ) {
          return reply.code(409).send({ code: "SOURCE_REVISION_SUPERSEDED" });
        }
        let approval: Awaited<ReturnType<typeof recordReviewApproval>>;
        try {
          approval = await recordReviewApproval(db, {
            reviewId: request.params.id,
            actor,
            reason: request.body.reason ?? "",
          });
        } catch (error) {
          const code = error instanceof Error ? error.message : String(error);
          if (
            code === REVIEW_SELF_APPROVAL_DENIED ||
            code === REVIEW_PERSON_SELF_APPROVAL_DENIED
          ) {
            await audit(
              db,
              request,
              code === REVIEW_SELF_APPROVAL_DENIED
                ? "review.agent_self_approval_denied"
                : "review.person_self_approval_denied",
              "review",
              request.params.id,
              {
                vaultId: String(review.vault_id),
                authorId: review.author_id ?? null,
                authorPrincipalId: review.author_principal_id ?? null,
              },
              String(review.space_id),
            );
          }
          const status = reviewPolicyDecisionHttpStatus(code);
          if (status) return reply.code(status).send({ code });
          throw error;
        }
        await audit(
          db,
          request,
          "review.approval_recorded",
          "review",
          request.params.id,
          {
            vaultId: String(review.vault_id),
            reviewerRole: approval.reviewerRole,
            approvalCount: approval.approvalCount,
            minimumApprovals: approval.minimumApprovals,
            duplicate: approval.duplicate,
            reviewRound: approval.reviewRound,
            ...(approval.selfApproval === "AGENT"
              ? { agentSelfApproval: true }
              : {}),
            ...(approval.selfApproval === "PERSON"
              ? { personSelfApproval: true }
              : {}),
          },
          String(review.space_id),
        );
        if (!approval.quorumReached) {
          return {
            id: request.params.id,
            status: "PENDING",
            approvalProgress: {
              reviewRound: approval.reviewRound,
              count: approval.approvalCount,
              minimumApprovals: approval.minimumApprovals,
              remainingApprovals:
                approval.minimumApprovals - approval.approvalCount,
              duplicate: approval.duplicate,
            },
          };
        }
        const store = await knowledgeStoreOf(db, String(review.vault_id));
        const publicationKey = repositoryPublicationKey(
          managedRepositoryPath(),
        );
        const lockOwner = `approve:${request.params.id}:${request.id}`;
        if (
          !(await waitForRepositoryPublicationLock(
            db,
            publicationKey,
            lockOwner,
          ))
        ) {
          return reply.code(409).send({ code: "PUBLICATION_LOCKED" });
        }
        let revision: string | null = null;
        try {
          // A damaged managed repository (for example after an interrupted
          // gc) is refused before the review is claimed, so the review stays
          // PENDING instead of entering publication recovery.
          try {
            await store.assertHealthy();
          } catch (error) {
            if (error instanceof ManagedRepositoryUnavailableError) {
              return reply.code(503).send({ code: error.code });
            }
            throw error;
          }
          // Another review may have taken the id since this was proposed.
          try {
            const head = String(review.head_commit);
            const changes = await Promise.all(
              reviewPaths(review).map(async (path) => {
                // A draft that is gone fails as a publication, below.
                const content = await store
                  .showFile(head, path)
                  .catch(() => null);
                return content === null ? [] : [{ path, content }];
              }),
            );
            await assertDocumentIdentities(
              db,
              store,
              String(review.vault_id),
              changes.flat(),
            );
          } catch (error) {
            if (error instanceof DocumentIdentityError)
              return reply
                .code(error.statusCode)
                .send({ code: error.code, path: error.path });
            throw error;
          }
          let claimedReview: Record<string, unknown>;
          try {
            claimedReview = await claimReviewForPublication(db, {
              reviewId: request.params.id,
              expectedHeadCommit: approval.headCommit,
              expectedPolicyFingerprint: approval.policyFingerprint,
              expectedReviewRound: approval.reviewRound,
              actorId: actor.id,
              reason: request.body.reason ?? "",
            });
          } catch (error) {
            const code = error instanceof Error ? error.message : String(error);
            const status = reviewPolicyDecisionHttpStatus(code);
            if (status) return reply.code(status).send({ code });
            throw error;
          }
          await renewPublicationLock(db, publicationKey, lockOwner);
          revision = await withSpan(
            "review.publish",
            { "akp.review.operation": "approve" },
            () =>
              store.mergeDraft(
                String(review.branch_name),
                String(review.base_commit),
                String(review.head_commit),
                process.env.AKP_GIT_AUTHOR_NAME ??
                  "Architecture Knowledge Platform",
                process.env.AKP_GIT_AUTHOR_EMAIL ?? "akp@localhost",
              ),
          );
          await renewPublicationLock(db, publicationKey, lockOwner);
          await withPostgresTransaction(db, async (publicationClient) => {
            const finalized = await finalizePublicationTransaction(
              publicationClient,
              claimedReview,
              revision as string,
            );
            if (!finalized) throw new Error("PUBLICATION_STATE_LOST");
          });
          await audit(
            db,
            request,
            "review.approve",
            "review",
            request.params.id,
            { vaultId: String(review.vault_id), revision },
            String(review.space_id),
          );
          await store
            .cleanupDraft(String(review.branch_name))
            .catch(async (cleanupError) =>
              recordReviewEscape(
                db,
                String(review.space_id),
                "Published review draft cleanup failed",
                {
                  reviewId: request.params.id,
                  error:
                    cleanupError instanceof Error
                      ? cleanupError.message
                      : String(cleanupError),
                },
              ),
            );
          return {
            id: request.params.id,
            status: "APPROVED",
            mergedCommit: revision,
            approvalProgress: {
              reviewRound: approval.reviewRound,
              count: approval.approvalCount,
              minimumApprovals: approval.minimumApprovals,
              remainingApprovals: 0,
            },
            indexing: "PENDING",
            queuedEvents: [
              "KnowledgePublished",
              "CorpusRevisionPublished",
              "LexicalIndexUpdateRequested",
              "VectorIndexUpdateRequested",
              "GraphIndexUpdateRequested",
              "ContextPackInvalidationRequested",
              "ImpactedEvalRunRequested",
            ],
          };
        } catch (error) {
          // A stale base or moved draft head is detected before anything is
          // written: main is exactly as another publication left it, so the
          // state is not ambiguous. The review goes back to its author.
          if (
            !revision &&
            /OPTIMISTIC_BASE_CONFLICT|DRAFT_HEAD_CONFLICT/.test(String(error))
          ) {
            await returnConflictedPublicationToAuthor(
              db,
              request.params.id,
              PUBLICATION_CONFLICT_REASON,
            );
            await audit(
              db,
              request,
              "review.publication_conflict",
              "review",
              request.params.id,
              { vaultId: String(review.vault_id) },
              String(review.space_id),
            );
            return reply.code(409).send({ code: "PUBLICATION_CONFLICT" });
          }
          let compensatingRevision: string | null = null;
          let observedMainRevision: string | null = null;
          let compensationSucceeded = false;
          if (revision) {
            try {
              compensatingRevision = await store.rollbackMain(revision);
              compensationSucceeded = true;
            } catch (compensationError) {
              await recordReviewEscape(
                db,
                String(review.space_id),
                "Publication compensation failed",
                {
                  reviewId: request.params.id,
                  mergedRevision: revision,
                  error:
                    compensationError instanceof Error
                      ? compensationError.message
                      : String(compensationError),
                },
              );
            }
          } else {
            try {
              observedMainRevision = await store.revision();
              compensationSucceeded =
                observedMainRevision === String(review.base_commit);
            } catch {
              compensationSucceeded = false;
            }
          }
          if (compensationSucceeded) {
            const canonicalRevision =
              compensatingRevision ?? observedMainRevision ?? null;
            if (!canonicalRevision) {
              throw new Error("PUBLICATION_COMPENSATION_REVISION_REQUIRED");
            }
            const compensationStateError = await persistPublicationCompensation(
              db,
              {
                reviewId: request.params.id,
                canonicalRevision,
                reason:
                  "Publication failed safely; retry from the compensated Git revision.",
                vaultId: review.vault_id as string,
                spaceId: review.space_id as string,
              },
            );
            if (compensationStateError) {
              await recordReviewEscape(
                db,
                String(review.space_id),
                "Publication compensation state persistence failed",
                {
                  reviewId: request.params.id,
                  canonicalRevision,
                  error:
                    compensationStateError instanceof Error
                      ? compensationStateError.message
                      : String(compensationStateError),
                },
              );
              await requirePublicationRecovery(
                db,
                request.params.id,
                "Canonical Git was compensated but revision authority requires manual reconciliation.",
              );
            }
          } else {
            await requirePublicationRecovery(
              db,
              request.params.id,
              "Publication state is ambiguous; manual reconciliation is required.",
            );
          }
          await recordReviewEscape(
            db,
            String(review.space_id),
            error instanceof Error ? error.message : String(error),
            {
              reviewId: request.params.id,
              mergedRevision: revision,
              compensatingRevision,
              observedMainRevision,
              compensationSucceeded,
            },
          );
          const conflict =
            /OPTIMISTIC_BASE_CONFLICT|DRAFT_HEAD_CONFLICT|PUBLICATION_LOCK_LOST/.test(
              String(error),
            );
          return reply.code(conflict ? 409 : 500).send({
            code: conflict ? "PUBLICATION_CONFLICT" : "PUBLICATION_FAILED",
          });
        } finally {
          await releaseRepositoryPublicationLock(db, publicationKey, lockOwner);
        }
      }
      const reviewStatus =
        decision === "REJECT" ? "REJECTED" : "CHANGES_REQUESTED";
      const transitioned = await decideReview(db, {
        reviewId: request.params.id,
        status: reviewStatus,
        actorId: actor?.id ?? null,
        reason: request.body.reason ?? null,
        spaceId: review.space_id as string,
      });
      if (!transitioned) {
        return reply.code(409).send({ code: "REVIEW_ALREADY_DECIDED" });
      }
      const relatedJobId = (review.impact_manifest as Record<string, unknown>)
        ?.jobId;
      if (typeof relatedJobId === "string") {
        // While changes are made the job goes on waiting for its review: in
        // any earlier state the worker would take it and propose it again.
        await recordReviewDecisionOnIngestJob(db, {
          jobId: relatedJobId,
          state: decision === "REJECT" ? "CANCELLED" : "REVIEW_REQUIRED",
          result: {
            reviewDecision: decision,
            reason: request.body.reason ?? null,
          },
          spaceId: review.space_id as string,
          vaultId: review.vault_id as string,
        });
      }
      await audit(
        db,
        request,
        `review.${decision.toLowerCase()}`,
        "review",
        request.params.id,
        { vaultId: String(review.vault_id) },
        String(review.space_id),
      );
      if (decision === "REJECT") {
        await withManagedRepositoryDraft(
          db,
          managedRepositoryPath(),
          async () =>
            (await knowledgeStoreOf(db, String(review.vault_id))).cleanupDraft(
              String(review.branch_name),
            ),
        ).catch(async (cleanupError) => {
          await recordReviewEscape(
            db,
            String(review.space_id),
            "Rejected review draft cleanup failed",
            {
              reviewId: request.params.id,
              error:
                cleanupError instanceof Error
                  ? cleanupError.message
                  : String(cleanupError),
            },
          );
        });
      }
      return { id: request.params.id, status: reviewStatus };
    },
  );

  app.post<{ Params: { id: string }; Body: { reason: string } }>(
    "/v1/reviews/:id/rollback",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      if (!request.body?.reason?.trim()) {
        return reply.code(400).send({ code: "ROLLBACK_REASON_REQUIRED" });
      }
      const review = await readRollbackableReview(
        db,
        request.params.id,
        spaceIdsForPermission(actorOf(request), "admin"),
      );
      if (!review || !review.merged_commit) {
        return reply.code(409).send({ code: "REVIEW_NOT_ROLLBACKABLE" });
      }
      if (
        !review ||
        !(await canAccessReview(db, actorOf(request), review, "admin")) ||
        !hasUnrestrictedPathAccess(
          actorOf(request),
          String(review.space_id),
          "admin",
        )
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const store = await knowledgeStoreOf(db, String(review.vault_id));
      const publicationKey = repositoryPublicationKey(managedRepositoryPath());
      const lockOwner = `rollback:${request.params.id}:${request.id}`;
      if (
        !(await acquireRepositoryPublicationLock(db, publicationKey, lockOwner))
      ) {
        return reply.code(409).send({ code: "PUBLICATION_LOCKED" });
      }
      let revision: string | null = null;
      try {
        if (
          !(await claimReviewRollback(
            db,
            request.params.id,
            review.space_id as string,
          ))
        ) {
          return reply.code(409).send({ code: "REVIEW_NOT_ROLLBACKABLE" });
        }
        await renewPublicationLock(db, publicationKey, lockOwner);
        revision = await withSpan(
          "review.rollback",
          { "akp.review.operation": "rollback" },
          () => store.rollbackMain(String(review.merged_commit)),
        );
        await renewPublicationLock(db, publicationKey, lockOwner);
        const manifest = (review.impact_manifest ?? {}) as Record<
          string,
          unknown
        >;
        const jobId = manifest.jobId;
        await renewPublicationLock(db, publicationKey, lockOwner);
        const rolledBackRevision = revision;
        await withPostgresTransaction(db, async (rollbackClient) => {
          if (
            !(await completeReviewRollback(
              rollbackClient,
              request.params.id,
              request.body.reason.trim(),
            ))
          ) {
            throw new Error("ROLLBACK_STATE_CONFLICT");
          }
          if (
            !(await advanceVaultCurrentRevision(
              rollbackClient,
              review.vault_id as string,
              review.space_id as string,
              rolledBackRevision,
            ))
          ) {
            throw new Error("ROLLBACK_VAULT_UNAVAILABLE");
          }
          await appendRollbackLifecycle(rollbackClient, {
            reviewId: request.params.id,
            ...(typeof jobId === "string" ? { jobId } : {}),
            spaceId: String(review.space_id),
            vaultId: String(review.vault_id ?? ""),
            revision: rolledBackRevision,
            manifest,
          });
        });
        await audit(
          db,
          request,
          "review.rollback",
          "review",
          request.params.id,
          {
            vaultId: String(review.vault_id),
            revision,
            indexing: "PENDING",
          },
          String(review.space_id),
        );
        return {
          id: request.params.id,
          status: "ROLLED_BACK",
          revision,
          indexing: "PENDING",
          queuedEvents: [
            "CorpusRevisionPublished",
            "LexicalIndexUpdateRequested",
            "VectorIndexUpdateRequested",
            "GraphIndexUpdateRequested",
            "ContextPackInvalidationRequested",
            "ImpactedEvalRunRequested",
          ],
        };
      } catch (error) {
        let recoveryRevision: string | null = null;
        let recoverySucceeded = revision === null;
        if (revision) {
          try {
            recoveryRevision = await store.rollbackMain(revision);
            await indexMergedChanges(db, review, recoveryRevision);
            recoverySucceeded = true;
          } catch (recoveryError) {
            await recordReviewEscape(
              db,
              String(review.space_id),
              "Rollback compensation failed",
              {
                reviewId: request.params.id,
                rollbackRevision: revision,
                error:
                  recoveryError instanceof Error
                    ? recoveryError.message
                    : String(recoveryError),
              },
            );
          }
        }
        if (recoverySucceeded) {
          // Nothing was undone: main is where the last publication left it.
          const canonicalRevision =
            recoveryRevision ?? (await store.revision().catch(() => null));
          if (!canonicalRevision) {
            recoverySucceeded = false;
          } else {
            const recoveryStateError = await persistRollbackRecovery(db, {
              reviewId: request.params.id,
              reason:
                "Rollback failed and canonical Git was restored; inspect the Error Book.",
              vaultId: review.vault_id as string,
              spaceId: review.space_id as string,
              canonicalRevision,
            });
            if (recoveryStateError) {
              recoverySucceeded = false;
              await recordReviewEscape(
                db,
                String(review.space_id),
                "Rollback recovery state persistence failed",
                {
                  reviewId: request.params.id,
                  canonicalRevision,
                  error:
                    recoveryStateError instanceof Error
                      ? recoveryStateError.message
                      : String(recoveryStateError),
                },
              );
            }
          }
        }
        if (!recoverySucceeded) {
          await requireRollbackRecovery(
            db,
            request.params.id,
            "Rollback recovery requires operator intervention; inspect the Error Book.",
          );
        }
        await recordReviewEscape(
          db,
          String(review.space_id),
          error instanceof Error ? error.message : String(error),
          {
            reviewId: request.params.id,
            rollbackRevision: revision,
            recoveryRevision,
            recoverySucceeded,
          },
        );
        return error instanceof RollbackConflictError
          ? reply.code(409).send({ code: error.code })
          : reply.code(500).send({ code: "ROLLBACK_FAILED" });
      } finally {
        await releaseRepositoryPublicationLock(db, publicationKey, lockOwner);
      }
    },
  );

  app.post<{
    Params: { id: string };
    Body: { body: string; path?: string; line?: number };
  }>(
    "/v1/reviews/:id/comments",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      if (!request.body?.body?.trim())
        return reply.code(400).send({ code: "COMMENT_REQUIRED" });
      const review = await readReviewInSpaces(
        db,
        request.params.id,
        spaceIdsForPermission(actorOf(request), "knowledge:read"),
      );
      if (!review) {
        return reply.code(404).send({ code: "REVIEW_NOT_FOUND" });
      }
      // Whoever may propose takes part in it too, without being let decide.
      const permission = (await canAccessReview(
        db,
        actorOf(request),
        review,
        "knowledge:review",
      ))
        ? "knowledge:review"
        : "knowledge:propose";
      if (
        permission === "knowledge:propose" &&
        !(await canAccessReview(db, actorOf(request), review, permission))
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const commentPath = request.body.path?.trim();
      if (
        commentPath &&
        (!reviewPaths(review).includes(commentPath) ||
          !hasPathAccess(
            actorOf(request),
            String(review.space_id),
            permission,
            commentPath,
          ))
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const comment = await insertReviewComment(db, {
        reviewId: request.params.id,
        authorId: actorOf(request)?.id ?? null,
        path: request.body.path ?? null,
        line: request.body.line ?? null,
        body: request.body.body.trim(),
        spaceIds: spaceIdsForPermission(actorOf(request), permission),
      });
      if (!comment) return reply.code(404).send({ code: "REVIEW_NOT_FOUND" });
      await audit(
        db,
        request,
        "review.comment.create",
        "review_comment",
        String(comment.id ?? ""),
        {
          vaultId: String(review.vault_id),
          path: request.body.path ?? null,
          line: request.body.line ?? null,
        },
        String(review.space_id),
      );
      return reply.code(201).send(comment);
    },
  );
}

/** Knowledge kinds the vault's active profile accepts in a proposal. */
async function allowedKnowledgeKinds(
  db: Postgres,
  spaceId: string,
  vaultId: string,
): Promise<string[]> {
  try {
    const context = await vaultProfileContext(db, spaceId, vaultId);
    return Object.keys(context.profile.knowledgeKinds).sort();
  } catch {
    return [];
  }
}
