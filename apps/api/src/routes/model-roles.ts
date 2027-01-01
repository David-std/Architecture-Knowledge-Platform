import { z } from "zod";
/**
 * Team model choices per space. Members can see which provider and model each
 * role uses (and whether its credential is present, never the value). Only an
 * unrestricted administrator of the space can change or verify a choice, and
 * every change is audited.
 */
import type { FastifyInstance } from "fastify";
import {
  EMBEDDING_SERVICES,
  MODEL_SERVICES,
  ModelRoleSetting,
  RERANK_SERVICES,
  type ModelRole,
} from "@akp/contracts";
import { modelRoleAcceptsProvider, modelRoleResidency } from "@akp/contracts";
import {
  credentialStoreAvailable,
  forgetUnusedCredentials,
  readModelRoleStates,
  readPaidModelCalls,
  readVaultServices,
  vaultServiceFails,
  setPaidModelCallsLimit,
  resolveAuthorizedVaultScope,
  saveModelRole,
  saveProviderCredential,
  spaceModelResidency,
  type Postgres,
} from "@akp/postgres";
import {
  type Actor,
  actorOf,
  audit,
  hasSpaceAccess,
  requirePermission,
  unrestrictedSpaceIdsForPermission,
} from "../auth.js";
import { tryModel } from "../model-trial.js";
import {
  MODEL_ROLES,
  credentialPresent,
  endpointAllowed,
  cannotSeePictures,
  localModelInstalled,
  installedLocalModels,
  loadModelRoles,
  modelRoleRejection,
  residencyAllows,
  serviceKeyWorks,
  verifyModelRole,
} from "../model-roles.js";

export interface DeploymentModelRoles {
  /** The deployment Writer, or null when answers are not enabled. */
  answerWriter: { id: string; model: string } | null;
  /**
   * The deployment Evidence Reader model, or null when the deployment runs
   * no Reader of its own.
   */
  evidenceReader?: { model: string } | null;
  /** What says a question in other languages where no model was chosen. */
  queryTranslator?: { id: string; model: string } | null;
  /** Whether the Reader a space chooses is the one its searches run with. */
  spaceReaders?: boolean;
  /** Hosted Reader endpoints a space may choose; never sent to clients. */
  readerAllowedEndpoints?: readonly string[];
}

/** Stands for the key that comes with a choice until it is kept. */
const PASTED_KEY = `STORED_${"0".repeat(32)}`;

const KEY_ANSWERS = {
  WORKS: "MODEL_KEY_WORKS",
  REFUSED: "MODEL_KEY_REFUSED",
  UNREACHABLE: "PROVIDER_UNREACHABLE",
  NO_SUCH_MODEL: "MODEL_NOT_IN_SERVICE",
} as const;

/**
 * A choice and, when it is pasted with it, the key of its service: that key
 * is checked, kept encrypted and named by reference, like those of the server.
 */
function askedSetting(
  body: unknown,
): { setting: ModelRoleSetting; apiKey?: string } | null {
  const { apiKey, ...choice } = (body ?? {}) as { apiKey?: unknown };
  const parsed = ModelRoleSetting.safeParse(
    apiKey === undefined ? choice : { ...choice, credentialEnv: PASTED_KEY },
  );
  if (!parsed.success) return null;
  if (apiKey === undefined) return { setting: parsed.data };
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  return "credentialEnv" in parsed.data && /^[\x21-\x7e]{8,4000}$/u.test(key)
    ? { setting: parsed.data, apiKey: key }
    : null;
}

/** What a person chooses among. */
const named = ({
  name,
  baseUrl,
  models,
}: {
  name: string;
  baseUrl: string;
  models: readonly string[];
}) => ({ name, baseUrl, models });

const isRole = (role: string): role is ModelRole =>
  (MODEL_ROLES as readonly string[]).includes(role);

export function registerModelRoleRoutes(
  app: FastifyInstance,
  db: Postgres,
  deployment: DeploymentModelRoles,
  fetchImpl: typeof fetch = fetch,
): void {
  const describe = async (spaceId: string, actor: Actor) => {
    // Only the bases that whoever asks can see are named.
    const { vaultIds } = await resolveAuthorizedVaultScope(db, {
      userId: actor.id,
      spaceId,
      permission: "knowledge:read",
      federated: true,
    }).catch(() => ({ vaultIds: [] }));
    const configured = await loadModelRoles(db, spaceId);
    const [modelResidency, states, paidCalls, inBases] = await Promise.all([
      spaceModelResidency(db, spaceId),
      readModelRoleStates(db, spaceId),
      readPaidModelCalls(db, spaceId),
      readVaultServices(db, { spaceIds: [spaceId], vaultIds }),
    ]);
    return {
      spaceId,
      modelResidency,
      paidCalls,
      roles: await Promise.all(
        MODEL_ROLES.filter(
          (role) => role !== "EVIDENCE_READER" || deployment.spaceReaders,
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
                  (role === "EVIDENCE_READER" && deployment.evidenceReader) ||
                  (role === "QUERY_TRANSLATOR" && deployment.queryTranslator)
                ? "DEPLOYMENT"
                : "OFF",
            credentialPresent: setting
              ? await credentialPresent(db, spaceId, setting)
              : null,
            residencyAllowed: setting
              ? residencyAllows(modelResidency, modelRoleResidency(setting))
              : null,
            // Whether it does its work, and what was left without it.
            state: states[role] ?? null,
          };
        }),
      ),
      // Where a key pasted in the console may be used, besides Anthropic.
      services: MODEL_SERVICES,
      // What the bases may choose for their search, and which ones do.
      searchServices: {
        embedding: EMBEDDING_SERVICES.map(named),
        rerank: RERANK_SERVICES.map(named),
        inUse: inBases.map((use) => ({
          ...use,
          failing: vaultServiceFails(use),
        })),
      },
      deployment: {
        answerWriter: deployment.answerWriter,
        evidenceReader: deployment.evidenceReader ?? null,
        queryTranslator: deployment.queryTranslator ?? null,
      },
    };
  };
  const isAdmin = (request: Parameters<typeof actorOf>[0], spaceId: string) =>
    unrestrictedSpaceIdsForPermission(actorOf(request), "admin").includes(
      spaceId,
    );

  // How many calls to paid models the space allows itself each month.
  app.put<{ Params: { spaceId: string }; Body: unknown }>(
    "/v1/spaces/:spaceId/paid-model-limit",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const { spaceId } = request.params;
      if (!isAdmin(request, spaceId))
        return reply.code(404).send({ code: "SPACE_NOT_FOUND" });
      const asked = z
        .object({ limit: z.number().int().min(0).max(10_000_000).nullable() })
        .strict()
        .safeParse(request.body);
      if (!asked.success)
        return reply.code(400).send({ code: "INVALID_PAID_MODEL_LIMIT" });
      await setPaidModelCallsLimit(db, { spaceId, limit: asked.data.limit });
      await audit(
        db,
        request,
        "space.paid_model_limit",
        "space",
        spaceId,
        { limit: asked.data.limit },
        spaceId,
      );
      return { paidCalls: await readPaidModelCalls(db, spaceId) };
    },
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
      return describe(request.params.spaceId, actorOf(request)!);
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
      const asked = askedSetting(request.body);
      if (!asked)
        return reply.code(400).send({ code: "INVALID_MODEL_ROLE_SETTING" });
      const { apiKey: key } = asked;
      const rejection = modelRoleRejection(role, asked.setting, {
        residency: await spaceModelResidency(db, spaceId),
        allowedEndpoints: deployment.readerAllowedEndpoints ?? [],
      });
      if (rejection) return reply.code(400).send({ code: rejection });
      if (
        role === "IMAGE_READER" &&
        (await cannotSeePictures(asked.setting, fetchImpl))
      )
        return reply.code(422).send({ code: "MODEL_CANNOT_SEE_PICTURES" });
      if (asked.setting.providerKind === "OLLAMA_LOCAL") {
        // One that is off may be started later; one it has not got never works.
        const { code } = await localModelInstalled(asked.setting, fetchImpl);
        if (code === "MODEL_NOT_INSTALLED" || code === "MODEL_DIGEST_MISMATCH")
          return reply.code(422).send({ code });
      }
      const before = (await loadModelRoles(db, spaceId))[role] ?? null;
      let { setting } = asked;
      if (key && "credentialEnv" in setting) {
        if (!credentialStoreAvailable())
          return reply.code(503).send({ code: "CREDENTIAL_STORE_UNAVAILABLE" });
        const answer = await serviceKeyWorks(setting, key, fetchImpl);
        if (answer !== "WORKS")
          return reply.code(422).send({ code: KEY_ANSWERS[answer] });
        setting = {
          ...setting,
          credentialEnv: await saveProviderCredential(db.pool, {
            spaceId,
            provider:
              setting.providerKind === "ANTHROPIC"
                ? "anthropic"
                : "model-service",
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
      return describe(spaceId, actorOf(request)!);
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
      await forgetUnusedCredentials(db.pool, spaceId);
      await audit(
        db,
        request,
        "space.model_role.reset",
        "space",
        spaceId,
        { role, before },
        spaceId,
      );
      return describe(spaceId, actorOf(request)!);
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
      const asked = askedSetting(request.body);
      if (!asked)
        return reply.code(400).send({ code: "INVALID_MODEL_ROLE_SETTING" });
      const { setting, apiKey } = asked;
      if (!modelRoleAcceptsProvider(role, setting.providerKind))
        return reply
          .code(400)
          .send({ code: "MODEL_ROLE_PROVIDER_NOT_SUPPORTED" });
      const allowedEndpoints = deployment.readerAllowedEndpoints ?? [];
      // A key that is only being tried is asked about and not kept.
      if (
        apiKey &&
        (setting.providerKind === "ANTHROPIC" ||
          (setting.providerKind === "OPENAI_COMPATIBLE" &&
            endpointAllowed(setting, allowedEndpoints)))
      ) {
        const answer = await serviceKeyWorks(setting, apiKey, fetchImpl);
        if (answer !== "WORKS")
          return { role, ok: false, code: KEY_ANSWERS[answer] };
        return { role, ...(await tryModel(role, setting, apiKey, fetchImpl)) };
      }
      return {
        role,
        ...(await verifyModelRole(
          db,
          spaceId,
          role,
          setting,
          fetchImpl,
          allowedEndpoints,
        )),
      };
    },
  );
}
