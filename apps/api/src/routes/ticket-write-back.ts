import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  GITHUB_WORK_STATE_LABEL_PATTERN,
  TICKET_WRITE_ACTIONS,
  TICKET_WRITE_DECISIONS,
  TICKET_WRITE_INTENT_STATUSES,
  TicketWritePolicyError,
  assertTicketWritePolicyRule,
  resolveGitHubWorkStateLabels,
  resolveTicketWriteDecision,
} from "@akp/contracts";
import {
  configureTicketWriteBack,
  decideTicketWriteIntent,
  getTicketWriteIntent,
  listTicketWriteIntents,
  listTicketWritePolicies,
  readTicketWriteConnector,
  resolveAuthorizedVaultScope,
  upsertTicketWritePolicy,
  type Postgres,
  type TicketWriteIntentRecord,
} from "@akp/postgres";
import { actorOf, requirePermission } from "../auth.js";

/**
 * Operator surface for governed ticket write-back. Every route needs admin
 * permission over the whole vault; deciding an intent additionally needs a
 * human principal, so an agent can never approve its own write.
 */

const UUID = z.string().guid();
const CREDENTIAL_REF = z.string().regex(/^[A-Z][A-Z0-9_]{1,127}$/u);

const WriteBackBody = z
  .object({
    enabled: z.boolean(),
    writeCredentialRef: CREDENTIAL_REF,
    mode: z.enum(["DRY_RUN", "LIVE"]).default("DRY_RUN"),
    authorizationScheme: z.enum(["RAW", "BASIC", "BEARER"]).optional(),
    // GitHub connectors only: the labels AKP applies for its work state.
    workStateLabels: z
      .object({
        inProgress: z
          .string()
          .regex(GITHUB_WORK_STATE_LABEL_PATTERN)
          .optional(),
        completed: z.string().regex(GITHUB_WORK_STATE_LABEL_PATTERN).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const PolicyBody = z
  .object({
    spaceId: UUID,
    vaultId: UUID,
    agentPrincipalId: UUID.nullable().default(null),
    actionType: z.enum(TICKET_WRITE_ACTIONS),
    decision: z.enum(TICKET_WRITE_DECISIONS),
  })
  .strict();

const VaultQuery = z.object({ spaceId: UUID, vaultId: UUID }).strict();

const IntentQuery = z
  .object({
    spaceId: UUID,
    vaultId: UUID,
    status: z
      .string()
      .optional()
      .transform((value) => (value ? value.split(",") : []))
      .pipe(z.array(z.enum(TICKET_WRITE_INTENT_STATUSES)).max(10)),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const DecisionBody = z
  .object({
    decision: z.enum(["APPROVE", "REJECT"]),
    reason: z.string().trim().min(1).max(2000),
  })
  .strict();

async function requireWholeVaultAdmin(
  db: Postgres,
  request: FastifyRequest,
  reply: FastifyReply,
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
      permission: "admin",
      vaultId,
      vaultIds: [vaultId],
      federated: false,
    });
    if (
      scope.vaultIds.length === 1 &&
      scope.vaultIds[0] === vaultId &&
      scope.accessByVault[vaultId]?.pathPrefix === null
    ) {
      return true;
    }
  } catch {
    // Fall through to the uniform denial.
  }
  await reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
  return false;
}

function errorReply(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof TicketWritePolicyError) {
    return reply.code(422).send({ code: error.code });
  }
  const coded = error as { code?: unknown; statusCode?: unknown };
  if (
    typeof coded?.code === "string" &&
    typeof coded.statusCode === "number" &&
    coded.statusCode < 500
  ) {
    return reply.code(coded.statusCode).send({ code: coded.code });
  }
  throw error;
}

/** The public view of an intent; it carries no credential material. */
function intentView(intent: TicketWriteIntentRecord): Record<string, unknown> {
  return {
    id: intent.id,
    spaceId: intent.spaceId,
    vaultId: intent.vaultId,
    connectorId: intent.connectorId,
    provider: intent.provider,
    ticketKey: intent.ticketKey,
    objectId: intent.objectId,
    externalRefId: intent.externalRefId,
    actionType: intent.actionType,
    targetCategory: intent.targetCategory,
    commentBody: intent.commentBody,
    reason: intent.reason,
    sessionId: intent.sessionId,
    claimId: intent.claimId,
    workspaceEventId: intent.workspaceEventId,
    evidenceRefs: intent.evidenceRefs,
    agentPrincipalId: intent.agentPrincipalId,
    policyDecision: intent.policyDecision,
    status: intent.status,
    observed: intent.observed,
    executionMode: intent.executionMode,
    attempts: intent.attempts,
    providerRequest: intent.providerRequest,
    providerResponse: intent.providerResponse,
    providerStatusCode: intent.providerStatusCode,
    outcomeCode: intent.outcomeCode,
    decidedByPrincipalId: intent.decidedByPrincipalId,
    decisionReason: intent.decisionReason,
    decidedAt: intent.decidedAt?.toISOString() ?? null,
    executedAt: intent.executedAt?.toISOString() ?? null,
    createdAt: intent.createdAt.toISOString(),
    updatedAt: intent.updatedAt.toISOString(),
  };
}

export function registerTicketWriteBackRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  app.get<{ Params: { id: string } }>(
    "/v1/source-connectors/:id/write-back",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      if (!UUID.safeParse(request.params.id).success) {
        return reply.code(404).send({ code: "SOURCE_CONNECTOR_NOT_FOUND" });
      }
      const connector = await readTicketWriteConnector(db, request.params.id);
      if (!connector) {
        return reply.code(404).send({ code: "SOURCE_CONNECTOR_NOT_FOUND" });
      }
      if (
        !(await requireWholeVaultAdmin(
          db,
          request,
          reply,
          connector.spaceId,
          connector.vaultId,
        ))
      ) {
        return;
      }
      return {
        connectorId: connector.id,
        provider: connector.provider,
        writeBack: connector.writeBack,
        enabled: connector.config?.enabled ?? false,
        mode: connector.config?.mode ?? null,
        writeCredentialRef: connector.config?.writeCredentialRef ?? null,
        authorizationScheme: connector.config?.authorizationScheme ?? null,
        workStateLabels: connector.config?.workStateLabels ?? null,
      };
    },
  );

  app.put<{ Params: { id: string } }>(
    "/v1/source-connectors/:id/write-back",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      if (!UUID.safeParse(request.params.id).success) {
        return reply.code(404).send({ code: "SOURCE_CONNECTOR_NOT_FOUND" });
      }
      const parsed = WriteBackBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_TICKET_WRITE_BACK",
          issues: parsed.error.issues,
        });
      }
      const connector = await readTicketWriteConnector(db, request.params.id);
      if (!connector) {
        return reply.code(404).send({ code: "SOURCE_CONNECTOR_NOT_FOUND" });
      }
      if (
        !(await requireWholeVaultAdmin(
          db,
          request,
          reply,
          connector.spaceId,
          connector.vaultId,
        ))
      ) {
        return;
      }
      const actor = actorOf(request)!;
      const github = connector.provider === "github";
      if (!github && parsed.data.workStateLabels) {
        return reply
          .code(422)
          .send({ code: "TICKET_WRITE_LABELS_GITHUB_ONLY" });
      }
      try {
        const result = await configureTicketWriteBack(db, {
          connectorId: connector.id,
          enabled: parsed.data.enabled,
          mode: parsed.data.mode,
          writeCredentialRef: parsed.data.writeCredentialRef,
          authorizationScheme:
            parsed.data.authorizationScheme ??
            (connector.provider === "jira"
              ? "BASIC"
              : github
                ? "BEARER"
                : "RAW"),
          // GitHub takes the default labels unless the operator names them.
          workStateLabels: github
            ? resolveGitHubWorkStateLabels(parsed.data.workStateLabels)
            : null,
          actorUserId: actor.id,
          actorPrincipalId: actor.principalId,
        });
        return {
          connectorId: connector.id,
          provider: connector.provider,
          writeBack: result.descriptor.writeBack,
          enabled: result.config.enabled,
          mode: result.config.mode,
          writeCredentialRef: result.config.writeCredentialRef,
          authorizationScheme: result.config.authorizationScheme,
          workStateLabels: result.config.workStateLabels,
        };
      } catch (error) {
        return errorReply(reply, error);
      }
    },
  );

  app.get(
    "/v1/ticket-write-back/policies",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const parsed = VaultQuery.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_TICKET_WRITE_POLICY_QUERY",
          issues: parsed.error.issues,
        });
      }
      const { spaceId, vaultId } = parsed.data;
      if (!(await requireWholeVaultAdmin(db, request, reply, spaceId, vaultId)))
        return;
      const rules = await listTicketWritePolicies(db, { spaceId, vaultId });
      return {
        spaceId,
        vaultId,
        // What applies to a principal without its own rule.
        vaultDefaults: Object.fromEntries(
          TICKET_WRITE_ACTIONS.map((action) => [
            action,
            resolveTicketWriteDecision(rules, action, null),
          ]),
        ),
        rules: rules.map((rule) => ({
          ...rule,
          updatedAt: rule.updatedAt.toISOString(),
        })),
      };
    },
  );

  app.put(
    "/v1/ticket-write-back/policies",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const parsed = PolicyBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_TICKET_WRITE_POLICY",
          issues: parsed.error.issues,
        });
      }
      const { spaceId, vaultId } = parsed.data;
      if (!(await requireWholeVaultAdmin(db, request, reply, spaceId, vaultId)))
        return;
      const actor = actorOf(request)!;
      try {
        assertTicketWritePolicyRule(parsed.data);
        return await upsertTicketWritePolicy(db, {
          ...parsed.data,
          actorUserId: actor.id,
          actorPrincipalId: actor.principalId,
        });
      } catch (error) {
        return errorReply(reply, error);
      }
    },
  );

  app.get(
    "/v1/ticket-write-back/intents",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const parsed = IntentQuery.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_TICKET_WRITE_INTENT_QUERY",
          issues: parsed.error.issues,
        });
      }
      const { spaceId, vaultId, status, limit } = parsed.data;
      if (!(await requireWholeVaultAdmin(db, request, reply, spaceId, vaultId)))
        return;
      const intents = await listTicketWriteIntents(db, {
        spaceId,
        vaultId,
        statuses: status,
        limit,
      });
      return { intents: intents.map(intentView) };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/v1/ticket-write-back/intents/:id",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      if (!UUID.safeParse(request.params.id).success) {
        return reply.code(404).send({ code: "TICKET_WRITE_INTENT_NOT_FOUND" });
      }
      const intent = await getTicketWriteIntent(db, request.params.id);
      if (!intent) {
        return reply.code(404).send({ code: "TICKET_WRITE_INTENT_NOT_FOUND" });
      }
      if (
        !(await requireWholeVaultAdmin(
          db,
          request,
          reply,
          intent.spaceId,
          intent.vaultId,
        ))
      ) {
        return;
      }
      return intentView(intent);
    },
  );

  app.post<{ Params: { id: string } }>(
    "/v1/ticket-write-back/intents/:id/decision",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      if (!UUID.safeParse(request.params.id).success) {
        return reply.code(404).send({ code: "TICKET_WRITE_INTENT_NOT_FOUND" });
      }
      const parsed = DecisionBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_TICKET_WRITE_DECISION",
          issues: parsed.error.issues,
        });
      }
      const actor = actorOf(request)!;
      // A write AKP proposes on behalf of an agent is approved by a person.
      if (actor.principalKind !== "HUMAN") {
        return reply
          .code(403)
          .send({ code: "TICKET_WRITE_APPROVER_NOT_HUMAN" });
      }
      const intent = await getTicketWriteIntent(db, request.params.id);
      if (!intent) {
        return reply.code(404).send({ code: "TICKET_WRITE_INTENT_NOT_FOUND" });
      }
      if (
        !(await requireWholeVaultAdmin(
          db,
          request,
          reply,
          intent.spaceId,
          intent.vaultId,
        ))
      ) {
        return;
      }
      try {
        const decided = await decideTicketWriteIntent(db, {
          intentId: intent.id,
          decision: parsed.data.decision,
          reason: parsed.data.reason,
          actorUserId: actor.id,
          actorPrincipalId: actor.principalId,
        });
        return intentView(decided);
      } catch (error) {
        return errorReply(reply, error);
      }
    },
  );
}
