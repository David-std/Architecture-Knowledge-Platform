import type { FastifyInstance } from "fastify";
import {
  createErrorBookEntry,
  readErrorBookEntry,
  resolveAuthorizedVaultScope,
  resolveErrorBookEntry,
  setErrorBookRegressionReference,
  upsertErrorBookRegressionCase,
  type Postgres,
} from "@akp/postgres";
import {
  actorOf,
  audit,
  hasUnrestrictedPathAccess,
  requirePermission,
  unrestrictedSpaceIdsForPermission,
} from "../auth.js";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SENSITIVE_METADATA_KEY =
  /^(?:source(?:uri|_uri|path|_path)|local(?:path|_path)|absolute(?:path|_path)|repository(?:path|_path)|root(?:path|_path)|canonical(?:path|_path)|object(?:key|_key)|endpoint|host|password|secret|token|credential|api[_-]?key|access[_-]?token|refresh[_-]?token)$/i;
const ABSOLUTE_PATH_TOKEN =
  /(?:[A-Za-z]:[\\/]|\\\\|file:\/\/|\/(?:Users|home|tmp|var)\/)[^\s"']+/g;

/** Error-book metadata is diagnostic, not a host-routing or secret store. */
function sanitizeErrorMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeErrorMetadata);
  if (typeof value === "string") {
    return value.replaceAll(ABSOLUTE_PATH_TOKEN, "[REDACTED_PATH]");
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !SENSITIVE_METADATA_KEY.test(key))
      .map(([key, entry]) => [key, sanitizeErrorMetadata(entry)]),
  );
}

function sanitizedErrorRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  return { ...row, metadata: sanitizeErrorMetadata(row.metadata) };
}

/**
 * Error-book entries are pathless operational records.  A space role alone
 * must never expose a private vault, so every operation resolves the explicit
 * vault grant as well as the enclosing space permission.
 */
async function authorizedVault(
  db: Postgres,
  actor: ReturnType<typeof actorOf>,
  spaceId: string,
  vaultId: string,
  permission:
    "knowledge:propose" | "knowledge:review" | "eval:run" | "knowledge:read",
): Promise<boolean> {
  if (!actor || !UUID.test(vaultId)) return false;
  if (!hasUnrestrictedPathAccess(actor, spaceId, permission)) return false;
  try {
    const scope = await resolveAuthorizedVaultScope(db, {
      userId: actor.id,
      spaceId,
      vaultId,
      vaultIds: [vaultId],
      permission,
      federated: false,
    });
    return scope.accessByVault[vaultId]?.pathPrefix === null;
  } catch {
    return false;
  }
}

const ERROR_TYPES = new Set([
  "SOURCE_MISSED",
  "FACT_DROPPED",
  "WRONG_IDENTITY",
  "DUPLICATE_PAGE",
  "STALE_CLAIM",
  "BROKEN_PROVENANCE",
  "BAD_CONTEXT_PACKET",
  "RETRIEVAL_FAILURE",
  "INDEX_REVISION_MISMATCH",
  "PROMPT_INJECTION",
  "REVIEW_ESCAPE",
  "EXTRACTOR_FAILURE",
  "TABLE_PARSE_FAILURE",
  "RESTORE_FAILURE",
  "GENERICITY_LEAK",
  "REPOSITORY_HYGIENE_FAILURE",
]);

export function registerErrorBookRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  app.post<{
    Body: {
      spaceId: string;
      vaultId: string;
      errorType?: string;
      rootCause?: string;
      correction?: string;
      metadata?: Record<string, unknown>;
    };
  }>(
    "/v1/error-book",
    { preHandler: requirePermission("knowledge:propose") },
    async (request, reply) => {
      const actor = actorOf(request);
      const spaceId = request.body?.spaceId;
      const vaultId = request.body?.vaultId;
      if (!spaceId || !vaultId) {
        return reply.code(400).send({ code: "VAULT_SCOPE_REQUIRED" });
      }
      const errorType = String(request.body?.errorType ?? "").toUpperCase();
      if (
        !(await authorizedVault(
          db,
          actor,
          spaceId,
          vaultId,
          "knowledge:propose",
        ))
      ) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      if (!ERROR_TYPES.has(errorType)) {
        return reply.code(400).send({ code: "INVALID_ERROR_BOOK_TYPE" });
      }
      const created = await createErrorBookEntry(db, {
        spaceId,
        vaultId,
        errorType,
        rootCause: request.body?.rootCause?.trim() || null,
        correction: request.body?.correction?.trim() || null,
        metadataJson: JSON.stringify(
          sanitizeErrorMetadata(request.body?.metadata ?? {}),
        ),
      });
      if (!created) {
        return reply.code(404).send({ code: "VAULT_SCOPE_NOT_FOUND" });
      }
      await audit(
        db,
        request,
        "error_book.create",
        "error_book",
        String(created.id),
        { vaultId },
        spaceId,
      );
      return reply.code(201).send(sanitizedErrorRow(created));
    },
  );

  app.post<{
    Params: { id: string };
    Body: {
      query?: string;
      category?: string;
      goldDocuments?: string[];
      mustNotInclude?: string[];
      critical?: boolean;
    };
  }>(
    "/v1/error-book/:id/regression",
    { preHandler: requirePermission("eval:run") },
    async (request, reply) => {
      const errorRow = await readErrorBookEntry(db, {
        id: request.params.id,
        spaceIds: unrestrictedSpaceIdsForPermission(
          actorOf(request),
          "eval:run",
        ),
      });
      if (!errorRow)
        return reply.code(404).send({ code: "ERROR_BOOK_ENTRY_NOT_FOUND" });
      if (
        !(await authorizedVault(
          db,
          actorOf(request),
          String(errorRow.space_id),
          String(errorRow.vault_id ?? ""),
          "eval:run",
        ))
      ) {
        return reply.code(404).send({ code: "ERROR_BOOK_ENTRY_NOT_FOUND" });
      }
      const query = request.body?.query?.trim();
      const goldDocuments = (request.body?.goldDocuments ?? [])
        .map(String)
        .filter(Boolean);
      if (!query || !goldDocuments.length) {
        return reply
          .code(400)
          .send({ code: "REGRESSION_QUERY_AND_GOLD_REQUIRED" });
      }
      const caseId = `error-book-${request.params.id}`;
      const expected = {
        gold_documents: goldDocuments,
        must_not_include: (request.body?.mustNotInclude ?? [])
          .map(String)
          .filter(Boolean),
        error_book_id: request.params.id,
      };
      await upsertErrorBookRegressionCase(db, {
        caseId,
        spaceId: errorRow.space_id,
        vaultId: errorRow.vault_id,
        category: request.body?.category?.trim() || "error-book-regression",
        query,
        expectedJson: JSON.stringify(expected),
        critical: request.body?.critical ?? true,
      });
      await setErrorBookRegressionReference(db, {
        id: request.params.id,
        caseId,
      });
      await audit(
        db,
        request,
        "error_book.regression_create",
        "eval_case",
        caseId,
        {
          vaultId: String(errorRow.vault_id),
          errorBookId: request.params.id,
        },
        String(errorRow.space_id),
      );
      return reply.code(201).send({
        caseId,
        active: true,
        critical: request.body?.critical ?? true,
      });
    },
  );

  app.post<{ Params: { id: string }; Body: { verificationResult?: string } }>(
    "/v1/error-book/:id/resolve",
    { preHandler: requirePermission("knowledge:review") },
    async (request, reply) => {
      const verificationResult = request.body?.verificationResult?.trim();
      if (!verificationResult) {
        return reply.code(400).send({ code: "VERIFICATION_RESULT_REQUIRED" });
      }
      const currentRow = await readErrorBookEntry(db, {
        id: request.params.id,
        spaceIds: unrestrictedSpaceIdsForPermission(
          actorOf(request),
          "knowledge:review",
        ),
      });
      if (
        !currentRow ||
        !(await authorizedVault(
          db,
          actorOf(request),
          String(currentRow.space_id),
          String(currentRow.vault_id ?? ""),
          "knowledge:review",
        ))
      ) {
        return reply.code(404).send({ code: "ERROR_BOOK_ENTRY_NOT_FOUND" });
      }
      const resolved = await resolveErrorBookEntry(db, {
        id: request.params.id,
        spaceId: currentRow.space_id,
        verificationResult,
        vaultId: currentRow.vault_id,
      });
      if (!resolved)
        return reply.code(404).send({ code: "ERROR_BOOK_ENTRY_NOT_FOUND" });
      await audit(
        db,
        request,
        "error_book.resolve",
        "error_book",
        request.params.id,
        { vaultId: String(resolved.vault_id) },
        String(resolved.space_id),
      );
      return sanitizedErrorRow(resolved);
    },
  );
}
