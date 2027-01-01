import { canTranscribe } from "../extractor-capabilities.js";
import { wantedVault } from "../wanted-vault.js";
import { documentBodyAt, documentFileAt } from "@akp/retrieval-engine";
import { knowledgeStoreOf } from "../managed-repository.js";
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { boundedUnitLexicalRecallQuery } from "@akp/retrieval";
import { SourcePassageSearchRequest } from "@akp/contracts";
import {
  sourceStructuredIdentityValid,
  sourceMarkdownIntegrityValid,
} from "../source-artifact-integrity.js";
import {
  runAuthorizedSourceDiscovery,
  sourceReadVaultsForRetrieval,
  sourcePassageQueryTerms,
  sourceAnchorLexicalQuery,
} from "../source-passage-candidates.js";
import { hasSpaceAccess } from "../auth.js";
import {
  DOCUMENT_WINDOW_DEFAULT,
  DOCUMENT_WINDOW_MAX,
  DOCUMENT_WINDOW_MIN,
  documentUnitWindow,
  lineAt,
  lineSpan,
  withoutLocatorComments,
} from "../document-window.js";
import path from "node:path";
import {
  DocumentArtifact,
  SOURCE_MARKDOWN_RENDERER_VERSION,
  VaultRegistration,
  canonicalSourceArtifactJson,
  renderSourceArtifactMarkdown,
} from "@akp/contracts";
import {
  countMatchingSourceProjectionUnits,
  countSourceProjectionUnits,
  findContextPackDocuments,
  findEvidenceDocuments,
  findImpactSeedDocuments,
  findKnowledgeDocuments,
  intersectVaultPathPrefixes,
  listRecentSources,
  listVaultDocuments,
  listVaultsWithLatestImport,
  pathMatchesVaultPrefix,
  readDocumentEvidenceLocators,
  readDocumentEvidenceRelations,
  readDocumentRelations,
  readDocumentUnitWindowRows,
  readDownstreamImpact,
  readGraphSummary,
  readKnowledgeStatusCounts,
  readLatestSourceDocumentArtifact,
  readScopedSource,
  readSourceArtifacts,
  readSourceEvidence,
  readSourceProjectionUnits,
  readSourceUnitArtifact,
  documentScreenings,
  registerVault,
  resolveAuthorizedVaultScope,
  type Postgres,
} from "@akp/postgres";
import {
  agentContentFloor,
  meetsTrustFloor,
  withinAgentFloor,
} from "../agent-content-policy.js";
import {
  actorOf,
  audit,
  hasPathAccess,
  pathPrefixesForPermission,
  hasUnrestrictedPathAccess,
  requirePermission,
  requirePrincipalAction,
  spaceIdsForPermission,
  unrestrictedSpaceIdsForPermission,
} from "../auth.js";

/** Keep raw source routing details out of ordinary source projections. */
const RAW_SOURCE_KEY =
  /^(?:source(?:uri|_uri|path|_path)|local(?:path|_path)|absolute(?:path|_path)|repository(?:path|_path)|canonical(?:path|_path)|content(?:roots|_roots)|source(?:roots|_roots)|git(?:repository|_repository)|object(?:key|_key)|key)$/i;
const ABSOLUTE_SOURCE_PATH =
  /(?:[A-Za-z]:[\\/]|\\\\|file:\/\/|\/(?:Users|home|tmp|var)\/)[^\s"']+/g;

function sanitizeRawSourceFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeRawSourceFields);
  if (typeof value === "string") {
    return value.replaceAll(ABSOLUTE_SOURCE_PATH, "[REDACTED_PATH]");
  }
  // A Date has no own entries: rebuilding it would send an empty object.
  if (!value || typeof value !== "object" || value instanceof Date)
    return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !RAW_SOURCE_KEY.test(key))
      .map(([key, entry]) => [key, sanitizeRawSourceFields(entry)]),
  );
}

function sanitizeSourceRows(
  rows: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  return sanitizeRawSourceFields(rows) as Array<Record<string, unknown>>;
}

const SOURCE_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SOURCE_LOCATOR_ID =
  /^source:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function readableLocator(
  locator: unknown,
  actor: ReturnType<typeof actorOf>,
  spaceId: string,
  permission: "knowledge:read" | "source:read" | "knowledge:propose",
  pathPrefix: string | null | undefined,
): boolean {
  if (!locator || typeof locator !== "object" || Array.isArray(locator)) {
    return false;
  }
  for (const key of ["path", "source_path", "document_path"]) {
    const value = (locator as Record<string, unknown>)[key];
    if (typeof value !== "string") continue;
    if (value.startsWith("source:")) {
      if (!SOURCE_LOCATOR_ID.test(value)) return false;
      continue;
    }
    if (
      !hasPathAccess(actor, spaceId, permission, value) ||
      !pathMatchesVaultPrefix(value, pathPrefix)
    ) {
      return false;
    }
  }
  return true;
}

/** Preserve structural locator fields without exposing host-specific paths. */
function sanitizeLocatorForResponse(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeLocatorForResponse);
  if (typeof value === "string") {
    return value.replace(
      /(?:[A-Za-z]:[\\/]|\\\\|file:\/\/|\/(?:Users|home|tmp|var)\/)[^\s"']+/g,
      "[REDACTED_PATH]",
    );
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(
        ([key]) =>
          !/^(?:source(?:uri|_uri|path|_path)|local(?:path|_path)|absolute(?:path|_path)|repository(?:path|_path)|canonical(?:path|_path)|object(?:key|_key)|key)$/i.test(
            key,
          ),
      )
      .map(([key, entry]) => [key, sanitizeLocatorForResponse(entry)]),
  );
}

function readableDocument(
  actor: ReturnType<typeof actorOf>,
  row: Record<string, unknown>,
  permission: "knowledge:read" | "source:read" | "knowledge:propose",
  accessByVault: Record<
    string,
    { pathPrefix: string | null; permissions: string[] }
  >,
): boolean {
  const vaultId = String(row.vault_id ?? row.vaultId ?? "");
  const access = accessByVault[vaultId];
  if (!access) return false;
  const documentPath = String(row.path ?? "");
  return (
    hasPathAccess(
      actor,
      String(row.space_id ?? row.spaceId ?? ""),
      permission,
      documentPath,
    ) && pathMatchesVaultPrefix(documentPath, access.pathPrefix)
  );
}

export async function authorizedVaultIds(
  db: Postgres,
  actor: ReturnType<typeof actorOf>,
  permission:
    | "knowledge:read"
    | "source:read"
    | "knowledge:curate"
    | "knowledge:propose"
    | "admin",
  unrestricted: boolean,
): Promise<{
  spaces: string[];
  vaultIds: string[];
  accessByVault: Record<
    string,
    { pathPrefix: string | null; permissions: string[] }
  >;
}> {
  if (!actor) return { spaces: [], vaultIds: [], accessByVault: {} };
  const spaces = unrestricted
    ? unrestrictedSpaceIdsForPermission(actor, permission)
    : spaceIdsForPermission(actor, permission);
  const vaultIds: string[] = [];
  const accessByVault: Record<
    string,
    { pathPrefix: string | null; permissions: string[] }
  > = {};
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
        if (!access) return;
        // Pathless projections (status, vault and source listings) must not
        // expose a prefix-scoped vault. Callers that carry a document path
        // use unrestricted=false and retain those entries.
        if (unrestricted && access.pathPrefix !== null) return;
        // An agent principal is bound to one vault, whatever its person can
        // read elsewhere.
        if (
          actor.principalKind === "AGENT_PROCESS" &&
          vaultId !== actor.principalVaultId
        )
          return;
        vaultIds.push(vaultId);
        accessByVault[vaultId] = access;
      });
    } catch {
      // A private vault remains invisible without an explicit membership.
    }
  }
  return {
    spaces,
    vaultIds: [...new Set(vaultIds)],
    accessByVault,
  };
}

export function registerKnowledgeRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  app.get(
    "/v1/status",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const scope = await authorizedVaultIds(
        db,
        actorOf(request),
        "knowledge:read",
        true,
      );
      if (!scope.spaces.length) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      if (!scope.vaultIds.length)
        return reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      const counts = await readKnowledgeStatusCounts(db, scope);
      return {
        status: "UP",
        capabilities: {
          lexicalSearch: true,
          graphSearch: true,
          vectorSearch: process.env.AKP_VECTOR_ENABLED === "true",
          readOnlyVaultImport: true,
          immutableObjectStore: true,
          reviewWorkflow: true,
          hierarchicalUnits: true,
          freshnessInvalidation: true,
          contradictionClusters: true,
          contextPackets: true,
          webSessions: true,
          schemaDryRun: true,
          scheduledLint: true,
          errorBookRegressions: true,
          docxPptxExtraction: true,
          audioVideoCapabilityDetection: true,
          audioTranscription: await canTranscribe(),
        },
        corpus: {
          documents: counts.documents,
          units: counts.units,
          relations: counts.relations,
          sources: counts.sources,
          vaults: sanitizeSourceRows(counts.vaults),
        },
        jobs: counts.jobs,
        reviews: counts.reviews,
        indexes: counts.indexes,
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/v1/context-packs/:id",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const actor = actorOf(request);
      const scope = await authorizedVaultIds(
        db,
        actor,
        "knowledge:read",
        false,
      );
      if (!scope.vaultIds.length) {
        return reply.code(404).send({ code: "CONTEXT_PACK_NOT_FOUND" });
      }
      const packs = await findContextPackDocuments(db, {
        id: request.params.id,
        spaces: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      const accessible = packs.filter((row) =>
        readableDocument(actor, row, "knowledge:read", scope.accessByVault),
      );
      if (!accessible.length)
        return reply.code(404).send({ code: "CONTEXT_PACK_NOT_FOUND" });
      const id = String(accessible[0]!.id);
      if (!(await withinAgentFloor(db, actor!, [id])).has(id))
        return reply.code(403).send({ code: "AGENT_TRUST_FLOOR_DENIED" });
      return accessible[0];
    },
  );

  // The file as it is kept, to write it again: its frontmatter is not text to
  // read, and a correction that loses it is another document.
  app.get<{ Params: { id: string } }>(
    "/v1/documents/:id/file",
    { preHandler: requirePermission("knowledge:propose") },
    async (request, reply) => {
      const actor = actorOf(request);
      const scope = await authorizedVaultIds(
        db,
        actor,
        "knowledge:propose",
        false,
      );
      const documents = (
        await findKnowledgeDocuments(db, {
          id: request.params.id,
          spaces: scope.spaces,
          vaultIds: scope.vaultIds,
        })
      ).filter((row) =>
        readableDocument(actor, row, "knowledge:propose", scope.accessByVault),
      );
      const document = documents[0];
      if (!document || documents.length > 1)
        return reply.code(404).send({ code: "DOCUMENT_NOT_FOUND" });
      if (
        !(await withinAgentFloor(db, actor!, [String(document.id)])).has(
          String(document.id),
        )
      )
        return reply.code(403).send({ code: "AGENT_TRUST_FLOOR_DENIED" });
      const path = String(document.path);
      const store = path.startsWith("managed/")
        ? await knowledgeStoreOf(db, String(document.vault_id))
        : null;
      const content = store
        ? await documentFileAt(store, await store.revision(), path)
        : null;
      // What was brought from a folder is corrected where it is written.
      if (content === null)
        return reply.code(409).send({ code: "DOCUMENT_NOT_WRITTEN_HERE" });
      return {
        path: path.replace(/^managed\//u, ""),
        content,
        spaceId: document.space_id,
        vaultId: document.vault_id,
      };
    },
  );

  app.get<{ Params: { id: string }; Querystring: { revision?: string } }>(
    "/v1/documents/:id",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const actor = actorOf(request);
      const requestedRevision = request.query.revision;
      if (
        requestedRevision !== undefined &&
        !/^[0-9a-f]{40}$/u.test(requestedRevision)
      )
        return reply.code(400).send({ code: "INVALID_DOCUMENT_REVISION" });
      const scope = await authorizedVaultIds(
        db,
        actor,
        "knowledge:read",
        false,
      );
      const candidates = await findKnowledgeDocuments(db, {
        id: request.params.id,
        spaces: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      const accessible = candidates.filter((row) =>
        readableDocument(actor, row, "knowledge:read", scope.accessByVault),
      );
      if (!accessible.length)
        return reply.code(404).send({ code: "DOCUMENT_NOT_FOUND" });
      if (accessible.length > 1) {
        return reply.code(409).send({
          code: "AMBIGUOUS_EXTERNAL_ID",
          candidates: accessible.map((row) => ({
            id: row.id,
            path: row.path,
          })),
        });
      }
      const document = accessible[0]!;
      // The agent floor that bounds Search, Context and Answer bounds a read
      // by id too, so an agent cannot fetch a document it would never be
      // given by retrieval.
      const floor = await agentContentFloor(db, actor!);
      if (floor) {
        if (!meetsTrustFloor(String(document.trust_tier), floor.minimumTrust))
          return reply.code(403).send({ code: "AGENT_TRUST_FLOOR_DENIED" });
        if (
          floor.flaggedSources === "EXCLUDE" &&
          (await documentScreenings(db, [String(document.id)])).get(
            String(document.id),
          )?.outcome === "FLAGGED"
        )
          return reply.code(403).send({ code: "FLAGGED_SOURCE_EXCLUDED" });
      }
      // A managed document as it stood at an earlier revision (ADR 0007):
      // its text from Git, under today's access check. Relations are current.
      if (
        requestedRevision !== undefined &&
        requestedRevision !== document.current_revision
      ) {
        const body = String(document.path).startsWith("managed/")
          ? await documentBodyAt(
              await knowledgeStoreOf(db, String(document.vault_id)),
              requestedRevision,
              String(document.path),
            ).catch(() => null)
          : null;
        if (body === null)
          return reply.code(404).send({ code: "DOCUMENT_REVISION_NOT_FOUND" });
        return {
          ...document,
          body,
          revision: requestedRevision,
          relations: [],
        };
      }
      const relations = await readDocumentRelations(db, {
        documentId: document.id,
        spaceId: document.space_id,
        vaultId: document.vault_id,
      });
      return {
        ...document,
        relations: relations.filter(
          (row) =>
            meetsTrustFloor(String(row.trust_tier), floor?.minimumTrust) &&
            hasPathAccess(
              actor,
              String(document.space_id),
              "knowledge:read",
              String(row.path),
            ) &&
            pathMatchesVaultPrefix(
              String(row.path),
              scope.accessByVault[String(document.vault_id)]?.pathPrefix,
            ),
        ),
      };
    },
  );

  app.get<{
    Params: { id: string; unitId: string };
    Querystring: { chars?: string };
  }>(
    "/v1/documents/:id/units/:unitId/window",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const actor = actorOf(request);
      const chars =
        request.query.chars === undefined
          ? DOCUMENT_WINDOW_DEFAULT
          : Number(request.query.chars);
      if (
        !Number.isInteger(chars) ||
        chars < DOCUMENT_WINDOW_MIN ||
        chars > DOCUMENT_WINDOW_MAX
      )
        return reply.code(400).send({ code: "WINDOW_CHARS_INVALID" });
      const scope = await authorizedVaultIds(
        db,
        actor,
        "knowledge:read",
        false,
      );
      const windowRows = await readDocumentUnitWindowRows(db, {
        documentId: request.params.id,
        unitId: request.params.unitId,
        spaces: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      const row = windowRows.find((candidate) =>
        readableDocument(
          actor,
          candidate,
          "knowledge:read",
          scope.accessByVault,
        ),
      );
      if (!row)
        return reply.code(404).send({ code: "DOCUMENT_UNIT_NOT_FOUND" });
      const id = String(row.id);
      if (!(await withinAgentFloor(db, actor!, [id])).has(id))
        return reply.code(403).send({ code: "AGENT_TRUST_FLOOR_DENIED" });
      const body = String(row.body ?? "");
      const locator = (row.locator ?? {}) as Record<string, unknown>;
      const span = lineSpan(
        body,
        Number(locator.sourceStartLine),
        Number(locator.sourceEndLine),
      );
      if (!span)
        return reply.code(409).send({ code: "DOCUMENT_UNIT_NOT_LOCATED" });
      const window = documentUnitWindow(body, span.start, span.end, chars);
      return {
        documentId: String(row.id),
        unitId: String(row.unit_id),
        title: String(row.title),
        path: String(row.path),
        trust: row.trust_tier,
        lifecycle: row.lifecycle,
        headingPath: Array.isArray(row.heading_path)
          ? row.heading_path.map(String)
          : [],
        startLine: lineAt(body, window.startUtf16),
        endLine: lineAt(body, Math.max(window.startUtf16, window.endUtf16 - 1)),
        documentLength: window.documentLength,
        truncatedBefore: window.truncatedBefore,
        truncatedAfter: window.truncatedAfter,
        text: withoutLocatorComments(window.text),
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/v1/documents/:id/evidence",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const actor = actorOf(request);
      const scope = await authorizedVaultIds(db, actor, "source:read", true);
      const document = await findEvidenceDocuments(db, {
        id: request.params.id,
        spaces: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      const accessible = document.filter((row) =>
        readableDocument(actor, row, "source:read", scope.accessByVault),
      );
      if (!accessible.length)
        return reply.code(404).send({ code: "DOCUMENT_NOT_FOUND" });
      if (
        !hasUnrestrictedPathAccess(
          actor,
          String(accessible[0]!.space_id),
          "source:read",
        )
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const evidenceRelations = await readDocumentEvidenceRelations(db, {
        documentId: accessible[0]!.id,
        spaceId: accessible[0]!.space_id,
        vaultId: accessible[0]!.vault_id,
      });
      const locators = await readDocumentEvidenceLocators(db, {
        documentId: accessible[0]!.id,
        vaultId: accessible[0]!.vault_id,
        spaceId: accessible[0]!.space_id,
      });
      const documentId = String(accessible[0]!.id);
      const allowed = await withinAgentFloor(db, actor!, [
        documentId,
        ...evidenceRelations.map((row) => String(row.id)),
      ]);
      if (!allowed.has(documentId))
        return reply.code(403).send({ code: "AGENT_TRUST_FLOOR_DENIED" });
      return {
        document: accessible[0],
        evidence: evidenceRelations.filter(
          (row) =>
            allowed.has(String(row.id)) &&
            hasPathAccess(
              actor,
              String(accessible[0]!.space_id),
              "source:read",
              String(row.path),
            ) &&
            pathMatchesVaultPrefix(
              String(row.path),
              scope.accessByVault[String(accessible[0]!.vault_id)]?.pathPrefix,
            ),
        ),
        locators: locators
          .filter((locator) =>
            readableLocator(
              locator.locator,
              actor,
              String(accessible[0]!.space_id),
              "source:read",
              scope.accessByVault[String(accessible[0]!.vault_id)]?.pathPrefix,
            ),
          )
          .map((locator) => ({
            ...locator,
            locator: sanitizeLocatorForResponse(locator.locator),
          })),
        gaps:
          evidenceRelations.length === 0 && locators.length === 0
            ? [
                "No explicit source/evidence relation is indexed for this document.",
              ]
            : [],
      };
    },
  );

  app.get<{ Params: { id: string }; Querystring: { depth?: string } }>(
    "/v1/impact/:id",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const actor = actorOf(request);
      const scope = await authorizedVaultIds(
        db,
        actor,
        "knowledge:read",
        false,
      );
      const depth = Math.max(1, Math.min(Number(request.query.depth ?? 2), 5));
      const seed = await findImpactSeedDocuments(db, {
        id: request.params.id,
        spaces: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      const accessibleSeeds = seed.filter((row) =>
        readableDocument(actor, row, "knowledge:read", scope.accessByVault),
      );
      if (!accessibleSeeds.length)
        return reply.code(404).send({ code: "DOCUMENT_NOT_FOUND" });
      const vaultPathPrefix =
        scope.accessByVault[String(accessibleSeeds[0]!.vault_id)]?.pathPrefix ??
        null;
      const effectivePathPrefixes = pathPrefixesForPermission(
        actor,
        String(accessibleSeeds[0]!.space_id),
        "knowledge:read",
      ).flatMap((actorPathPrefix) => {
        const intersection = intersectVaultPathPrefixes(
          actorPathPrefix,
          vaultPathPrefix,
        );
        return intersection === undefined ? [] : [intersection ?? ""];
      });
      if (effectivePathPrefixes.length === 0) {
        return reply.code(404).send({ code: "DOCUMENT_NOT_FOUND" });
      }
      const impacted = await readDownstreamImpact(db, {
        seedDocumentId: accessibleSeeds[0]!.id,
        depth,
        spaceId: accessibleSeeds[0]!.space_id,
        vaultId: accessibleSeeds[0]!.vault_id,
        pathPrefixes: effectivePathPrefixes,
      });
      const seedId = String(accessibleSeeds[0]!.id);
      const allowed = await withinAgentFloor(db, actor!, [
        seedId,
        ...impacted.map((row) => String(row.id)),
      ]);
      if (!allowed.has(seedId))
        return reply.code(403).send({ code: "AGENT_TRUST_FLOOR_DENIED" });
      return {
        seed: accessibleSeeds[0],
        depth,
        impacted: impacted.filter(
          (row) =>
            allowed.has(String(row.id)) &&
            hasPathAccess(
              actor,
              String(accessibleSeeds[0]!.space_id),
              "knowledge:read",
              String(row.path),
            ) &&
            pathMatchesVaultPrefix(
              String(row.path),
              scope.accessByVault[String(accessibleSeeds[0]!.vault_id)]
                ?.pathPrefix,
            ),
        ),
      };
    },
  );

  app.get(
    "/v1/vaults",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const scope = await authorizedVaultIds(
        db,
        actorOf(request),
        "knowledge:read",
        true,
      );
      if (!scope.vaultIds.length)
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      const vaults = await listVaultsWithLatestImport(db, scope);
      return { vaults: sanitizeSourceRows(vaults) };
    },
  );

  app.post(
    "/v1/vaults",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const parsed = VaultRegistration.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_VAULT_REGISTRATION",
          issues: parsed.error.issues,
        });
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      if (!hasUnrestrictedPathAccess(actor, parsed.data.spaceId, "admin")) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const registration = {
        ...parsed.data,
        localPath: path.resolve(parsed.data.localPath),
      };
      try {
        const vault = await registerVault(db, registration, {
          ownerUserId: actor.id,
        });
        await audit(
          db,
          request,
          "vault.register",
          "vault",
          vault.id,
          { vaultId: vault.id, vaultKey: vault.vault_key },
          vault.space_id,
        );
        return reply.code(201).send({ vault: sanitizeRawSourceFields(vault) });
      } catch (error) {
        if ((error as Error).message === "VAULT_KEY_OWNED_BY_DIFFERENT_SPACE") {
          return reply.code(409).send({ code: "VAULT_KEY_CONFLICT" });
        }
        throw error;
      }
    },
  );

  /**
   * Lists the documents of one vault that the caller may read, for knowledge
   * base browsing. Path-prefix grants are applied per document, exactly as
   * for a single document read; an unreadable vault is indistinguishable from
   * a missing one.
   */
  app.get<{
    Params: { vaultId: string };
    Querystring: { q?: string; limit?: string; offset?: string };
  }>(
    "/v1/vaults/:vaultId/documents",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const actor = actorOf(request);
      const scope = await authorizedVaultIds(
        db,
        actor,
        "knowledge:read",
        false,
      );
      const vaultId = request.params.vaultId;
      if (!scope.vaultIds.includes(vaultId))
        return reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      const limit = Math.min(
        Math.max(Number.parseInt(request.query.limit ?? "50", 10) || 50, 1),
        200,
      );
      const offset = Math.max(
        Number.parseInt(request.query.offset ?? "0", 10) || 0,
        0,
      );
      const filter = (request.query.q ?? "").trim().slice(0, 200);
      const documents = await listVaultDocuments(db, {
        spaces: scope.spaces,
        vaultId,
        filter,
      });
      let readable = documents.filter((row) =>
        readableDocument(actor, row, "knowledge:read", scope.accessByVault),
      );
      // An agent is not told of a document it could not read by its id.
      const floor = await agentContentFloor(db, actor!);
      if (floor) {
        readable = readable.filter((row) =>
          meetsTrustFloor(String(row.trust_tier), floor.minimumTrust),
        );
        if (floor.flaggedSources === "EXCLUDE") {
          const screenings = await documentScreenings(
            db,
            readable.map((row) => String(row.id)),
          );
          readable = readable.filter(
            (row) => screenings.get(String(row.id))?.outcome !== "FLAGGED",
          );
        }
      }
      return {
        documents: readable.slice(offset, offset + limit),
        total: readable.length,
        limit,
        offset,
      };
    },
  );

  app.get(
    "/v1/graph/summary",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const scope = await authorizedVaultIds(
        db,
        actorOf(request),
        "knowledge:read",
        true,
      );
      if (!scope.vaultIds.length) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      return readGraphSummary(db, scope);
    },
  );

  /**
   * Global noncanonical SOURCE passage candidates. This route does not
   * create SearchHit documents or grant evidence support.
   */
  app.post(
    "/v1/source-passages/search",
    {
      preHandler: [
        requirePermission("source:read"),
        requirePrincipalAction("source:read"),
      ],
    },
    async (request, reply) => {
      const parsed = SourcePassageSearchRequest.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ code: "INVALID_SOURCE_PASSAGE_SEARCH" });
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      if (!hasSpaceAccess(actor, parsed.data.spaceId, "source:read")) {
        return reply.code(403).send({ code: "SPACE_ACCESS_DENIED" });
      }
      const requestedVaultIds = [
        ...new Set([
          ...(parsed.data.vaultId ? [parsed.data.vaultId] : []),
          ...parsed.data.vaultIds,
        ]),
      ];
      if (
        actor.principalKind === "AGENT_PROCESS" &&
        (!actor.principalVaultId ||
          parsed.data.federated ||
          requestedVaultIds.some(
            (vaultId) => vaultId !== actor.principalVaultId,
          ))
      ) {
        return reply.code(403).send({ code: "PRINCIPAL_VAULT_SCOPE_DENIED" });
      }
      if (
        !requestedVaultIds.length ||
        (requestedVaultIds.length > 1 && !parsed.data.federated) ||
        (!sourcePassageQueryTerms(parsed.data.query) &&
          !sourceAnchorLexicalQuery(parsed.data.query))
      ) {
        return reply
          .code(400)
          .send({ code: "SOURCE_PASSAGE_SCOPE_OR_QUERY_INVALID" });
      }
      const authorizedVaultIds = await sourceReadVaultsForRetrieval(
        db,
        actor,
        parsed.data.spaceId,
        requestedVaultIds,
      );
      if (authorizedVaultIds.length !== requestedVaultIds.length) {
        return reply.code(403).send({ code: "SOURCE_VAULT_ACCESS_DENIED" });
      }
      try {
        // One shared SOURCE retrieval owner for standalone and integrated
        // Search/Context calls. Independent preflight above still denies an
        // explicit request containing even one unauthorized vault.
        const discovery = await runAuthorizedSourceDiscovery(db, actor, {
          spaceId: parsed.data.spaceId,
          vaultIds: requestedVaultIds,
          query: parsed.data.query,
          limit: parsed.data.limit,
        });
        if (discovery.status === "NO_SOURCE_READ_SCOPE") {
          return reply.code(403).send({ code: "SOURCE_VAULT_ACCESS_DENIED" });
        }
        if (discovery.status === "QUERY_UNSUPPORTED") {
          return reply.code(400).send({ code: "SOURCE_UNIT_QUERY_INVALID" });
        }
        if (discovery.status === "UNAVAILABLE") {
          return reply.code(503).send({ code: "SOURCE_DISCOVERY_UNAVAILABLE" });
        }
        reply.header("Cache-Control", "no-store");
        return {
          status: "CANDIDATES_ONLY" as const,
          canonicalKnowledge: false,
          sourceCandidates: discovery.candidates,
        };
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === "SOURCE_PASSAGE_INTEGRITY_FAILED"
        ) {
          return reply.code(409).send({ code: error.message });
        }
        throw error;
      }
    },
  );

  app.get(
    "/v1/sources",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const scope = await authorizedVaultIds(
        db,
        actorOf(request),
        "source:read",
        true,
      );
      if (!scope.vaultIds.length) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const vaultId = wantedVault(request.query);
      if (vaultId === undefined)
        return reply.code(400).send({ code: "INVALID_REQUEST" });
      const sources = await listRecentSources(db, {
        ...scope,
        vaultIds: scope.vaultIds.filter((id) => !vaultId || id === vaultId),
      });
      return { sources: sanitizeSourceRows(sources) };
    },
  );

  /**
   * Return immutable machine-extracted Markdown bytes, not an approved rule.
   * Unlike operational previews this authorized read must not alter the body:
   * clients can verify its SHA and structural source identity independently.
   */
  app.get<{ Params: { id: string; artifactId: string } }>(
    "/v1/sources/:id/artifacts/:artifactId/markdown",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const { id, artifactId } = request.params;
      if (!SOURCE_UUID.test(id) || !SOURCE_UUID.test(artifactId)) {
        return reply.code(400).send({ code: "SOURCE_ARTIFACT_ID_INVALID" });
      }
      const scope = await authorizedVaultIds(
        db,
        actorOf(request),
        "source:read",
        true,
      );
      if (!scope.vaultIds.length) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const row = await readLatestSourceDocumentArtifact(db, {
        sourceId: id,
        artifactId,
        spaces: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      if (!row) return reply.code(404).send({ code: "SOURCE_NOT_FOUND" });
      if (!sourceStructuredIdentityValid(row)) {
        return reply
          .code(409)
          .send({ code: "SOURCE_ARTIFACT_IDENTITY_MISMATCH" });
      }
      if (
        row.source_markdown === null ||
        row.source_markdown_hash === null ||
        row.source_markdown_renderer_version === null
      ) {
        return reply
          .code(409)
          .send({ code: "SOURCE_MARKDOWN_NOT_MATERIALIZED" });
      }
      const actualHash = createHash("sha256")
        .update(row.source_markdown, "utf8")
        .digest("hex");
      if (actualHash !== row.source_markdown_hash) {
        return reply
          .code(409)
          .send({ code: "SOURCE_MARKDOWN_INTEGRITY_FAILED" });
      }
      if (
        row.source_markdown_renderer_version !==
          SOURCE_MARKDOWN_RENDERER_VERSION ||
        row.source_markdown !==
          renderSourceArtifactMarkdown(
            DocumentArtifact.parse(row.document_artifact),
          )
      ) {
        return reply
          .code(409)
          .send({ code: "SOURCE_MARKDOWN_ARTIFACT_MISMATCH" });
      }
      reply.header("Cache-Control", "no-store");
      reply.header("X-Content-Type-Options", "nosniff");
      return {
        sourceId: row.source_id,
        sourceSha256: row.source_sha256,
        artifactId: row.artifact_id,
        structuredContentHash: row.structured_content_hash,
        content: row.source_markdown,
        sha256: row.source_markdown_hash,
        rendererVersion: row.source_markdown_renderer_version,
        trustTier: "MACHINE_EXTRACTED",
        canonicalKnowledge: false,
      };
    },
  );

  /**
   * Noncanonical passages, revision-pinned to both the raw source and
   * complete Markdown projection. Source permission is never inherited
   * from permission to read reviewed knowledge.
   */
  app.get<{
    Params: { id: string; artifactId: string };
    Querystring: {
      sourceSha256?: string;
      markdownSha256?: string;
      query?: string;
      offset?: string;
      limit?: string;
    };
  }>(
    "/v1/sources/:id/artifacts/:artifactId/units",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const { id, artifactId } = request.params;
      const { sourceSha256, markdownSha256 } = request.query;
      const SHA256 = /^[a-f0-9]{64}$/;
      if (!SOURCE_UUID.test(id) || !SOURCE_UUID.test(artifactId)) {
        return reply.code(400).send({ code: "SOURCE_ARTIFACT_ID_INVALID" });
      }
      if (
        !sourceSha256 ||
        !markdownSha256 ||
        !SHA256.test(sourceSha256) ||
        !SHA256.test(markdownSha256)
      ) {
        return reply.code(400).send({ code: "SOURCE_UNIT_REVISION_REQUIRED" });
      }
      // Candidate discovery is not evidence admission. Keep the user question
      // unmodified for later Reader/Writer verification, but bound the
      // lexical candidate query to the existing safe, 2-of-N source-unit
      // matcher. The same explicit source/revision/ACL pins still apply.
      const sourceQuery = request.query.query;
      const sourceQueryTerms =
        sourceQuery === undefined
          ? null
          : typeof sourceQuery === "string" && sourceQuery.length <= 256
            ? boundedUnitLexicalRecallQuery(sourceQuery)
            : null;
      if (sourceQuery !== undefined && !sourceQueryTerms) {
        return reply.code(400).send({ code: "SOURCE_UNIT_QUERY_INVALID" });
      }
      const offset = request.query.offset ?? "0";
      const limit = request.query.limit ?? "50";
      if (
        !/^(0|[1-9][0-9]*)$/.test(offset) ||
        !/^[1-9][0-9]*$/.test(limit) ||
        Number(offset) > 50000 ||
        Number(limit) > 100
      ) {
        return reply.code(400).send({ code: "SOURCE_UNIT_PAGE_INVALID" });
      }
      const scope = await authorizedVaultIds(
        db,
        actorOf(request),
        "source:read",
        true,
      );
      if (!scope.vaultIds.length) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const row = await readSourceUnitArtifact(db, {
        sourceId: id,
        artifactId,
        spaces: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      if (!row) return reply.code(404).send({ code: "SOURCE_NOT_FOUND" });
      if (!sourceMarkdownIntegrityValid(row)) {
        return reply.code(409).send({ code: "SOURCE_UNIT_PROJECTION_INVALID" });
      }
      if (
        row.source_sha256 !== sourceSha256 ||
        row.source_markdown_hash !== markdownSha256
      ) {
        return reply.code(409).send({ code: "SOURCE_UNIT_REVISION_CHANGED" });
      }
      const units = await readSourceProjectionUnits(db, {
        artifactId,
        sourceId: id,
        sourceSha256,
        markdownSha256,
        limit: Number(limit),
        offset: Number(offset),
        queryTerms: sourceQueryTerms,
      });
      for (const unit of units) {
        const start = unit.locator.startChar;
        const end = unit.locator.endChar;
        if (
          typeof start !== "number" ||
          typeof end !== "number" ||
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < 0 ||
          end <= start ||
          end > row.source_markdown.length ||
          createHash("sha256").update(unit.body, "utf8").digest("hex") !==
            unit.body_sha256 ||
          createHash("sha256")
            .update(row.source_markdown.slice(start, end), "utf8")
            .digest("hex") !== unit.source_span_sha256
        ) {
          return reply.code(409).send({ code: "SOURCE_UNIT_INTEGRITY_FAILED" });
        }
      }
      const total = await countSourceProjectionUnits(db, {
        artifactId,
        sourceId: id,
        sourceSha256,
        markdownSha256,
      });
      if (!total) {
        return reply.code(409).send({ code: "SOURCE_UNITS_NOT_INDEXED" });
      }
      const matchedTotal =
        sourceQueryTerms === null
          ? total
          : await countMatchingSourceProjectionUnits(db, {
              artifactId,
              sourceId: id,
              sourceSha256,
              markdownSha256,
              queryTerms: sourceQueryTerms,
            });
      reply.header("Cache-Control", "no-store");
      reply.header("X-Content-Type-Options", "nosniff");
      return {
        sourceId: id,
        artifactId,
        sourceSha256,
        markdownSha256,
        trustTier: "MACHINE_EXTRACTED",
        canonicalKnowledge: false,
        offset: Number(offset),
        limit: Number(limit),
        total: matchedTotal,
        ...(sourceQueryTerms !== null
          ? {
              indexedUnitsTotal: total,
              selectionMode: "SOURCE_UNIT_LEXICAL_CANDIDATES" as const,
              candidateOnly: true,
            }
          : {}),
        units: units.map((unit) => ({
          unitKey: unit.unit_key,
          parentUnitKey: unit.parent_unit_key,
          unitType: unit.unit_type,
          headingPath: unit.heading_path,
          body: unit.body,
          bodySha256: unit.body_sha256,
          sourceSpanSha256: unit.source_span_sha256,
          structuralOrder: unit.structural_order,
          locator: unit.locator,
        })),
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/v1/sources/:id",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const scope = await authorizedVaultIds(
        db,
        actorOf(request),
        "source:read",
        true,
      );
      if (!scope.vaultIds.length) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const source = await readScopedSource(db, {
        sourceId: request.params.id,
        spaces: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      if (!source) return reply.code(404).send({ code: "SOURCE_NOT_FOUND" });
      const artifacts = await readSourceArtifacts(db, {
        sourceId: request.params.id,
        spaceId: source.space_id,
        vaultId: source.vault_id,
      });
      const evidence = await readSourceEvidence(db, {
        sourceId: request.params.id,
        spaceId: source.space_id,
        vaultId: source.vault_id,
      });
      const sourceRow = sanitizeRawSourceFields(source) as Record<
        string,
        unknown
      >;
      return {
        ...sourceRow,
        artifacts: sanitizeSourceRows(artifacts),
        evidence: evidence.map((row) => ({
          ...(sanitizeRawSourceFields(row) as Record<string, unknown>),
          locator: sanitizeLocatorForResponse(row.locator),
        })),
      };
    },
  );
}
