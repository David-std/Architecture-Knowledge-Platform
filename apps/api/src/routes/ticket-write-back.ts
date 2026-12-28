import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  GITHUB_MERGE_METHODS,
  GITHUB_WORK_STATE_LABEL_PATTERN,
  REQUESTED_TICKET_ACTIONS,
  TICKET_WRITE_PLANNING_RULES,
  TICKET_WRITE_ACTIONS,
  TICKET_WRITE_INTENT_STATUSES,
  TicketWritePolicyError,
  parseTicketActionParameters,
  resolveGitHubWorkStateLabels,
  resolveTicketActionSettings,
  ticketActionSupported,
  type TicketWriteProvider,
} from "@akp/contracts";
import {
  configureTicketWriteBack,
  decideTicketWriteIntent,
  getTicketWriteIntent,
  listTicketWriteIntents,
  listToolConnections,
  readTicketWriteConnector,
  refusedConnectorCredentials,
  requestTicketAction,
  resolveAuthorizedVaultScope,
  type Postgres,
  type TicketWriteIntentRecord,
} from "@akp/postgres";
import {
  actorOf,
  hasUnrestrictedPathAccess,
  requirePermission,
  requirePrincipalAction,
} from "../auth.js";
import { authorizedSession } from "./sessions.js";

/**
 * Governed ticket write-back. Operator routes need admin permission over the
 * whole vault; deciding an intent additionally needs a human principal, so
 * an agent never approves a write held for approval (the team policy may
 * instead ALLOW an action). A session participant (an agent principal with
 * `tickets:write`, or a person who may propose) requests the actions that
 * have no coordination record (create an issue; on GitHub request
 * reviewers, merge or close a pull request); the team policy decides each.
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
    // Requested actions: issue-creation targets, Jira issue type, GitHub
    // merge method.
    actionSettings: z
      .object({
        createIssueTargets: z
          .array(z.string().min(1).max(160))
          .max(50)
          .optional(),
        jiraIssueType: z.string().min(1).max(60).optional(),
        mergeMethod: z.enum(GITHUB_MERGE_METHODS).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const NOTHING_CONNECTED = {
  code: "TICKET_WRITE_CONNECTOR_NOT_ENABLED",
  detail:
    "No tool of this base may write tickets. Whoever administers the base connects Jira, Linear or GitHub in Administrar → Conexiones and lets it write.",
  connections: [],
};

const TicketActionBody = z
  .object({
    connectorId: UUID.optional(),
    action: z.enum(REQUESTED_TICKET_ACTIONS),
    externalRefId: UUID.optional(),
    target: z.string().min(1).max(160).optional(),
    title: z.string().max(400).optional(),
    body: z.string().max(12000).optional(),
    reviewers: z.array(z.string().max(39)).max(15).optional(),
    expectedHeadSha: z.string().max(40).optional(),
  })
  .strict();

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
      scope.accessByVault[vaultId]?.pathPrefix === null &&
      // The person may, but their token may be for other spaces.
      hasUnrestrictedPathAccess(actor, spaceId, "admin")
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
    actionParameters: intent.actionParameters,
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
        actionSettings: connector.config?.actionSettings ?? null,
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
      const refused = await refusedConnectorCredentials(db, connector.spaceId, [
        parsed.data.writeCredentialRef,
      ]);
      if (refused.length)
        return reply
          .code(403)
          .send({ code: "CONNECTOR_CREDENTIAL_NOT_ALLOWED", refused });
      const actor = actorOf(request)!;
      const github = connector.provider === "github";
      if (!github && parsed.data.workStateLabels) {
        return reply
          .code(422)
          .send({ code: "TICKET_WRITE_LABELS_GITHUB_ONLY" });
      }
      try {
        const actionSettings = resolveTicketActionSettings(
          connector.provider as TicketWriteProvider,
          parsed.data.actionSettings ?? connector.config?.actionSettings,
        );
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
          actionSettings,
          supportedActions: TICKET_WRITE_ACTIONS.filter((action) =>
            ticketActionSupported(action, connector.provider),
          ),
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
          actionSettings: result.config.actionSettings,
        };
      } catch (error) {
        return errorReply(reply, error);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    "/v1/sessions/:id/ticket-actions",
    {
      preHandler: [
        requirePermission("knowledge:read"),
        requirePrincipalAction("tickets:write"),
      ],
    },
    async (request, reply) => {
      const parsed = TicketActionBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_TICKET_ACTION",
          issues: parsed.error.issues,
        });
      }
      const keyHeader = request.headers["idempotency-key"];
      const clientKey = Array.isArray(keyHeader) ? keyHeader[0] : keyHeader;
      if (!clientKey) {
        return reply.code(400).send({ code: "IDEMPOTENCY_KEY_REQUIRED" });
      }
      const session = await authorizedSession(
        db,
        request,
        reply,
        request.params.id,
      );
      if (!session) return;
      const actor = actorOf(request)!;
      // A person requests with propose permission; an agent needs the
      // `tickets:write` action its owner issued (checked above).
      if (
        actor.principalKind !== "AGENT_PROCESS" &&
        !hasUnrestrictedPathAccess(actor, session.spaceId, "knowledge:propose")
      ) {
        return reply
          .code(403)
          .send({ code: "PERMISSION_DENIED", permission: "knowledge:propose" });
      }
      const body = parsed.data;
      // Whoever asks is told where it can: an agent may not read connections.
      const connections = (
        await listToolConnections(db, { vaultIds: [session.vaultId] })
      )
        .filter(({ active, writing }) => active && writing?.enabled)
        .map(({ id, provider, writing }) => ({
          connectorId: id,
          provider,
          targets: writing!.targets,
        }));
      const connectorId =
        body.connectorId ??
        (connections.length === 1 ? connections[0]!.connectorId : null);
      if (!connectorId)
        return connections.length
          ? reply.code(422).send({
              code: "TICKET_WRITE_CONNECTOR_REQUIRED",
              detail:
                "Several tools are connected: say which with connectorId.",
              connections,
            })
          : reply.code(404).send(NOTHING_CONNECTED);
      let parameters: Record<string, unknown>;
      try {
        parameters = parseTicketActionParameters(body.action, {
          title: body.title,
          body: body.body,
          reviewers: body.reviewers,
          expectedHeadSha: body.expectedHeadSha,
        });
      } catch (error) {
        return errorReply(reply, error);
      }
      try {
        const { intent, replayed } = await requestTicketAction(
          db,
          {
            sessionId: session.id,
            connectorId,
            action: body.action,
            externalRefId: body.externalRefId ?? null,
            target: body.target ?? null,
            parameters,
            clientKey,
            actorUserId: actor.id,
            actorPrincipalId: actor.principalId,
            agentPrincipalId:
              actor.principalKind === "AGENT_PROCESS"
                ? actor.principalId
                : null,
          },
          TICKET_WRITE_PLANNING_RULES,
        );
        return reply.code(replayed ? 200 : 201).send({
          ...intentView(intent),
          replayed,
        });
      } catch (error) {
        const { code } = error as { code?: unknown };
        if (code === "TICKET_WRITE_CONNECTOR_NOT_ENABLED")
          return reply.code(404).send(
            connections.length
              ? {
                  code,
                  detail: "That connection cannot write. These can.",
                  connections,
                }
              : NOTHING_CONNECTED,
          );
        if (code === "TICKET_CREATE_TARGET_NOT_ALLOWED")
          return reply.code(422).send({
            code,
            detail: "Tickets are created in one of these targets, by its id.",
            connections,
          });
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
      // A write the team policy held for approval is decided by a person.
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
