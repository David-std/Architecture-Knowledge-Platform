import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  TICKET_WRITE_ACTIONS,
  TicketWritePolicyError,
  resolveGitHubWorkStateLabels,
  resolveTicketActionSettings,
  ticketActionSupported,
} from "@akp/contracts";
import {
  configureTicketWriteBack,
  credentialStoreAvailable,
  disconnectTool,
  forgetUnusedCredentials,
  listToolConnections,
  readTicketWriteConnector,
  registerSourceConnector,
  resolveAuthorizedVaultScope,
  saveProviderCredential,
  updateToolConnection,
  withStoredCredentials,
  type ToolProvider,
  type Postgres,
  type ToolConnection,
} from "@akp/postgres";
import {
  actorOf,
  audit,
  hasUnrestrictedPathAccess,
  requirePermission,
} from "../auth.js";
import {
  jiraSite,
  readToolAccount,
  storedSecret,
  ToolAccountError,
  type ToolAccess,
  type ToolAccount,
} from "../tool-accounts.js";
import { providerDescriptor } from "./source-connectors.js";

const UUID = z.string().guid();
const Token = z
  .string()
  .trim()
  .min(8)
  .max(4_000)
  .regex(/^[\x21-\x7e]+$/u);
const Access = {
  token: Token,
  email: z.string().trim().email().max(320).optional(),
  site: z.string().trim().min(1).max(300).optional(),
};
const Places = z.array(z.string().trim().min(1).max(200)).max(50);
const Check = z
  .object({
    spaceId: UUID,
    vaultId: UUID,
    provider: z.enum(["jira", "linear", "github"]),
    ...Access,
  })
  .strict();
const Connect = Check.extend({ places: Places }).strict();
const Update = z
  .object({
    ...Access,
    token: Token.optional(),
    places: Places.optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0);
const Writing = z
  .object({
    ...Access,
    token: Token.optional(),
    enabled: z.boolean(),
    mode: z.enum(["DRY_RUN", "LIVE"]).default("LIVE"),
  })
  .strict();

const JIRA_KEY = /^[A-Z][A-Z0-9_]{1,99}$/u;
const GITHUB_REPOSITORY =
  /^[a-z0-9](?:[a-z0-9-]{0,38})\/(?!\.{1,2}$)[a-z0-9._-]{1,100}$/u;

/** How the connector of each tool is told what to read. */
function placesConfig(
  provider: ToolProvider,
  places: readonly string[],
): Record<string, unknown> | null {
  if (provider === "github") {
    const repositories = [...new Set(places.map((one) => one.toLowerCase()))];
    return repositories.length &&
      repositories.every((one) => GITHUB_REPOSITORY.test(one))
      ? { repositories }
      : null;
  }
  if (provider === "jira") {
    if (!places.every((one) => JIRA_KEY.test(one))) return null;
    return places.length
      ? { jql: `project in (${places.map((one) => `"${one}"`).join(",")})` }
      : {};
  }
  return places.every((one) => UUID.safeParse(one).success)
    ? { teams: [...places] }
    : null;
}

/** What is read now, as it was chosen. */
function placesOf({ provider, config }: ToolConnection): string[] {
  const strings = (value: unknown) =>
    Array.isArray(value)
      ? value.filter((one): one is string => typeof one === "string")
      : [];
  if (provider === "github") return strings(config.repositories);
  if (provider === "linear") return strings(config.teams);
  return [...String(config.jql ?? "").matchAll(/"([A-Z][A-Z0-9_]*)"/gu)].map(
    ([, key]) => key!,
  );
}

const shown = (connection: ToolConnection) => ({
  id: connection.id,
  vaultId: connection.vaultId,
  provider: connection.provider,
  active: connection.active,
  connected: connection.connected,
  account: connection.account,
  site:
    typeof connection.config.baseUrl === "string"
      ? new URL(connection.config.baseUrl).hostname
      : null,
  places: placesOf(connection),
  health: connection.health,
  lastSuccessAt: connection.lastSuccessAt,
  lastErrorCode: connection.lastErrorCode,
  objects: connection.objects,
  writing: connection.writing,
});

/**
 * Jira, Linear and GitHub, connected by whoever runs a base from the console:
 * the token is checked with its tool, kept encrypted and never shown again.
 */
export function registerToolConnectionRoutes(
  app: FastifyInstance,
  db: Postgres,
  fetchImpl: typeof fetch = fetch,
): void {
  /** Only a person who runs the whole base; a token in hand is theirs. */
  async function administrator(
    request: FastifyRequest,
    reply: FastifyReply,
    spaceId: string,
    vaultId: string,
  ): Promise<{ id: string; principalId: string | null } | null> {
    const actor = actorOf(request)!;
    const scope = await resolveAuthorizedVaultScope(db, {
      userId: actor.id,
      spaceId,
      permission: "admin",
      vaultId,
      vaultIds: [vaultId],
      federated: false,
    }).catch(() => null);
    if (
      actor.principalKind === "AGENT_PROCESS" ||
      scope?.accessByVault[vaultId]?.pathPrefix !== null ||
      // The person may, but their token may be for other spaces.
      !hasUnrestrictedPathAccess(actor, spaceId, "admin")
    ) {
      await reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      return null;
    }
    return { id: actor.id, principalId: actor.principalId ?? null };
  }

  async function account(
    reply: FastifyReply,
    access: ToolAccess,
  ): Promise<ToolAccount | null> {
    try {
      if (access.provider === "jira" && !access.email)
        throw new ToolAccountError("TOOL_TOKEN_REFUSED");
      return await readToolAccount(access, fetchImpl);
    } catch (error) {
      if (!(error instanceof ToolAccountError)) throw error;
      await reply.code(422).send({ code: error.code });
      return null;
    }
  }

  async function connectionOf(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ) {
    const [connection] = UUID.safeParse(request.params.id).success
      ? await db.pool
          .query<{ vault_id: string }>(
            "select vault_id from source_connector_registrations where id=$1",
            [request.params.id],
          )
          .then(({ rows }) =>
            rows[0]
              ? listToolConnections(db, {
                  vaultIds: [rows[0].vault_id],
                  id: request.params.id,
                })
              : [],
          )
      : [];
    if (!connection) {
      await reply.code(404).send({ code: "TOOL_CONNECTION_NOT_FOUND" });
      return null;
    }
    const person = await administrator(
      request,
      reply,
      connection.spaceId,
      connection.vaultId,
    );
    return person ? { connection, person } : null;
  }

  const invalid = (reply: FastifyReply, error: z.ZodError) =>
    // Which field was wrong, never what it held: it may be a token.
    reply.code(400).send({
      code: "INVALID_REQUEST",
      issues: error.issues.map(({ path, code }) => ({ path, code })),
    });
  const admin = { preHandler: requirePermission("admin") };

  app.get<{ Querystring: { spaceId?: string; vaultId?: string } }>(
    "/v1/tool-connections",
    admin,
    async (request, reply) => {
      const { spaceId = "", vaultId = "" } = request.query;
      if (!UUID.safeParse(spaceId).success || !UUID.safeParse(vaultId).success)
        return reply.code(400).send({ code: "VAULT_SCOPE_REQUIRED" });
      if (!(await administrator(request, reply, spaceId, vaultId)))
        return reply;
      return {
        available: credentialStoreAvailable(),
        connections: (
          await listToolConnections(db, { vaultIds: [vaultId] })
        ).map(shown),
      };
    },
  );

  app.post("/v1/tool-connections/check", admin, async (request, reply) => {
    const input = Check.safeParse(request.body);
    if (!input.success) return invalid(reply, input.error);
    const { spaceId, vaultId } = input.data;
    if (!(await administrator(request, reply, spaceId, vaultId))) return reply;
    return (await account(reply, input.data)) ?? reply;
  });

  app.post("/v1/tool-connections", admin, async (request, reply) => {
    const input = Connect.safeParse(request.body);
    if (!input.success) return invalid(reply, input.error);
    const { spaceId, vaultId, provider, places } = input.data;
    const person = await administrator(request, reply, spaceId, vaultId);
    if (!person) return reply;
    if (!credentialStoreAvailable())
      return reply.code(503).send({ code: "CREDENTIAL_STORE_UNAVAILABLE" });
    const read = placesConfig(provider, places);
    if (!read) return reply.code(422).send({ code: "TOOL_PLACES_INVALID" });
    const found = await account(reply, input.data);
    if (!found) return reply;
    const taken = new Set(
      (await listToolConnections(db, { vaultIds: [vaultId] })).map(
        ({ key }) => key,
      ),
    );
    let key: string = provider;
    for (let number = 2; taken.has(key); number += 1)
      key = `${provider}-${number}`;
    const credentialRef = await saveProviderCredential(db.pool, {
      spaceId,
      provider,
      secret: storedSecret(input.data),
      account: found.account || provider,
      userId: person.id,
    });
    const connector = await registerSourceConnector(db, {
      spaceId,
      vaultId,
      connectorKey: key,
      sourceSystem: provider,
      publicKeyPem: null,
      connectorMode: "PROVIDER_PULL",
      credentialRef,
      providerConfig: {
        ...read,
        ...(provider === "jira" ? { baseUrl: jiraSite(input.data.site!) } : {}),
        authorizationScheme:
          provider === "jira"
            ? "BASIC"
            : provider === "github"
              ? "BEARER"
              : "RAW",
      },
      descriptor: providerDescriptor(provider, { webhook: false }),
      createdByUserId: person.id,
      createdByPrincipalId: person.principalId,
    });
    const id = String(connector.id);
    await audit(
      db,
      request,
      "tool_connection.connect",
      "source_connector",
      id,
      { vaultId, provider, account: found.account, places: places.length },
      spaceId,
    );
    const [saved] = await listToolConnections(db, { vaultIds: [vaultId], id });
    return reply.code(201).send(shown(saved!));
  });

  app.put<{ Params: { id: string } }>(
    "/v1/tool-connections/:id",
    admin,
    async (request, reply) => {
      const input = Update.safeParse(request.body);
      if (!input.success) return invalid(reply, input.error);
      const reached = await connectionOf(request, reply);
      if (!reached) return reply;
      const { connection, person } = reached;
      const { provider, spaceId, vaultId, id } = connection;
      const { token, email, site, places, active } = input.data;
      if (!token && !connection.connected)
        return reply.code(422).send({ code: "TOOL_TOKEN_REQUIRED" });
      const read = places ? placesConfig(provider, places) : undefined;
      if (read === null)
        return reply.code(422).send({ code: "TOOL_PLACES_INVALID" });
      const access = token
        ? {
            provider,
            token,
            email,
            site: site ?? String(connection.config.baseUrl ?? ""),
          }
        : null;
      if (access && !credentialStoreAvailable())
        return reply.code(503).send({ code: "CREDENTIAL_STORE_UNAVAILABLE" });
      const found = access ? await account(reply, access) : null;
      if (access && !found) return reply;
      const {
        repositories: _repositories,
        jql: _jql,
        teams: _teams,
        ...kept
      } = connection.config;
      await updateToolConnection(db, {
        id,
        spaceId,
        provider,
        userId: person.id,
        ...(access && found
          ? {
              credential: {
                secret: storedSecret(access),
                account: found.account || provider,
              },
            }
          : {}),
        ...(read || (access && provider === "jira")
          ? {
              config: {
                ...(read ? { ...kept, ...read } : connection.config),
                ...(access && provider === "jira"
                  ? { baseUrl: jiraSite(access.site) }
                  : {}),
              },
            }
          : {}),
        ...(active !== undefined || access ? { active: active ?? true } : {}),
      });
      await audit(
        db,
        request,
        "tool_connection.change",
        "source_connector",
        id,
        {
          vaultId,
          provider,
          ...(found ? { account: found.account } : {}),
          ...(places ? { places: places.length } : {}),
          ...(active === undefined ? {} : { active }),
        },
        spaceId,
      );
      const [saved] = await listToolConnections(db, {
        vaultIds: [vaultId],
        id,
      });
      return shown(saved!);
    },
  );

  app.put<{ Params: { id: string } }>(
    "/v1/tool-connections/:id/writing",
    admin,
    async (request, reply) => {
      const input = Writing.safeParse(request.body);
      if (!input.success) return invalid(reply, input.error);
      const reached = await connectionOf(request, reply);
      if (!reached) return reply;
      const { connection, person } = reached;
      const { provider, spaceId, vaultId, id } = connection;
      const before = await readTicketWriteConnector(db, id);
      const { enabled, mode } = input.data;
      let { token, email } = input.data;
      // Without a token it writes with the one it already has. Asked again
      // where it reaches, for one that was allowed before that was kept.
      if (!token && enabled) {
        const { rows } = await db.pool.query<{ credential_ref: string }>(
          "select credential_ref from source_connector_registrations where id=$1",
          [id],
        );
        const reference =
          before?.config?.writeCredentialRef || rows[0]!.credential_ref;
        const known = await withStoredCredentials(db, spaceId, [reference]);
        const secret = known[reference] ?? "";
        const cut = provider === "jira" ? secret.indexOf(":") : -1;
        if (
          secret &&
          (!before?.config || !connection.writing?.targets.length)
        ) {
          token = secret.slice(cut + 1);
          email = cut > 0 ? secret.slice(0, cut) : undefined;
        }
      }
      if (!token && !before?.config)
        return reply.code(422).send({ code: "TOOL_TOKEN_REQUIRED" });
      let writeCredentialRef = before?.config?.writeCredentialRef ?? "";
      let writer: string | null = connection.writing?.account ?? null;
      let places: ToolAccount["places"] | null = null;
      if (token) {
        if (!credentialStoreAvailable())
          return reply.code(503).send({ code: "CREDENTIAL_STORE_UNAVAILABLE" });
        const access = {
          provider,
          token,
          email,
          site: String(connection.config.baseUrl ?? ""),
        };
        // It may be the token that reads: it is kept apart all the same, so
        // that writing can be taken away without losing the connection.
        const found = await account(reply, access);
        if (!found) return reply;
        writer = found.account;
        // Tickets are created where they are read, or anywhere the account
        // reaches when everything is read.
        const read = placesOf(connection);
        places = found.places
          .filter(({ id: place }) => !read.length || read.includes(place))
          .slice(0, 50);
        writeCredentialRef = await saveProviderCredential(db.pool, {
          spaceId,
          provider,
          secret: storedSecret(access),
          account: found.account || provider,
          userId: person.id,
        });
      }
      try {
        await configureTicketWriteBack(db, {
          connectorId: id,
          enabled,
          mode,
          writeCredentialRef,
          authorizationScheme:
            provider === "jira"
              ? "BASIC"
              : provider === "github"
                ? "BEARER"
                : "RAW",
          workStateLabels:
            provider === "github"
              ? (before?.config?.workStateLabels ??
                resolveGitHubWorkStateLabels(undefined))
              : null,
          actionSettings: resolveTicketActionSettings(provider, {
            ...before?.config?.actionSettings,
            ...(places && provider !== "github"
              ? {
                  createIssueTargets: places.map((place) => place.id),
                  createIssueTargetNames: Object.fromEntries(
                    places.map((place) => [place.id, place.name]),
                  ),
                }
              : {}),
          }),
          supportedActions: TICKET_WRITE_ACTIONS.filter((action) =>
            ticketActionSupported(action, provider),
          ),
          actorUserId: person.id,
          actorPrincipalId: person.principalId,
        });
      } catch (error) {
        if (error instanceof TicketWritePolicyError)
          return reply.code(422).send({ code: error.message });
        throw error;
      } finally {
        await forgetUnusedCredentials(db.pool, spaceId);
      }
      await audit(
        db,
        request,
        "tool_connection.writing",
        "source_connector",
        id,
        { vaultId, provider, enabled, mode, account: writer },
        spaceId,
      );
      const [saved] = await listToolConnections(db, {
        vaultIds: [vaultId],
        id,
      });
      return shown(saved!);
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/v1/tool-connections/:id",
    admin,
    async (request, reply) => {
      const reached = await connectionOf(request, reply);
      if (!reached) return reply;
      const { provider, spaceId, vaultId, id } = reached.connection;
      await disconnectTool(db, { id, spaceId });
      await audit(
        db,
        request,
        "tool_connection.disconnect",
        "source_connector",
        id,
        { vaultId, provider },
        spaceId,
      );
      return { id, connected: false };
    },
  );
}
