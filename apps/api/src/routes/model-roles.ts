/**
 * Team model choices per space. Members can see which provider and model each
 * role uses (and whether its credential is present, never the value). Only an
 * unrestricted administrator of the space can change or verify a choice, and
 * every change is audited.
 */
import type { FastifyInstance } from "fastify";
import { ModelRoleSetting, type ModelRole } from "@akp/contracts";
import { modelRoleResidency } from "@akp/contracts";
import {
  saveModelRole,
  spaceModelResidency,
  type Postgres,
} from "@akp/postgres";
import {
  actorOf,
  audit,
  hasSpaceAccess,
  requirePermission,
  unrestrictedSpaceIdsForPermission,
} from "../auth.js";
import {
  MODEL_ROLES,
  credentialPresent,
  loadModelRoles,
  residencyAllows,
  verifyModelRole,
} from "../model-roles.js";

export interface DeploymentModelRoles {
  /** The deployment Writer, or null when answers are not enabled. */
  answerWriter: { id: string; model: string } | null;
}

const isRole = (role: string): role is ModelRole =>
  (MODEL_ROLES as readonly string[]).includes(role);

export function registerModelRoleRoutes(
  app: FastifyInstance,
  db: Postgres,
  deployment: DeploymentModelRoles,
  fetchImpl: typeof fetch = fetch,
): void {
  const describe = async (spaceId: string) => {
    const configured = await loadModelRoles(db, spaceId);
    const modelResidency = await spaceModelResidency(db, spaceId);
    return {
      spaceId,
      modelResidency,
      roles: MODEL_ROLES.map((role) => {
        const setting = configured[role] ?? null;
        return {
          role,
          setting,
          // Source screening has no deployment default: it runs only where a
          // space assigns a model.
          source: setting
            ? "SPACE"
            : role === "ANSWER_WRITER" && deployment.answerWriter
              ? "DEPLOYMENT"
              : "OFF",
          credentialPresent: setting ? credentialPresent(setting) : null,
          residencyAllowed: setting
            ? residencyAllows(modelResidency, modelRoleResidency(setting))
            : null,
        };
      }),
      deployment,
    };
  };
  const isAdmin = (request: Parameters<typeof actorOf>[0], spaceId: string) =>
    unrestrictedSpaceIdsForPermission(actorOf(request), "admin").includes(
      spaceId,
    );

  app.get<{ Params: { spaceId: string } }>(
    "/v1/spaces/:spaceId/model-roles",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      if (
        !hasSpaceAccess(
          actorOf(request),
          request.params.spaceId,
          "knowledge:read",
        )
      )
        return reply.code(404).send({ code: "SPACE_NOT_FOUND" });
      return describe(request.params.spaceId);
    },
  );

  app.put<{ Params: { spaceId: string; role: string }; Body: unknown }>(
    "/v1/spaces/:spaceId/model-roles/:role",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const { spaceId, role } = request.params;
      if (!isAdmin(request, spaceId))
        return reply.code(404).send({ code: "SPACE_NOT_FOUND" });
      if (!isRole(role))
        return reply.code(404).send({ code: "MODEL_ROLE_NOT_FOUND" });
      const parsed = ModelRoleSetting.safeParse(request.body);
      if (!parsed.success)
        return reply.code(400).send({ code: "INVALID_MODEL_ROLE_SETTING" });
      if (
        !residencyAllows(
          await spaceModelResidency(db, spaceId),
          modelRoleResidency(parsed.data),
        )
      )
        return reply
          .code(400)
          .send({ code: "MODEL_RESIDENCY_FORBIDS_PROVIDER" });
      const before = (await loadModelRoles(db, spaceId))[role] ?? null;
      await saveModelRole(db, spaceId, role, parsed.data, actorOf(request)!.id);
      await audit(
        db,
        request,
        "space.model_role.update",
        "space",
        spaceId,
        { role, before, after: parsed.data },
        spaceId,
      );
      return describe(spaceId);
    },
  );

  app.delete<{ Params: { spaceId: string; role: string } }>(
    "/v1/spaces/:spaceId/model-roles/:role",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const { spaceId, role } = request.params;
      if (!isAdmin(request, spaceId))
        return reply.code(404).send({ code: "SPACE_NOT_FOUND" });
      if (!isRole(role))
        return reply.code(404).send({ code: "MODEL_ROLE_NOT_FOUND" });
      const before = (await loadModelRoles(db, spaceId))[role] ?? null;
      await saveModelRole(db, spaceId, role, null, actorOf(request)!.id);
      await audit(
        db,
        request,
        "space.model_role.reset",
        "space",
        spaceId,
        { role, before },
        spaceId,
      );
      return describe(spaceId);
    },
  );

  app.post<{ Params: { spaceId: string; role: string }; Body: unknown }>(
    "/v1/spaces/:spaceId/model-roles/:role/verify",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const { spaceId, role } = request.params;
      if (!isAdmin(request, spaceId))
        return reply.code(404).send({ code: "SPACE_NOT_FOUND" });
      if (!isRole(role))
        return reply.code(404).send({ code: "MODEL_ROLE_NOT_FOUND" });
      const parsed = ModelRoleSetting.safeParse(request.body);
      if (!parsed.success)
        return reply.code(400).send({ code: "INVALID_MODEL_ROLE_SETTING" });
      return { role, ...(await verifyModelRole(parsed.data, fetchImpl)) };
    },
  );
}
