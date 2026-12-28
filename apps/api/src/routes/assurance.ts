import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  ASSURANCE_DETECTORS,
  IMPLEMENTED_ASSURANCE_DETECTORS,
  cancelAssuranceRun,
  listAssuranceFindings,
  listAssuranceRunFindings,
  listAssuranceRuns,
  readAssuranceFindingScope,
  readAssuranceRun,
  readAssuranceRunScope,
  requestAssuranceFindingAction,
  resolveAuthorizedVaultScope,
  submitAssuranceRun,
  transitionAssuranceFindingStatus,
  type Postgres,
} from "@akp/postgres";
import {
  actorOf,
  audit,
  hasUnrestrictedPathAccess,
  requirePermission,
  type Permission,
} from "../auth.js";

const UUID = z.string().guid();
const RunBody = z
  .object({
    spaceId: UUID,
    vaultId: UUID,
    detectors: z
      .array(z.enum(IMPLEMENTED_ASSURANCE_DETECTORS))
      .min(1)
      .max(IMPLEMENTED_ASSURANCE_DETECTORS.length)
      .optional(),
  })
  .strict();

const ScopedQuery = z
  .object({
    spaceId: UUID,
    vaultId: UUID,
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const FindingQuery = ScopedQuery.extend({
  status: z
    .enum(["OPEN", "ACKNOWLEDGED", "RESOLVED", "FALSE_POSITIVE"])
    .optional(),
  detector: z.enum(ASSURANCE_DETECTORS).optional(),
  severity: z.enum(["INFO", "LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
  category: z.string().trim().min(1).max(120).optional(),
}).strict();

const FindingActionBody = z
  .object({
    action: z.enum(["PROMOTION", "RECOMPILE", "REINDEX"]),
    reason: z.string().trim().min(1).max(2000).optional(),
  })
  .strict();

const FindingStatusBody = z
  .object({
    status: z.enum(["OPEN", "ACKNOWLEDGED", "RESOLVED", "FALSE_POSITIVE"]),
    reason: z.string().trim().min(1).max(2000).optional(),
  })
  .strict();

async function requireWholeVault(
  db: Postgres,
  request: FastifyRequest,
  reply: FastifyReply,
  permission: Permission,
  spaceId: string,
  vaultId: string,
): Promise<boolean> {
  const actor = actorOf(request);
  if (!actor) {
    await reply.code(401).send({ code: "AUTH_REQUIRED" });
    return false;
  }
  try {
    const scope = await resolveAuthorizedVaultScope(db, {
      userId: actor.id,
      spaceId,
      permission,
      vaultId,
      vaultIds: [vaultId],
      federated: false,
    });
    if (
      scope.vaultIds.length !== 1 ||
      scope.vaultIds[0] !== vaultId ||
      scope.accessByVault[vaultId]?.pathPrefix !== null ||
      // The person may, but their token may be for other spaces.
      !hasUnrestrictedPathAccess(actor, spaceId, permission)
    ) {
      await reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      return false;
    }
    return true;
  } catch {
    await reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
    return false;
  }
}

function idempotencyKey(request: FastifyRequest): string | null {
  const value = request.headers["idempotency-key"];
  const key = Array.isArray(value) ? value[0] : value;
  if (!key || key.length < 8 || key.length > 200) return null;
  return key;
}

export function registerAssuranceRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  app.get(
    "/v1/assurance/capabilities",
    { preHandler: requirePermission("knowledge:read") },
    async () => ({
      schemaVersion: 1,
      detectors: [...ASSURANCE_DETECTORS],
      implementedDetectors: [...IMPLEMENTED_ASSURANCE_DETECTORS],
      deferredDetectors: ASSURANCE_DETECTORS.filter(
        (detector) =>
          !(IMPLEMENTED_ASSURANCE_DETECTORS as readonly string[]).includes(
            detector,
          ),
      ),
      findingAuthority: "DIAGNOSTIC_NON_CANONICAL",
      externalContentTrust: "UNTRUSTED_EXTERNAL",
    }),
  );

  app.post(
    "/v1/assurance/runs",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const parsed = RunBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_ASSURANCE_RUN",
          issues: parsed.error.issues,
        });
      }
      if (
        !(await requireWholeVault(
          db,
          request,
          reply,
          "admin",
          parsed.data.spaceId,
          parsed.data.vaultId,
        ))
      ) {
        return;
      }
      const key = idempotencyKey(request);
      if (!key) {
        return reply.code(400).send({ code: "IDEMPOTENCY_KEY_REQUIRED" });
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      const run = await submitAssuranceRun(db, {
        spaceId: parsed.data.spaceId,
        vaultId: parsed.data.vaultId,
        trigger: "MANUAL",
        detectors: [
          ...(parsed.data.detectors ?? IMPLEMENTED_ASSURANCE_DETECTORS),
        ],
        idempotencyKey: key,
        requestedByUserId: actor.id,
        requestedByPrincipalId: actor.principalId,
      });
      await audit(
        db,
        request,
        "assurance.run.submit",
        "assurance_run",
        run.id,
        {
          vaultId: run.vaultId,
          detectors: run.detectors,
          trigger: run.trigger,
        },
        run.spaceId,
      );
      return reply.code(202).send(run);
    },
  );

  app.get(
    "/v1/assurance/runs",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const parsed = ScopedQuery.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_ASSURANCE_SCOPE",
          issues: parsed.error.issues,
        });
      }
      if (
        !(await requireWholeVault(
          db,
          request,
          reply,
          "knowledge:read",
          parsed.data.spaceId,
          parsed.data.vaultId,
        ))
      ) {
        return;
      }
      const runs = await listAssuranceRuns(db, {
        spaceId: parsed.data.spaceId,
        vaultId: parsed.data.vaultId,
        limit: parsed.data.limit,
      });
      return { runs };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/v1/assurance/runs/:id",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      if (!UUID.safeParse(request.params.id).success) {
        return reply.code(400).send({ code: "INVALID_ASSURANCE_RUN_ID" });
      }
      const row = await readAssuranceRun(db, request.params.id);
      if (!row) {
        return reply.code(404).send({ code: "ASSURANCE_RUN_NOT_FOUND" });
      }
      if (
        !(await requireWholeVault(
          db,
          request,
          reply,
          "knowledge:read",
          String(row.space_id),
          String(row.vault_id),
        ))
      ) {
        return;
      }
      const findings = await listAssuranceRunFindings(db, request.params.id);
      return { run: row, findings };
    },
  );

  app.get(
    "/v1/assurance/findings",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const parsed = FindingQuery.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_ASSURANCE_FINDING_QUERY",
          issues: parsed.error.issues,
        });
      }
      if (
        !(await requireWholeVault(
          db,
          request,
          reply,
          "knowledge:read",
          parsed.data.spaceId,
          parsed.data.vaultId,
        ))
      ) {
        return;
      }
      const findings = await listAssuranceFindings(db, {
        spaceId: parsed.data.spaceId,
        vaultId: parsed.data.vaultId,
        status: parsed.data.status ?? null,
        detector: parsed.data.detector ?? null,
        severity: parsed.data.severity ?? null,
        category: parsed.data.category ?? null,
        limit: parsed.data.limit,
      });
      return { findings };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/v1/assurance/findings/:id/status",
    { preHandler: requirePermission("knowledge:curate") },
    async (request, reply) => {
      if (!UUID.safeParse(request.params.id).success) {
        return reply.code(400).send({ code: "INVALID_ASSURANCE_FINDING_ID" });
      }
      const parsed = FindingStatusBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_ASSURANCE_FINDING_STATUS",
          issues: parsed.error.issues,
        });
      }
      const scope = await readAssuranceFindingScope(db, request.params.id);
      if (!scope) {
        return reply.code(404).send({ code: "ASSURANCE_FINDING_NOT_FOUND" });
      }
      if (
        !(await requireWholeVault(
          db,
          request,
          reply,
          "knowledge:curate",
          scope.space_id,
          scope.vault_id,
        ))
      ) {
        return;
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });

      const finding = await transitionAssuranceFindingStatus(db, {
        findingId: request.params.id,
        spaceId: scope.space_id,
        vaultId: scope.vault_id,
        status: parsed.data.status,
        actorUserId: actor.id,
        actorPrincipalId: actor.principalId,
        reason: parsed.data.reason ?? null,
      });
      if (!finding) {
        return reply.code(404).send({ code: "ASSURANCE_FINDING_NOT_FOUND" });
      }
      await audit(
        db,
        request,
        "assurance.finding.status",
        "assurance_finding",
        request.params.id,
        {
          vaultId: scope.vault_id,
          status: parsed.data.status,
          reason: parsed.data.reason ?? null,
        },
        scope.space_id,
      );
      return { finding };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/v1/assurance/findings/:id/actions",
    { preHandler: requirePermission("knowledge:curate") },
    async (request, reply) => {
      if (!UUID.safeParse(request.params.id).success) {
        return reply.code(400).send({ code: "INVALID_ASSURANCE_FINDING_ID" });
      }
      const parsed = FindingActionBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_ASSURANCE_FINDING_ACTION",
          issues: parsed.error.issues,
        });
      }
      const scope = await readAssuranceFindingScope(db, request.params.id);
      if (!scope) {
        return reply.code(404).send({ code: "ASSURANCE_FINDING_NOT_FOUND" });
      }
      if (
        !(await requireWholeVault(
          db,
          request,
          reply,
          "knowledge:curate",
          scope.space_id,
          scope.vault_id,
        ))
      ) {
        return;
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });

      let requested;
      try {
        requested = await requestAssuranceFindingAction(db, {
          findingId: request.params.id,
          spaceId: scope.space_id,
          vaultId: scope.vault_id,
          action: parsed.data.action,
          actorUserId: actor.id,
          actorPrincipalId: actor.principalId,
          reason: parsed.data.reason ?? null,
        });
      } catch (error) {
        const code = error instanceof Error ? error.message : String(error);
        if (
          code === "ASSURANCE_FINDING_ACTION_NOT_OPEN" ||
          code === "ASSURANCE_FINDING_ACTION_NOT_PROPOSED"
        ) {
          return reply.code(409).send({ code });
        }
        throw error;
      }
      if (!requested) {
        return reply.code(404).send({ code: "ASSURANCE_FINDING_NOT_FOUND" });
      }
      await audit(
        db,
        request,
        "assurance.finding.action.request",
        "assurance_finding",
        request.params.id,
        {
          vaultId: scope.vault_id,
          requestedAction: requested.action,
          reason: parsed.data.reason ?? null,
        },
        scope.space_id,
      );
      return reply.code(202).send({
        findingId: requested.findingId,
        action: requested.action,
        status: "REQUESTED",
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/v1/assurance/runs/:id/cancel",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      if (!UUID.safeParse(request.params.id).success) {
        return reply.code(400).send({ code: "INVALID_ASSURANCE_RUN_ID" });
      }
      const row = await readAssuranceRunScope(db, request.params.id);
      if (!row) {
        return reply.code(404).send({ code: "ASSURANCE_RUN_NOT_FOUND" });
      }
      if (
        !(await requireWholeVault(
          db,
          request,
          reply,
          "admin",
          row.space_id,
          row.vault_id,
        ))
      ) {
        return;
      }
      const cancelled = await cancelAssuranceRun(db, request.params.id);
      if (!cancelled) {
        return reply.code(409).send({ code: "ASSURANCE_RUN_NOT_CANCELLABLE" });
      }
      await audit(
        db,
        request,
        "assurance.run.cancel",
        "assurance_run",
        request.params.id,
        { vaultId: row.vault_id },
        row.space_id,
      );
      return { id: request.params.id, status: "CANCELLED" };
    },
  );
}
