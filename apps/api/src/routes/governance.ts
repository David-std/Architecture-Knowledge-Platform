import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  blockDocumentsDownstreamOfSource,
  createContradictionCluster,
  invalidateDocumentsDownstream,
  listContradictionClusters,
  listEnabledVaultsForLint,
  listErrorBookEntries,
  listVaultIndexRevisions,
  markDocumentVerified,
  pathMatchesVaultPrefix,
  readContradictionCluster,
  readContradictionMembers,
  readDocumentScopes,
  readGovernedDocument,
  readSourceScope,
  readVaultImportRegistration,
  recordStaleClaimError,
  resolveAuthorizedVaultScope,
  resolveContradictionCluster,
  retireSource,
  runKnowledgeLint,
  type Postgres,
} from "@akp/postgres";
import {
  importVaultReadOnly,
  type VaultImportProfile,
} from "@akp/vault-importer";
import {
  actorOf,
  audit,
  hasPathAccess,
  hasSpaceAccess,
  hasUnrestrictedPathAccess,
  requirePermission,
  spaceIdsForPermission,
  unrestrictedSpaceIdsForPermission,
} from "../auth.js";
import {
  rebuildManagedRelations,
  projectedManagedRevision,
  rebuildSpaceProjections,
  withVaultIndexTurn,
} from "@akp/indexing";
import { executeScopedKnowledgeRetrieval } from "@akp/retrieval-engine";
import {
  retrievalAuthorizationErrorStatus,
  resolveAuthorizedKnowledgeRetrieval,
} from "../retrieval/authorized-scope.js";

async function resolveDocument(
  db: Postgres,
  id: string,
  spaceIds: string[],
): Promise<Record<string, unknown> | null> {
  return (await readGovernedDocument(db, { id, spaceIds })) ?? null;
}

type GovernancePermission =
  | "knowledge:read"
  | "source:read"
  | "source:write"
  | "knowledge:propose"
  | "knowledge:curate"
  | "knowledge:review"
  | "eval:run"
  | "admin";

const SENSITIVE_OPERATIONAL_METADATA_KEY =
  /^(?:source(?:uri|_uri|path|_path)|local(?:path|_path)|absolute(?:path|_path)|repository(?:path|_path)|root(?:path|_path)|canonical(?:path|_path)|object(?:key|_key)|endpoint|host|password|secret|token|credential|api[_-]?key|access[_-]?token|refresh[_-]?token)$/i;
const ABSOLUTE_OPERATIONAL_PATH_TOKEN =
  /(?:[A-Za-z]:[\\/]|\\\\|file:\/\/|\/(?:Users|home|tmp|var)\/)[^\s"']+/g;

function sanitizeOperationalMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeOperationalMetadata);
  if (typeof value === "string") {
    return value.replaceAll(ABSOLUTE_OPERATIONAL_PATH_TOKEN, "[REDACTED_PATH]");
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !SENSITIVE_OPERATIONAL_METADATA_KEY.test(key))
      .map(([key, entry]) => [key, sanitizeOperationalMetadata(entry)]),
  );
}

/** Resolve the effective vault grant before touching a vault-owned record. */
async function governanceVaultAccess(
  db: Postgres,
  actor: ReturnType<typeof actorOf>,
  spaceId: string,
  vaultId: string,
  permission: GovernancePermission,
): Promise<{ pathPrefix: string | null; permissions: string[] } | null> {
  if (!actor || !vaultId) return null;
  try {
    const scope = await resolveAuthorizedVaultScope(db, {
      userId: actor.id,
      spaceId,
      vaultId,
      vaultIds: [vaultId],
      permission,
      federated: false,
    });
    return scope.accessByVault[vaultId] ?? null;
  } catch {
    return null;
  }
}

/** Enumerate only vaults the actor may actually operate on. */
async function governanceAuthorizedVaultIds(
  db: Postgres,
  actor: ReturnType<typeof actorOf>,
  spaces: readonly string[],
  permission: GovernancePermission,
  unrestrictedOnly = false,
): Promise<string[]> {
  if (!actor) return [];
  const ids = new Set<string>();
  for (const spaceId of spaces) {
    try {
      const scope = await resolveAuthorizedVaultScope(db, {
        userId: actor.id,
        spaceId,
        permission,
        federated: true,
      });
      scope.vaultIds.forEach((vaultId) => {
        const access = scope.accessByVault[vaultId];
        if (unrestrictedOnly && access?.pathPrefix !== null) return;
        ids.add(vaultId);
      });
    } catch {
      // Keep inaccessible private vaults indistinguishable from absent ones.
    }
  }
  return [...ids];
}

export function registerGovernanceRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  app.post<{ Params: { id: string }; Body: { reason?: string } }>(
    "/v1/sources/:id/retire",
    { preHandler: requirePermission("knowledge:curate") },
    async (request, reply) => {
      const actor = actorOf(request);
      const candidateSource = await readSourceScope(db, {
        sourceId: request.params.id,
        spaceIds: spaceIdsForPermission(actor, "knowledge:curate"),
      });
      if (!candidateSource) {
        return reply.code(404).send({ code: "SOURCE_NOT_FOUND" });
      }
      const sourceAccess = await governanceVaultAccess(
        db,
        actor,
        candidateSource.space_id,
        candidateSource.vault_id,
        "knowledge:curate",
      );
      if (
        !sourceAccess ||
        sourceAccess.pathPrefix !== null ||
        !hasUnrestrictedPathAccess(
          actor,
          candidateSource.space_id,
          "knowledge:curate",
        )
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const row = await retireSource(db, {
        sourceId: request.params.id,
        spaceIds: spaceIdsForPermission(actor, "knowledge:curate"),
        vaultId: candidateSource.vault_id,
        metadataJson: JSON.stringify({
          retiredAt: new Date().toISOString(),
          reason: request.body?.reason ?? "Source retired",
        }),
      });
      if (!row) return reply.code(404).send({ code: "SOURCE_NOT_FOUND" });
      const impacted = await blockDocumentsDownstreamOfSource(db, {
        spaceId: row.space_id,
        sourceSha256: row.sha256,
        sourceExternalId: `SRC-INGEST-${String(row.sha256).slice(0, 12).toUpperCase()}`,
        vaultId: row.vault_id,
      });
      await audit(
        db,
        request,
        "source.retire",
        "source",
        request.params.id,
        {
          vaultId: String(row.vault_id),
          impacted: impacted.length,
        },
        String(row.space_id),
      );
      const lint = await runKnowledgeLint(
        db,
        String(row.space_id),
        String(row.vault_id),
        "SOURCE_UPDATE",
      );
      return { source: row, impacted, lint };
    },
  );

  app.post<{
    Params: { id: string };
    Body: { severity?: string; reason?: string };
  }>(
    "/v1/knowledge/:id/invalidate",
    { preHandler: requirePermission("knowledge:review") },
    async (request, reply) => {
      const actor = actorOf(request);
      const seed = await resolveDocument(
        db,
        request.params.id,
        spaceIdsForPermission(actor, "knowledge:review"),
      );
      if (!seed) return reply.code(404).send({ code: "DOCUMENT_NOT_FOUND" });
      const spaceId = String(seed.space_id);
      const vaultId = String(seed.vault_id ?? "");
      const seedAccess = await governanceVaultAccess(
        db,
        actor,
        spaceId,
        vaultId,
        "knowledge:review",
      );
      if (
        !hasSpaceAccess(actor, spaceId, "knowledge:review") ||
        !hasPathAccess(actor, spaceId, "knowledge:review", String(seed.path)) ||
        !seedAccess ||
        !pathMatchesVaultPrefix(String(seed.path), seedAccess.pathPrefix) ||
        !hasUnrestrictedPathAccess(actor, spaceId, "knowledge:review")
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const blocked =
        String(request.body?.severity ?? "WARN").toUpperCase() === "BLOCK";
      const reason =
        request.body?.reason?.trim() || "Upstream knowledge changed.";
      const impacted = await invalidateDocumentsDownstream(db, {
        seedDocumentId: seed.id,
        refreshStatus: blocked ? "STALE_BLOCKED" : "STALE_PENDING_REVIEW",
        reason,
        spaceId,
        vaultId,
      });
      await recordStaleClaimError(db, {
        spaceId,
        vaultId: seed.vault_id,
        reason,
        metadataJson: JSON.stringify({
          vaultId: seed.vault_id,
          seedDocumentId: seed.id,
          impactedDocumentIds: impacted.map((row) => row.id),
        }),
      });
      await audit(
        db,
        request,
        "knowledge.invalidate",
        "knowledge_document",
        String(seed.id),
        {
          vaultId,
          severity: blocked ? "BLOCK" : "WARN",
          impacted: impacted.length,
        },
        spaceId,
      );
      return {
        seed,
        impacted,
        refreshStatus: blocked ? "STALE_BLOCKED" : "STALE_PENDING_REVIEW",
      };
    },
  );

  app.post<{ Params: { id: string }; Body: { reason?: string } }>(
    "/v1/knowledge/:id/verify",
    { preHandler: requirePermission("knowledge:review") },
    async (request, reply) => {
      const actor = actorOf(request);
      const seed = await resolveDocument(
        db,
        request.params.id,
        spaceIdsForPermission(actor, "knowledge:review"),
      );
      if (!seed) return reply.code(404).send({ code: "DOCUMENT_NOT_FOUND" });
      const seedAccess = await governanceVaultAccess(
        db,
        actor,
        String(seed.space_id),
        String(seed.vault_id ?? ""),
        "knowledge:review",
      );
      if (
        !hasPathAccess(
          actor,
          String(seed.space_id),
          "knowledge:review",
          String(seed.path),
        ) ||
        !seedAccess ||
        !pathMatchesVaultPrefix(String(seed.path), seedAccess.pathPrefix)
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const verified = await markDocumentVerified(db, {
        documentId: seed.id,
        spaceId: seed.space_id,
        vaultId: seed.vault_id,
      });
      await audit(
        db,
        request,
        "knowledge.verify",
        "knowledge_document",
        String(seed.id),
        {
          vaultId: String(seed.vault_id),
          reason: request.body?.reason ?? null,
        },
        String(seed.space_id),
      );
      return verified;
    },
  );

  app.post<{
    Body: {
      topic: string;
      documentIds: string[];
      authority?: string;
      scope?: string;
    };
  }>(
    "/v1/contradictions",
    { preHandler: requirePermission("knowledge:review") },
    async (request, reply) => {
      if (
        !request.body?.topic?.trim() ||
        (request.body.documentIds?.length ?? 0) < 2
      ) {
        return reply
          .code(400)
          .send({ code: "CONTRADICTION_REQUIRES_TWO_DOCUMENTS" });
      }
      const actor = actorOf(request);
      const documents = await readDocumentScopes(db, {
        documentIds: request.body.documentIds,
        spaceIds: spaceIdsForPermission(actor, "knowledge:review"),
      });
      if (documents.length !== request.body.documentIds.length) {
        return reply.code(403).send({ code: "DOCUMENT_SCOPE_MISMATCH" });
      }
      if (
        documents.some(
          (document) =>
            !hasPathAccess(
              actor,
              String(document.space_id),
              "knowledge:review",
              String(document.path),
            ),
        )
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const spaces = new Set(documents.map((row) => String(row.space_id)));
      if (spaces.size !== 1)
        return reply.code(400).send({ code: "CROSS_SPACE_CONTRADICTION" });
      const vaults = new Set(documents.map((row) => String(row.vault_id)));
      if (vaults.size !== 1 || vaults.has("null") || vaults.has("")) {
        return reply.code(400).send({ code: "CROSS_VAULT_CONTRADICTION" });
      }
      const spaceId = [...spaces][0]!;
      const vaultId = [...vaults][0]!;
      const vaultAccess = await governanceVaultAccess(
        db,
        actor,
        spaceId,
        vaultId,
        "knowledge:review",
      );
      if (!vaultAccess) {
        return reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      }
      if (
        documents.some(
          (document) =>
            !pathMatchesVaultPrefix(
              String(document.path),
              vaultAccess.pathPrefix,
            ),
        )
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const id = randomUUID();
      await createContradictionCluster(db, {
        id,
        spaceId,
        vaultId,
        topic: request.body.topic.trim(),
        documentIds: request.body.documentIds,
        authority: request.body.authority ?? null,
        scope: request.body.scope ?? null,
      });
      await audit(
        db,
        request,
        "contradiction.create",
        "contradiction_cluster",
        id,
        { vaultId },
        spaceId,
      );
      return reply.code(201).send({ id, status: "OPEN" });
    },
  );

  app.get(
    "/v1/contradictions",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const actor = actorOf(request);
      const spaceIds = unrestrictedSpaceIdsForPermission(
        actor,
        "knowledge:read",
      );
      if (!spaceIds.length) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const authorizedVaultIds = await governanceAuthorizedVaultIds(
        db,
        actor,
        spaceIds,
        "knowledge:read",
        true,
      );
      if (!authorizedVaultIds.length) return { contradictions: [] };
      const contradictions = await listContradictionClusters(db, {
        spaceIds,
        vaultIds: authorizedVaultIds,
      });
      return { contradictions };
    },
  );

  app.post<{
    Params: { id: string };
    Body: {
      resolution?: string;
      documentOutcomes?: Array<{
        documentId: string;
        lifecycle: "ACTIVE" | "SUPERSEDED";
      }>;
    };
  }>(
    "/v1/contradictions/:id/resolve",
    { preHandler: requirePermission("knowledge:review") },
    async (request, reply) => {
      const resolution = request.body?.resolution?.trim();
      if (!resolution) {
        return reply
          .code(400)
          .send({ code: "CONTRADICTION_RESOLUTION_REQUIRED" });
      }
      const actor = actorOf(request);
      const clusterRow = await readContradictionCluster(db, {
        clusterId: request.params.id,
        spaceIds: spaceIdsForPermission(actor, "knowledge:review"),
      });
      if (!clusterRow) {
        return reply.code(404).send({ code: "CONTRADICTION_NOT_FOUND" });
      }
      const clusterAccess = await governanceVaultAccess(
        db,
        actor,
        String(clusterRow.space_id),
        String(clusterRow.vault_id ?? ""),
        "knowledge:review",
      );
      if (
        !hasUnrestrictedPathAccess(
          actor,
          String(clusterRow.space_id),
          "knowledge:review",
        ) ||
        !clusterAccess ||
        clusterAccess.pathPrefix !== null
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      if (String(clusterRow.status) === "RESOLVED") {
        return reply.code(409).send({ code: "CONTRADICTION_ALREADY_RESOLVED" });
      }
      const outcomes = request.body.documentOutcomes ?? [];
      const memberIds = outcomes.map((outcome) => outcome.documentId);
      if (memberIds.length !== new Set(memberIds).size) {
        return reply.code(400).send({ code: "DUPLICATE_DOCUMENT_OUTCOME" });
      }
      if (memberIds.length) {
        const membership = await readContradictionMembers(db, {
          clusterId: request.params.id,
          documentIds: memberIds,
          spaceId: clusterRow.space_id,
          vaultId: clusterRow.vault_id,
        });
        if (membership.length !== memberIds.length) {
          return reply
            .code(400)
            .send({ code: "OUTCOME_DOCUMENT_NOT_IN_CLUSTER" });
        }
        if (
          membership.some(
            (member) =>
              !hasPathAccess(
                actor,
                String(member.space_id),
                "knowledge:review",
                String(member.path),
              ) ||
              !pathMatchesVaultPrefix(
                String(member.path),
                clusterAccess.pathPrefix,
              ),
          )
        ) {
          return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
        }
      }
      await resolveContradictionCluster(db, {
        clusterId: request.params.id,
        resolution,
        reviewerId: actor?.id ?? null,
        spaceId: clusterRow.space_id,
        vaultId: clusterRow.vault_id,
        outcomes,
      });
      await audit(
        db,
        request,
        "contradiction.resolve",
        "contradiction_cluster",
        request.params.id,
        {
          vaultId: String(clusterRow.vault_id),
          outcomeCount: outcomes.length,
        },
        String(clusterRow.space_id),
      );
      return {
        id: request.params.id,
        status: "RESOLVED",
        resolution,
        documentOutcomes: outcomes,
      };
    },
  );

  app.post<{
    Body: {
      query: string;
      spaceId: string;
      vaultIds: string[];
      federated?: boolean;
    };
  }>(
    "/v1/identity/check",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const query = request.body?.query?.trim();
      const spaceId = request.body?.spaceId;
      const vaultIds = request.body?.vaultIds ?? [];
      if (!query)
        return reply.code(400).send({ code: "IDENTITY_QUERY_REQUIRED" });
      if (!spaceId || vaultIds.length === 0) {
        return reply.code(400).send({ code: "VAULT_SCOPE_REQUIRED" });
      }
      if (!hasSpaceAccess(actorOf(request), spaceId, "knowledge:read")) {
        return reply.code(403).send({ code: "SPACE_ACCESS_DENIED" });
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      // Resolve the same effective principal/vault/path authority as Search
      // and Context. In particular, graph SQL seeds cannot escape the
      // intersection of credential scopes and the durable vault grant.
      let scope: Awaited<
        ReturnType<typeof resolveAuthorizedKnowledgeRetrieval>
      >;
      try {
        scope = await resolveAuthorizedKnowledgeRetrieval(db, actor, {
          spaceId,
          vaultIds,
          federated: Boolean(request.body.federated),
        });
      } catch (error) {
        const code =
          error instanceof Error ? error.message : "VAULT_ACCESS_DENIED";
        return reply
          .code(retrievalAuthorizationErrorStatus(code))
          .send({ code });
      }
      const hits = await executeScopedKnowledgeRetrieval(
        db,
        {
          query,
          spaceId,
          vaultIds: scope.vaultIds,
          federated: Boolean(request.body.federated),
          types: [],
          minimumTrust: "UNVERIFIED",
          mode: "COMPILED_ONLY",
          limit: 10,
        },
        scope,
        {},
      );
      const exact = hits.filter(
        (hit) =>
          hit.fusionContributions?.some(
            (contribution) => contribution.channel === "exact",
          ) ?? hit.reasons.some((reason) => reason.startsWith("exact:")),
      );
      return {
        classification:
          exact.length === 1
            ? "SAME_IDENTITY"
            : exact.length > 1
              ? "UNRESOLVED"
              : hits.length
                ? "POSSIBLE_DUPLICATE"
                : "DISTINCT_CONCEPT",
        candidates: hits,
        requiresReview:
          exact.length > 1 || (exact.length === 0 && hits.length > 0),
      };
    },
  );

  app.post<{ Body: { trigger?: string } }>(
    "/v1/lint/run",
    { preHandler: requirePermission("eval:run") },
    async (request, reply) => {
      const actor = actorOf(request);
      const trigger = String(request.body?.trigger ?? "MANUAL").toUpperCase();
      if (trigger !== "MANUAL" && trigger !== "SCHEDULED") {
        return {
          code: "LINT_TRIGGER_RESERVED",
          allowed: ["MANUAL", "SCHEDULED"],
        };
      }
      const results = [];
      const spaceIds = unrestrictedSpaceIdsForPermission(actor, "eval:run");
      if (!spaceIds.length) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const authorizedVaultIds = await governanceAuthorizedVaultIds(
        db,
        actor,
        spaceIds,
        "eval:run",
        true,
      );
      if (!authorizedVaultIds.length) {
        return reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      }
      const vaults = await listEnabledVaultsForLint(db, {
        spaceIds,
        vaultIds: authorizedVaultIds,
      });
      for (const vault of vaults) {
        results.push(
          await runKnowledgeLint(
            db,
            vault.space_id,
            vault.id,
            trigger as "MANUAL" | "SCHEDULED",
          ),
        );
      }
      for (const [index, vault] of vaults.entries()) {
        await audit(
          db,
          request,
          "knowledge.lint",
          "knowledge_lint_run",
          String(results[index]?.id ?? ""),
          { vaultId: vault.id, trigger },
          vault.space_id,
        );
      }
      return { status: "COMPLETED", results };
    },
  );

  app.get(
    "/v1/error-book",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const actor = actorOf(request);
      const spaceIds = unrestrictedSpaceIdsForPermission(
        actor,
        "knowledge:read",
      );
      if (!spaceIds.length) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      const authorizedVaultIds = await governanceAuthorizedVaultIds(
        db,
        actor,
        spaceIds,
        "knowledge:read",
        true,
      );
      if (!authorizedVaultIds.length) return { errors: [] };
      const errors = await listErrorBookEntries(db, {
        spaceIds,
        vaultIds: authorizedVaultIds,
      });
      return {
        errors: errors.map((row) => ({
          ...row,
          metadata: sanitizeOperationalMetadata(row.metadata),
        })),
      };
    },
  );

  app.get(
    "/v1/indexes",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const actor = actorOf(request);
      const spaceIds = unrestrictedSpaceIdsForPermission(
        actor,
        "knowledge:read",
      );
      if (!spaceIds.length) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      const authorizedVaultIds = await governanceAuthorizedVaultIds(
        db,
        actor,
        spaceIds,
        "knowledge:read",
        true,
      );
      if (!authorizedVaultIds.length) return { indexes: [] };
      const indexes = await listVaultIndexRevisions(db, {
        spaceIds,
        vaultIds: authorizedVaultIds,
      });
      return { indexes };
    },
  );

  app.post<{
    Body: {
      spaceId?: string;
      vaultId?: string;
      confirm?: string;
      reimportVault?: boolean;
    };
  }>(
    "/v1/reindex",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const actor = actorOf(request);
      const spaceId = request.body?.spaceId;
      if (!spaceId) {
        return reply.code(400).send({ code: "REINDEX_SPACE_REQUIRED" });
      }
      const vaultId = request.body?.vaultId;
      if (!vaultId) {
        return reply.code(400).send({ code: "REINDEX_VAULT_REQUIRED" });
      }
      if (!hasUnrestrictedPathAccess(actor, spaceId, "admin")) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      try {
        const scope = await resolveAuthorizedVaultScope(db, {
          userId: actor.id,
          spaceId,
          permission: "admin",
          vaultId,
          vaultIds: [vaultId],
          federated: false,
        });
        if (scope.accessByVault[vaultId]?.pathPrefix !== null) {
          return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
        }
      } catch (error) {
        return reply.code(403).send({
          code: error instanceof Error ? error.message : "VAULT_ACCESS_DENIED",
        });
      }
      const requiredConfirmation = request.body?.reimportVault
        ? "REIMPORT_AND_REBUILD"
        : "REBUILD_DERIVED_PROJECTIONS";
      if (request.body?.confirm !== requiredConfirmation) {
        return reply.code(409).send({
          code: "REINDEX_CONFIRMATION_REQUIRED",
          confirmation: requiredConfirmation,
        });
      }
      const imports: unknown[] = [];
      if (request.body.reimportVault) {
        const canonical = await readVaultImportRegistration(db, {
          vaultId,
          spaceId,
        });
        if (!canonical) {
          return reply.code(404).send({ code: "VAULT_NOT_FOUND" });
        }
        // A base created in AKP has no folder of its own to read again.
        if (canonical.canonical_path.startsWith("managed:"))
          return reply.code(409).send({ code: "VAULT_HAS_NO_SOURCE_FOLDER" });
        const imported = await importVaultReadOnly(
          db,
          canonical.canonical_path,
          {
            spaceId,
            // The registry identity is stable and opaque to the importer. Do
            // not substitute the UUID here: doing so creates a second logical
            // registration or rebinds the import to a different vault key.
            vaultKey: canonical.vault_key,
            ...(canonical.schema_profile?.importProfile &&
            typeof canonical.schema_profile.importProfile === "object" &&
            !Array.isArray(canonical.schema_profile.importProfile)
              ? {
                  profile: canonical.schema_profile
                    .importProfile as VaultImportProfile,
                }
              : {}),
          },
        );
        imports.push(imported);
      }
      // Not the present one of Git, which may have publications that the
      // worker has not reached: see projectedManagedRevision.
      const managedRevision = await projectedManagedRevision(db, {
        spaceId,
        vaultId,
      });
      let turn;
      try {
        turn = await withVaultIndexTurn(db, vaultId, async () => ({
          relationCount: await rebuildManagedRelations(db, spaceId, vaultId),
          projection: await rebuildSpaceProjections(
            db,
            spaceId,
            vaultId,
            managedRevision,
            // Whoever asked does not wait for a large base: the worker goes on.
            10_000,
          ),
        }));
      } catch (error) {
        // Nothing was ever published in it: there is nothing to rebuild.
        if ((error as Error).message === "VAULT_SCOPE_NOT_FOUND")
          return reply.code(409).send({ code: "BASE_WITHOUT_PUBLICATIONS" });
        throw error;
      }
      if (!turn) return reply.code(409).send({ code: "REINDEX_IN_PROGRESS" });
      const { relationCount, projection } = turn.done;
      const lint = await runKnowledgeLint(
        db,
        spaceId,
        vaultId,
        "INDEX_REBUILD",
      );
      await audit(
        db,
        request,
        "index.rebuild",
        "index_revision",
        spaceId,
        {
          vaultId,
          relationCount,
          reimportVault: Boolean(request.body.reimportVault),
          projection,
        },
        spaceId,
      );
      return {
        status: "REBUILT_FROM_CURRENT_CANONICAL_REVISION",
        imports,
        relationCount,
        projection,
        lint,
      };
    },
  );
}
