import { createHash, randomBytes, randomInt } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  AGENT_PROCESS_ALLOWED_ACTIONS,
  CONNECTION_DEFAULT_DAYS,
  ConnectionError,
  DEFAULT_CONNECTION_ACTIONS,
  completeDeviceSignIn,
  decideDeviceSignIn,
  exchangeConnection,
  findActiveConnection,
  isAgentProcessAction,
  listConnectionBases,
  listConnections,
  listWorkspaceSessionsForParticipant,
  readDeviceSignIn,
  readSpaceAgentLifetime,
  revokeConnection,
  setSpaceAgentLifetime,
  startDeviceSignIn,
  type ConnectionRecord,
  type Postgres,
} from "@akp/postgres";
import {
  actorOf,
  audit,
  auditInSpaces,
  hasUnrestrictedPathAccess,
  membershipScopesForUser,
  type Actor,
} from "../auth.js";

/** How often a program asks whether its person has decided. */
const POLL_SECONDS = 3;
const TOKEN_PREFIX = "akpc_";
/** Letters that are not mistaken for one another when read aloud. */
const CODE_LETTERS = "BCDFGHJKLMNPQRSTVWXZ";

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
const Uuid = z.string().guid();
const Days = z.number().int().min(1).max(365);

const DeviceInput = z
  .object({
    clientName: z.string().trim().min(1).max(120),
    kind: z.enum(["AGENT", "PERSON"]).default("AGENT"),
  })
  .strict();
const DeviceCode = z
  .object({ deviceCode: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) })
  .strict();
const Exchange = z
  .object({ vaultId: Uuid, sessionId: Uuid.optional() })
  .strict();
const Decision = z
  .object({
    approve: z.boolean(),
    actions: z
      .array(z.string().refine(isAgentProcessAction))
      .min(1)
      .max(20)
      .optional(),
    vaultIds: z.array(Uuid).min(1).max(200).nullable().default(null),
    lifetimeDays: Days.default(CONNECTION_DEFAULT_DAYS),
  })
  .strict();

function userCode(): string {
  const letters = Array.from(
    { length: 8 },
    () => CODE_LETTERS[randomInt(CODE_LETTERS.length)],
  ).join("");
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

/** "bcdf ghjk" as a person types it is BCDF-GHJK. */
const normalizedUserCode = (value: string) => {
  const letters = value.toUpperCase().replace(/[^A-Z]/gu, "");
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
};

export function registerConnectionRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  function refused(reply: FastifyReply, error: unknown) {
    if (error instanceof ConnectionError)
      return reply.code(error.statusCode).send({ code: error.code });
    throw error;
  }

  /** The connection that signs a request; these routes know no other. */
  async function connectionOf(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<ConnectionRecord | null> {
    const bearer = /^Bearer (akpc_[A-Za-z0-9_-]{43})$/u.exec(
      request.headers.authorization ?? "",
    )?.[1];
    const connection = bearer
      ? await findActiveConnection(db, sha256(bearer))
      : null;
    if (!connection)
      await reply.code(401).send({ code: "CONNECTION_NOT_VALID" });
    return connection;
  }

  /** Only a person at the console approves or withdraws a connection. */
  async function atConsole(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<Actor | null> {
    const actor = actorOf(request);
    if (
      actor?.principalKind === "HUMAN" &&
      actor.authenticationKind === "WEB_SESSION"
    )
      return actor;
    await reply.code(403).send({ code: "WEB_SESSION_REQUIRED" });
    return null;
  }

  const described = (connection: ConnectionRecord) => ({
    id: connection.id,
    kind: connection.kind,
    clientName: connection.clientName,
    allowedActions: connection.allowedActions,
    vaultIds: connection.vaultIds,
    lifetimeDays: connection.lifetimeDays,
    createdAt: connection.createdAt,
    lastUsedAt: connection.lastUsedAt,
    expiresAt: connection.expiresAt,
    revokedAt: connection.revokedAt,
  });

  app.post("/v1/connections/device", async (request, reply) => {
    const input = DeviceInput.safeParse(request.body);
    if (!input.success)
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    const deviceCode = secret();
    const code = userCode();
    const expiresAt = await startDeviceSignIn(db, {
      deviceCodeHash: sha256(deviceCode),
      userCode: code,
      kind: input.data.kind,
      clientName: input.data.clientName,
      remoteAddress: request.ip,
    });
    return reply.code(201).send({
      deviceCode,
      userCode: code,
      /** Path of the console where the person writes the code. */
      verificationPath: "/conectar",
      /** The whole address, when the operator says which one it is. */
      verificationUrl: process.env.AKP_CONSOLE_URL
        ? `${process.env.AKP_CONSOLE_URL.replace(/\/+$/u, "")}/conectar`
        : null,
      expiresAt,
      intervalSeconds: POLL_SECONDS,
    });
  });

  app.post("/v1/connections/device/token", async (request, reply) => {
    const input = DeviceCode.safeParse(request.body);
    if (!input.success)
      return reply.code(410).send({ code: "DEVICE_SIGN_IN_EXPIRED" });
    const token = `${TOKEN_PREFIX}${secret()}`;
    try {
      const connection = await completeDeviceSignIn(db, {
        deviceCodeHash: sha256(input.data.deviceCode),
        tokenHash: sha256(token),
        personScopes: (userId) => membershipScopesForUser(db, userId),
      });
      await auditInSpaces(
        db,
        request,
        connection.userId,
        "connection.create",
        "connection",
        connection.id,
        { kind: connection.kind, clientName: connection.clientName },
      );
      return await reply
        .code(201)
        .send({ token, connection: described(connection) });
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.get("/v1/connections/self", async (request, reply) => {
    const connection = await connectionOf(request, reply);
    if (!connection) return;
    const person = await db.pool.query<{ email: string; display_name: string }>(
      "select email,display_name from users where id=$1",
      [connection.userId],
    );
    return {
      connection: described(connection),
      person: {
        id: connection.userId,
        email: person.rows[0]?.email ?? null,
        name: person.rows[0]?.display_name ?? null,
      },
      bases: await listConnectionBases(db, connection),
    };
  });

  // The sessions its person takes part in: it can join them (sessionId).
  app.get("/v1/connections/self/sessions", async (request, reply) => {
    const connection = await connectionOf(request, reply);
    if (!connection) return;
    const bases = await listConnectionBases(db, connection);
    const sessions = await listWorkspaceSessionsForParticipant(
      db,
      connection.userId,
      [...new Set(bases.map(({ spaceId }) => spaceId))],
      bases.map(({ id }) => id),
    );
    return {
      sessions: sessions
        .filter(({ state }) => state?.createdBy !== "connection")
        .map(({ id, purpose, vaultId, spaceId, workStatus, role }) => ({
          id,
          purpose,
          vaultId,
          spaceId,
          workStatus,
          role,
        })),
    };
  });

  app.delete("/v1/connections/self", async (request, reply) => {
    const connection = await connectionOf(request, reply);
    if (!connection) return;
    await revokeConnection(db, {
      connectionId: connection.id,
      userId: connection.userId,
    });
    await auditInSpaces(
      db,
      request,
      connection.userId,
      "connection.revoke",
      "connection",
      connection.id,
      { clientName: connection.clientName, by: "ITSELF" },
    );
    return { id: connection.id, revoked: true };
  });

  app.post("/v1/connections/token", async (request, reply) => {
    const connection = await connectionOf(request, reply);
    if (!connection) return;
    const input = Exchange.safeParse(request.body);
    if (!input.success)
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    const token = secret();
    try {
      const credential = await exchangeConnection(db, {
        connection,
        vaultId: input.data.vaultId,
        sessionId: input.data.sessionId,
        tokenHash: sha256(token),
        // Every request narrows these to what the person can do then.
        scopesFor: (spaceId, permissions) => ({
          spaces: [
            {
              spaceId,
              pathPrefix: null,
              permissions: permissions.filter((permission) =>
                AGENT_PERMISSIONS.has(permission),
              ),
            },
          ],
        }),
      });
      return await reply.code(201).send({ token, ...credential });
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.get("/v1/connections", async (request, reply) => {
    const actor = await atConsole(request, reply);
    if (!actor) return;
    return {
      connections: (await listConnections(db, actor.id)).map(described),
    };
  });

  app.delete<{ Params: { connectionId: string } }>(
    "/v1/connections/:connectionId",
    async (request, reply) => {
      const actor = await atConsole(request, reply);
      if (!actor) return;
      const { connectionId } = request.params;
      const revoked = Uuid.safeParse(connectionId).success
        ? await revokeConnection(db, { connectionId, userId: actor.id })
        : null;
      if (!revoked)
        return reply.code(404).send({ code: "CONNECTION_NOT_FOUND" });
      await auditInSpaces(
        db,
        request,
        actor.id,
        "connection.revoke",
        "connection",
        connectionId,
        { clientName: revoked.clientName, by: "OWNER" },
      );
      return { id: connectionId, revoked: true };
    },
  );

  app.get<{ Params: { userCode: string } }>(
    "/v1/connections/device/:userCode",
    async (request, reply) => {
      const actor = await atConsole(request, reply);
      if (!actor) return;
      const pending = await readDeviceSignIn(
        db,
        normalizedUserCode(request.params.userCode),
      );
      if (!pending)
        return reply.code(404).send({ code: "DEVICE_SIGN_IN_NOT_FOUND" });
      return {
        signIn: pending,
        actions: AGENT_PROCESS_ALLOWED_ACTIONS,
        defaultActions: DEFAULT_CONNECTION_ACTIONS,
        defaultDays: CONNECTION_DEFAULT_DAYS,
      };
    },
  );

  app.post<{ Params: { userCode: string } }>(
    "/v1/connections/device/:userCode/decision",
    async (request, reply) => {
      const actor = await atConsole(request, reply);
      if (!actor) return;
      const input = Decision.safeParse(request.body);
      if (!input.success)
        return reply.code(400).send({ code: "INVALID_REQUEST" });
      try {
        await decideDeviceSignIn(db, {
          userCode: normalizedUserCode(request.params.userCode),
          userId: actor.id,
          approved: input.data.approve,
          allowedActions: input.data.actions ?? DEFAULT_CONNECTION_ACTIONS,
          vaultIds: input.data.vaultIds,
          lifetimeDays: input.data.lifetimeDays,
        });
        return { approved: input.data.approve };
      } catch (error) {
        return refused(reply, error);
      }
    },
  );

  app.get<{ Params: { spaceId: string } }>(
    "/v1/spaces/:spaceId/agent-lifetime",
    async (request, reply) => {
      const actor = actorOf(request);
      const { spaceId } = request.params;
      if (!actor?.spaceIds.includes(spaceId))
        return reply.code(404).send({ code: "SPACE_NOT_FOUND" });
      return { days: await readSpaceAgentLifetime(db, spaceId) };
    },
  );

  app.put<{ Params: { spaceId: string } }>(
    "/v1/spaces/:spaceId/agent-lifetime",
    async (request, reply) => {
      const actor = await atConsole(request, reply);
      if (!actor) return;
      const { spaceId } = request.params;
      if (!hasUnrestrictedPathAccess(actor, spaceId, "admin"))
        return reply.code(404).send({ code: "SPACE_NOT_FOUND" });
      const input = z.object({ days: Days }).strict().safeParse(request.body);
      if (!input.success)
        return reply.code(400).send({ code: "AGENT_LIFETIME_INVALID" });
      await setSpaceAgentLifetime(db, { spaceId, days: input.data.days });
      await audit(
        db,
        request,
        "space.agent_lifetime",
        "space",
        spaceId,
        { days: input.data.days },
        spaceId,
      );
      return { days: input.data.days };
    },
  );
}

/** What an agent may ever hold; administration and curation stay with people. */
const AGENT_PERMISSIONS: ReadonlySet<string> = new Set([
  "knowledge:read",
  "knowledge:propose",
  "knowledge:review",
  "source:read",
  "source:write",
]);
