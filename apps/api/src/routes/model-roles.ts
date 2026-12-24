/**
 * Team model choices per space. Members can see which provider and model each
 * role uses (and whether its credential is present, never the value). Only an
 * unrestricted administrator of the space can change or verify a choice, and
 * every change is audited.
 */
import type { FastifyInstance } from "fastify";
import { ModelRoleSetting, type ModelRole } from "@akp/contracts";
import { modelRoleAcceptsProvider, modelRoleResidency } from "@akp/contracts";
import {
  credentialStoreAvailable,
  forgetUnusedCredentials,
  saveModelRole,
  saveProviderCredential,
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
  anthropicKeyWorks,
  credentialPresent,
  installedLocalModels,
  loadModelRoles,
  modelRoleRejection,
  residencyAllows,
  verifyModelRole,
} from "../model-roles.js";

export interface DeploymentModelRoles {
  /** The deployment Writer, or null when answers are not enabled. */
  answerWriter: { id: string; model: string } | null;
  /**
   * The deployment Evidence Reader model, or null when the deployment runs
   * no Reader admission (a space's EVIDENCE_READER choice applies only then).
   */
  evidenceReader?: { model: string } | null;
  /** Hosted Reader endpoints a space may choose; never sent to clients. */
  readerAllowedEndpoints?: readonly string[];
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
      roles: await Promise.all(
        // A Reader is chosen only where the deployment lets it admit passages.
        MODEL_ROLES.filter(
          (role) => role !== "EVIDENCE_READER" || deployment.evidenceReader,
        ).map(async (role) => {
          const setting = configured[role] ?? null;
          return {
            role,
            setting,
            // Source screening has no deployment default: it runs only where a
            // space assigns a model.
            source: setting
              ? "SPACE"
              : (role === "ANSWER_WRITER" && deployment.answerWriter) ||
                  (role === "EVIDENCE_READER" && deployment.evidenceReader)
                ? "DEPLOYMENT"
                : "OFF",
            credentialPresent: setting
              ? await credentialPresent(db, spaceId, setting)
              : null,
            residencyAllowed: setting
              ? residencyAllows(modelResidency, modelRoleResidency(setting))
              : null,
          };
        }),
      ),
      deployment: {
        answerWriter: deployment.answerWriter,
        evidenceReader: deployment.evidenceReader ?? null,
      },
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

  app.get<{ Params: { spaceId: string } }>(
    "/v1/spaces/:spaceId/local-models",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      if (!isAdmin(request, request.params.spaceId))
        return reply.code(404).send({ code: "SPACE_NOT_FOUND" });
      return { models: await installedLocalModels(fetchImpl) };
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
      // The key of a service, when it is pasted: it is checked, kept encrypted
      // and named by reference, like the keys of the server.
      const { apiKey, ...body } = (request.body ?? {}) as {
        apiKey?: unknown;
      } & Record<string, unknown>;
      const parsed = ModelRoleSetting.safeParse(body);
      if (
        !parsed.success ||
        (apiKey !== undefined &&
          (parsed.data.providerKind !== "ANTHROPIC" ||
            typeof apiKey !== "string" ||
            !/^[\x21-\x7e]{8,4000}$/u.test(apiKey.trim())))
      )
        return reply.code(400).send({ code: "INVALID_MODEL_ROLE_SETTING" });
      const rejection = modelRoleRejection(role, parsed.data, {
        residency: await spaceModelResidency(db, spaceId),
        allowedEndpoints: deployment.readerAllowedEndpoints ?? [],
      });
      if (rejection) return reply.code(400).send({ code: rejection });
      const before = (await loadModelRoles(db, spaceId))[role] ?? null;
      let setting = parsed.data;
      if (typeof apiKey === "string" && setting.providerKind === "ANTHROPIC") {
        if (!credentialStoreAvailable())
          return reply.code(503).send({ code: "CREDENTIAL_STORE_UNAVAILABLE" });
        const key = apiKey.trim();
        const answer = await anthropicKeyWorks(key, fetchImpl);
        if (answer !== "WORKS")
          return reply.code(422).send({
            code:
              answer === "REFUSED"
                ? "MODEL_KEY_REFUSED"
                : "PROVIDER_UNREACHABLE",
          });
        setting = {
          ...setting,
          credentialEnv: await saveProviderCredential(db.pool, {
            spaceId,
            provider: "anthropic",
            secret: key,
            account: `…${key.slice(-4)}`,
            userId: actorOf(request)!.id,
          }),
        };
      }
      await saveModelRole(db, spaceId, role, setting, actorOf(request)!.id);
      await forgetUnusedCredentials(db.pool, spaceId);
      await audit(
        db,
        request,
        "space.model_role.update",
        "space",
        spaceId,
        { role, before, after: setting },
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
      if (!modelRoleAcceptsProvider(role, parsed.data.providerKind))
        return reply
          .code(400)
          .send({ code: "MODEL_ROLE_PROVIDER_NOT_SUPPORTED" });
      return {
        role,
        ...(await verifyModelRole(
          db,
          spaceId,
          parsed.data,
          fetchImpl,
          deployment.readerAllowedEndpoints ?? [],
        )),
      };
    },
  );
}
