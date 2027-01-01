import { wantedVault } from "../wanted-vault.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  getOpenTelemetryStatus,
  providerActivationSnapshot,
} from "@akp/observability";
import {
  readExtractionProviderActivation,
  readAgentProcessCredential,
  readApiTokenScopes,
  countGraphs,
  readGraphElement,
  readWholeGraph,
  type ElementSource,
  readOperatorHealthRecords,
  readFailingModels,
  readVaultServices,
  vaultServiceFails,
  readWorkerPresence,
  readOperatorJob,
  readOperatorJobEvents,
  readOperatorSource,
  readOperatorSourceLineage,
  readOperatorTeamRecords,
  removeVaultMember,
  setVaultMemberAccess,
  readOperatorWorkspaceRecords,
  resolveAuthorizedVaultScope,
  revokeApiToken,
  readVaultSpaceId,
  revokeAgentProcessPrincipalInVaultScope,
  type Postgres,
  type VaultMemberAccessChange,
} from "@akp/postgres";
import {
  actorOf,
  audit,
  requirePermission,
  unrestrictedSpaceIdsForPermission,
  type Actor,
  type Permission,
} from "../auth.js";

const ABSOLUTE_OPERATIONAL_PATH =
  /(?:[A-Za-z]:[\\/]|\\\\|file:\/\/|\/(?:Users|home|tmp|var)\/)[^\s"']+/g;
const SENSITIVE_OPERATIONAL_KEY =
  /^(?:source(?:uri|_uri|path|_path)|local(?:path|_path)|absolute(?:path|_path)|repository(?:path|_path)|canonical(?:path|_path)|object(?:key|_key)|endpoint|host|password|secret|token|credential|api[_-]?key|access[_-]?token|refresh[_-]?token)$/i;

function sanitizeOperationalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeOperationalValue);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    return value.replaceAll(ABSOLUTE_OPERATIONAL_PATH, "[REDACTED_PATH]");
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !SENSITIVE_OPERATIONAL_KEY.test(key))
      .map(([key, entry]) => [key, sanitizeOperationalValue(entry)]),
  );
}

const elementId = (source: ElementSource, id: string) =>
  `${source.toLowerCase()}:${id}`;

interface OperatorScope {
  spaces: string[];
  vaultIds: string[];
}

interface TeamCredentialScope {
  spaceId: string;
  pathPrefix: string | null;
  permissions: string[];
}

/** Roles an administrator may give a member on a vault from the team page. */
const TEAM_ASSIGNABLE_VAULT_ROLES = new Set([
  "VIEWER",
  "CONTRIBUTOR",
  "CURATOR",
  "REVIEWER",
  "ARCHITECT",
  "ADMIN",
]);

function memberAccessResponse(change: VaultMemberAccessChange) {
  return {
    userId: change.userId,
    vaultId: change.vaultId,
    role: change.role,
    enabled: change.enabled,
    permissions: change.permissions,
    revokedAgents: change.revokedAgents.map((agent) => ({
      id: agent.id,
      displayName: agent.displayName,
      state: agent.state,
      revokedAt: agent.revokedAt,
    })),
  };
}

const OPERATOR_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function teamCredentialScopes(value: unknown): TeamCredentialScope[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const spaces = (value as Record<string, unknown>).spaces;
  if (!Array.isArray(spaces)) return [];
  return spaces.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const record = entry as Record<string, unknown>;
    if (typeof record.spaceId !== "string") return [];
    const pathPrefix =
      record.pathPrefix === null
        ? null
        : typeof record.pathPrefix === "string"
          ? record.pathPrefix
          : null;
    const permissions = Array.isArray(record.permissions)
      ? record.permissions.filter(
          (permission): permission is string => typeof permission === "string",
        )
      : [];
    return [{ spaceId: record.spaceId, pathPrefix, permissions }];
  });
}

async function operatorScope(
  db: Postgres,
  actor: Actor | null | undefined,
  permission: Permission,
): Promise<OperatorScope> {
  if (!actor) return { spaces: [], vaultIds: [] };
  const spaces = unrestrictedSpaceIdsForPermission(actor, permission);
  const vaultIds = new Set<string>();
  for (const spaceId of spaces) {
    try {
      const scope = await resolveAuthorizedVaultScope(db, {
        userId: actor.id,
        spaceId,
        permission,
        federated: true,
      });
      for (const vaultId of scope.vaultIds) {
        if (scope.accessByVault[vaultId]?.pathPrefix === null) {
          vaultIds.add(vaultId);
        }
      }
    } catch {
      // Private or prefix-scoped vaults remain invisible to pathless operator projections.
    }
  }
  return { spaces, vaultIds: [...vaultIds] };
}

async function probeJson(
  url: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number | null; body: unknown | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { ok: response.ok, status: response.status, body };
  } catch {
    return { ok: false, status: null, body: null };
  } finally {
    clearTimeout(timer);
  }
}

export function registerOperatorRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  app.get(
    "/v1/operator/me",
    { preHandler: requirePermission("knowledge:read") },
    async (request) => {
      const actor = actorOf(request);
      return {
        actor: actor
          ? {
              id: actor.id,
              email: actor.email,
              roles: actor.roles,
              authenticationKind: actor.authenticationKind,
              memberships: actor.memberships.map((membership) => ({
                spaceId: membership.spaceId,
                role: membership.role,
                pathPrefix: membership.pathPrefix,
                permissions: membership.permissions ?? [],
              })),
            }
          : null,
      };
    },
  );

  app.get(
    "/v1/operator/team",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const scope = await operatorScope(db, actorOf(request), "admin");
      if (!scope.spaces.length) {
        return reply.code(403).send({ code: "SPACE_SCOPE_DENIED" });
      }
      const {
        spaces,
        vaults,
        memberships,
        vaultMemberships,
        principals,
        apiTokens,
        credentials,
      } = await readOperatorTeamRecords(db, scope);

      const authorizedSpaces = new Set(scope.spaces);
      const apiCredentials = apiTokens.flatMap((row) => {
        const declared = teamCredentialScopes(row.scopes);
        const visible = declared.filter((entry) =>
          authorizedSpaces.has(entry.spaceId),
        );
        if (!visible.length) return [];
        const revocable =
          declared.length > 0 &&
          declared.every((entry) => authorizedSpaces.has(entry.spaceId));
        return [
          {
            id: row.id,
            kind: "API_TOKEN",
            userId: row.user_id,
            email: row.email,
            displayName: row.display_name,
            label: row.label,
            scopes: visible,
            expiresAt: row.expires_at,
            revokedAt: row.revoked_at,
            createdAt: row.created_at,
            revocable,
            crossScope: !revocable,
          },
        ];
      });
      const principalCredentials = credentials.map((row) => {
        const declared = teamCredentialScopes(row.scopes);
        const visible = declared.filter((entry) =>
          authorizedSpaces.has(entry.spaceId),
        );
        const revocable =
          row.principal_kind === "AGENT_PROCESS" &&
          scope.vaultIds.includes(String(row.vault_id)) &&
          declared.length > 0 &&
          declared.every((entry) => authorizedSpaces.has(entry.spaceId));
        return {
          id: row.id,
          kind: "PRINCIPAL_CREDENTIAL",
          principalId: row.principal_id,
          principalKind: row.principal_kind,
          principalName: row.principal_name,
          principalState: row.principal_state,
          ownerUserId: row.owner_user_id,
          ownerEmail: row.owner_email,
          ownerDisplayName: row.owner_display_name,
          vaultId: row.vault_id,
          sessionId: row.session_id,
          label: row.label,
          scopes: visible,
          allowedActions: row.allowed_actions,
          policyRevision: row.policy_revision,
          expiresAt: row.expires_at,
          revokedAt: row.revoked_at,
          createdAt: row.created_at,
          revocable,
          crossScope: !revocable,
        };
      });

      return sanitizeOperationalValue({
        generatedAt: new Date().toISOString(),
        scope,
        spaces: spaces,
        vaults: vaults,
        memberships: memberships,
        vaultMemberships: vaultMemberships,
        principals: principals,
        apiCredentials,
        principalCredentials,
      });
    },
  );

  app.post<{
    Params: { id: string };
    Body: { kind?: string };
  }>(
    "/v1/operator/team/credentials/:id/revoke",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const credentialId = request.params.id;
      if (!OPERATOR_UUID_PATTERN.test(credentialId)) {
        return reply.code(404).send({ code: "CREDENTIAL_NOT_FOUND" });
      }
      const kind = request.body?.kind?.trim().toUpperCase();
      if (!["API_TOKEN", "PRINCIPAL_CREDENTIAL"].includes(kind ?? "")) {
        return reply.code(400).send({ code: "INVALID_CREDENTIAL_KIND" });
      }
      const scope = await operatorScope(db, actorOf(request), "admin");
      if (!scope.spaces.length) {
        return reply.code(403).send({ code: "SPACE_SCOPE_DENIED" });
      }
      if (kind === "API_TOKEN") {
        const row = await readApiTokenScopes(db, credentialId);
        if (!row) return reply.code(404).send({ code: "CREDENTIAL_NOT_FOUND" });
        const declared = teamCredentialScopes(row.scopes);
        const declaredSpaceIds = [
          ...new Set(declared.map((entry) => entry.spaceId)),
        ];
        if (
          !declaredSpaceIds.length ||
          !declaredSpaceIds.some((spaceId) => scope.spaces.includes(spaceId))
        ) {
          return reply.code(404).send({ code: "CREDENTIAL_NOT_FOUND" });
        }
        if (
          declaredSpaceIds.some((spaceId) => !scope.spaces.includes(spaceId))
        ) {
          return reply
            .code(409)
            .send({ code: "CREDENTIAL_CROSS_SCOPE_REVOKE_DENIED" });
        }
        await revokeApiToken(db, credentialId);
        await audit(
          db,
          request,
          "team.credential.revoke",
          "api_token",
          credentialId,
          { scopeSpaceIds: declaredSpaceIds },
          declaredSpaceIds[0],
        );
        return { id: credentialId, kind, revoked: true };
      }

      const row = await readAgentProcessCredential(db, {
        credentialId,
        vaultIds: scope.vaultIds,
      });
      if (!row) return reply.code(404).send({ code: "CREDENTIAL_NOT_FOUND" });
      const declared = teamCredentialScopes(row.scopes);
      const declaredSpaceIds = [
        ...new Set(declared.map((entry) => entry.spaceId)),
      ];
      if (
        !declaredSpaceIds.length ||
        declaredSpaceIds.some((spaceId) => !scope.spaces.includes(spaceId))
      ) {
        return reply
          .code(409)
          .send({ code: "CREDENTIAL_CROSS_SCOPE_REVOKE_DENIED" });
      }
      const principal = await revokeAgentProcessPrincipalInVaultScope(db, {
        principalId: row.principal_id,
        vaultIds: scope.vaultIds,
      });
      await audit(
        db,
        request,
        "team.credential.revoke",
        "principal",
        principal.id,
        { vaultId: row.vault_id, credentialId },
        row.space_id,
      );
      return {
        id: credentialId,
        kind,
        revoked: true,
        principal: {
          id: principal.id,
          state: principal.state,
          policyRevision: principal.policyRevision,
          revokedAt: principal.revokedAt,
        },
      };
    },
  );

  // An administrator changes or removes a member's access to a vault they
  // administer. The member's agents follow at once: a narrower role narrows
  // them on their next request, and losing read access revokes them.
  app.post<{
    Params: { vaultId: string; userId: string };
    Body: { role?: string };
  }>(
    "/v1/operator/team/vaults/:vaultId/members/:userId/access",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const target = await teamMemberTarget(request, reply);
      if (!target) return;
      const role = request.body?.role?.trim().toUpperCase() ?? "";
      if (!TEAM_ASSIGNABLE_VAULT_ROLES.has(role)) {
        return reply.code(400).send({ code: "INVALID_VAULT_ROLE" });
      }
      const change = await setVaultMemberAccess(db, { ...target, role });
      await auditMemberAccessChange(
        request,
        "team.vault_member.access",
        change,
      );
      return memberAccessResponse(change);
    },
  );

  app.post<{ Params: { vaultId: string; userId: string } }>(
    "/v1/operator/team/vaults/:vaultId/members/:userId/remove",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const target = await teamMemberTarget(request, reply);
      if (!target) return;
      const change = await removeVaultMember(db, target);
      await auditMemberAccessChange(
        request,
        "team.vault_member.remove",
        change,
      );
      return memberAccessResponse(change);
    },
  );

  async function teamMemberTarget(
    request: FastifyRequest<{ Params: { vaultId: string; userId: string } }>,
    reply: FastifyReply,
  ): Promise<{ vaultId: string; userId: string } | null> {
    const { vaultId, userId } = request.params;
    if (
      !OPERATOR_UUID_PATTERN.test(vaultId) ||
      !OPERATOR_UUID_PATTERN.test(userId)
    ) {
      await reply.code(404).send({ code: "VAULT_MEMBER_NOT_FOUND" });
      return null;
    }
    const actor = actorOf(request);
    const scope = await operatorScope(db, actor, "admin");
    if (!scope.vaultIds.includes(vaultId)) {
      await reply.code(404).send({ code: "VAULT_MEMBER_NOT_FOUND" });
      return null;
    }
    // An administrator cannot lock themselves out of the vault they manage.
    if (actor?.id === userId) {
      await reply.code(409).send({ code: "VAULT_MEMBER_SELF_CHANGE_DENIED" });
      return null;
    }
    return { vaultId, userId };
  }

  async function auditMemberAccessChange(
    request: FastifyRequest,
    action: string,
    change: VaultMemberAccessChange,
  ): Promise<void> {
    const spaceId = await readVaultSpaceId(db, change.vaultId);
    await audit(
      db,
      request,
      action,
      "vault_member",
      change.userId,
      {
        vaultId: change.vaultId,
        role: change.role,
        enabled: change.enabled,
        permissions: change.permissions,
        revokedAgentIds: change.revokedAgents.map((agent) => agent.id),
      },
      spaceId ?? undefined,
    );
  }

  app.get(
    "/v1/operator/workspace-home",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const scope = await operatorScope(db, actorOf(request), "knowledge:read");
      if (!scope.vaultIds.length) {
        return reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      }
      const wanted = wantedVault(request.query);
      if (wanted === undefined)
        return reply.code(400).send({ code: "INVALID_REQUEST" });
      if (wanted) scope.vaultIds = scope.vaultIds.filter((id) => id === wanted);

      const {
        projects,
        workObjects,
        reviews,
        findings,
        sessions,
        claims,
        handoffs,
        indexes,
        connectors,
        federation,
      } = await readOperatorWorkspaceRecords(db, scope);
      const worker = await readWorkerPresence(db);

      const workByClass = new Map<string, unknown[]>();
      for (const row of workObjects) {
        const key = String(row.work_object_class);
        const values = workByClass.get(key) ?? [];
        values.push(row);
        workByClass.set(key, values);
      }

      const currentWork = (classes: string[], limit: number) =>
        classes
          .flatMap((key) => workByClass.get(key) ?? [])
          .sort((left, right) => {
            const a = new Date(
              String((left as Record<string, unknown>).updated_at ?? 0),
            ).getTime();
            const b = new Date(
              String((right as Record<string, unknown>).updated_at ?? 0),
            ).getTime();
            return b - a;
          })
          .slice(0, limit);

      return sanitizeOperationalValue({
        generatedAt: new Date().toISOString(),
        scope: {
          spaces: scope.spaces,
          vaultIds: scope.vaultIds,
        },
        projects: projects,
        goals: currentWork(["GOAL", "PROJECT"], 20),
        workItems: currentWork(["WORK_ITEM"], 30),
        pullRequests: currentWork(["PULL_REQUEST", "CODE_REVIEW"], 20),
        incidentsAndDeployments: currentWork(
          ["INCIDENT", "DEPLOYMENT", "CHANGE", "BUILD", "TEST_RUN"],
          30,
        ),
        pendingReviews: reviews,
        assuranceFindings: findings,
        activeSessions: sessions,
        activeClaims: claims,
        recentHandoffs: handoffs,
        freshness: indexes,
        connectors: connectors,
        federation: federation,
        workerOk: worker.ok,
      });
    },
  );

  /** What a question about relations is about, or why it is not answered. */
  async function graphScope(
    request: FastifyRequest<{
      Querystring: { vaultId?: string; asOf?: string };
    }>,
    reply: FastifyReply,
  ) {
    const scope = await operatorScope(db, actorOf(request), "knowledge:read");
    if (!scope.vaultIds.length) {
      await reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      return null;
    }
    const wanted = request.query.vaultId?.trim();
    if (wanted && !scope.vaultIds.includes(wanted)) {
      await reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      return null;
    }
    const asked = request.query.asOf?.trim();
    const date = asked ? new Date(asked) : null;
    if (date && Number.isNaN(date.getTime())) {
      await reply.code(400).send({ code: "INVALID_GRAPH_AS_OF" });
      return null;
    }
    return {
      spaces: scope.spaces,
      vaultIds: wanted ? [wanted] : scope.vaultIds,
      asOf: date?.toISOString() ?? null,
    };
  }

  /**
   * The whole graph, in few bytes: words that repeat are listed once in
   * `terms` and named by their place, and relations name their two elements
   * by theirs. A base with a big repository has tens of thousands of both.
   */
  app.get<{ Querystring: { vaultId?: string; asOf?: string } }>(
    "/v1/operator/graph",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const scope = await graphScope(request, reply);
      if (!scope) return reply;
      const { elements, relations } = await readWholeGraph(db, scope);
      const lists = new Map<string, Map<string, number>>();
      const term = (list: string, word: string): number => {
        const words = lists.get(list) ?? new Map<string, number>();
        lists.set(list, words);
        const place = words.get(word) ?? words.size;
        words.set(word, place);
        return place;
      };
      const visible = (text: string) =>
        text.replaceAll(ABSOLUTE_OPERATIONAL_PATH, "[REDACTED_PATH]");
      const places = new Map<string, number>();
      const nodes = elements.map((one, place) => {
        const id = elementId(one.source, one.id);
        places.set(id, place);
        return [
          id,
          visible(one.title),
          one.path === null ? null : visible(one.path),
          term("source", one.source),
          term("domain", one.domain),
          term("kind", one.kind),
          term("lifecycle", one.lifecycle),
          term("trust", one.trust),
          term("freshness", one.freshness),
        ];
      });
      const edges = relations.flatMap((one) => {
        const from = places.get(elementId(one.from_source, one.from));
        const to = places.get(elementId(one.source, one.to));
        return from === undefined || to === undefined
          ? []
          : [
              [
                from,
                to,
                term("relation", one.type),
                term("derivation", one.derivation ?? ""),
              ],
            ];
      });
      return {
        vaultIds: scope.vaultIds,
        asOf: scope.asOf,
        terms: Object.fromEntries(
          [...lists].map(([list, words]) => [list, [...words.keys()]]),
        ),
        nodes,
        edges,
      };
    },
  );

  app.get(
    "/v1/operator/graph/counts",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const scope = await operatorScope(db, actorOf(request), "knowledge:read");
      if (!scope.vaultIds.length)
        return reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      return { vaults: await countGraphs(db, scope) };
    },
  );

  /** One element with every relation it has and where each one is from. */
  app.get<{
    Params: { elementId: string };
    Querystring: { vaultId?: string; asOf?: string };
  }>(
    "/v1/operator/graph/elements/:elementId",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const scope = await graphScope(request, reply);
      if (!scope) return reply;
      const asked =
        /^(knowledge|entity|federated):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/iu.exec(
          request.params.elementId,
        );
      const found = asked
        ? await readGraphElement(db, {
            ...scope,
            source: asked[1]!.toUpperCase() as ElementSource,
            id: asked[2]!,
          })
        : null;
      if (!found)
        return reply.code(404).send({ code: "GRAPH_ELEMENT_NOT_FOUND" });
      const { element, relations } = found;
      return sanitizeOperationalValue({
        asOf: scope.asOf,
        element: { ...element, id: elementId(element.source, element.id) },
        relations: relations.map((one) => {
          const source = one.source as ElementSource;
          return {
            ...one,
            id: `${source.toLowerCase()}-edge:${String(one.id)}`,
            // What names something in a text is the document.
            from: elementId(
              one.type === "mentions" && source === "ENTITY"
                ? "KNOWLEDGE"
                : source,
              String(one.from),
            ),
            to: elementId(source, String(one.to)),
          };
        }),
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/v1/operator/sources/:id",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const scope = await operatorScope(db, actorOf(request), "source:read");
      if (!scope.vaultIds.length) {
        return reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      }
      const row = await readOperatorSource(db, {
        sourceId: request.params.id,
        spaces: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      if (!row) return reply.code(404).send({ code: "SOURCE_NOT_FOUND" });
      const { artifacts, evidence, descendants, reviews } =
        await readOperatorSourceLineage(db, {
          sourceId: request.params.id,
          spaceId: row.space_id,
          vaultId: row.vault_id,
          sha256: row.sha256,
        });
      return sanitizeOperationalValue({
        source: row,
        artifacts: artifacts,
        evidence: evidence,
        descendants: descendants,
        reviews: reviews,
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/v1/operator/jobs/:id",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const scope = await operatorScope(db, actorOf(request), "source:read");
      if (!scope.vaultIds.length) {
        return reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      }
      const row = await readOperatorJob(db, {
        jobId: request.params.id,
        spaces: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      if (!row) return reply.code(404).send({ code: "JOB_NOT_FOUND" });
      const { events, outbox } = await readOperatorJobEvents(db, {
        jobId: request.params.id,
        spaceId: row.space_id,
        vaultId: row.vault_id,
      });
      return sanitizeOperationalValue({
        job: row,
        events: events,
        outbox: outbox,
      });
    },
  );

  app.get(
    "/v1/operator/health",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const scope = await operatorScope(db, actorOf(request), "admin");
      if (!scope.vaultIds.length) {
        return reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      }
      const rawEndpoint =
        process.env.AKP_RAW_ENDPOINT ?? "http://127.0.0.1:19000";
      const extractorEndpoint =
        process.env.AKP_EXTRACTOR_URL ?? "http://127.0.0.1:8090";
      const [
        database,
        rawStore,
        extractor,
        providerCapabilities,
        health,
        extractionActivation,
        worker,
        failingModels,
        searchServices,
      ] = await Promise.all([
        db.health().catch(() => false),
        probeJson(`${rawEndpoint}/minio/health/live`),
        probeJson(`${extractorEndpoint}/health`),
        probeJson(`${extractorEndpoint}/v1/capabilities`, {
          headers: {
            "x-akp-extractor-token":
              process.env.AKP_EXTRACTOR_TOKEN ??
              "local-extractor-development-token",
          },
        }),
        readOperatorHealthRecords(db, scope),
        // Diagnostic counts must not take the health view down with them.
        readExtractionProviderActivation(db, {
          spaceIds: scope.spaces,
          vaultIds: scope.vaultIds,
        }).catch(() => null),
        readWorkerPresence(db).catch(() => ({ ok: false, lastSeenAt: null })),
        readFailingModels(db, scope.spaces).catch(() => []),
        readVaultServices(db, {
          spaceIds: scope.spaces,
          vaultIds: scope.vaultIds,
        }).catch(() => []),
      ]);
      const telemetry = getOpenTelemetryStatus();
      const status =
        database && rawStore.ok && extractor.ok && worker.ok
          ? "UP"
          : "DEGRADED";
      return sanitizeOperationalValue({
        status,
        services: {
          database: { ok: database },
          rawStore: { ok: rawStore.ok, status: rawStore.status },
          extractor: { ok: extractor.ok, status: extractor.status },
          worker,
        },
        providers: providerCapabilities.ok ? providerCapabilities.body : null,
        observability: {
          enabled: telemetry.enabled,
          started: telemetry.started,
          serviceName: telemetry.serviceName,
          tracesExporter: telemetry.tracesExporter,
          metricsExporter: telemetry.metricsExporter,
          endpointConfigured: Boolean(telemetry.endpoint),
          protocol: telemetry.protocol,
          w3cTraceContext: telemetry.w3cTraceContext,
          logs: telemetry.logs,
          lastError: telemetry.lastError,
        },
        indexes: health.indexes,
        outbox: health.outbox,
        stuckJobs: health.stuck,
        assurance: {
          runs: health.assuranceRuns,
          openFindings: health.assuranceFindings,
        },
        connectors: health.connectorStates,
        failingModels: [
          ...failingModels,
          ...searchServices
            .filter(vaultServiceFails)
            .map(
              ({ spaceId, vaultId, role, model, lastFailedAt, lastError }) => ({
                spaceId,
                vaultId,
                role,
                model,
                lastFailedAt,
                lastError,
              }),
            ),
        ],
        // Counts only: provider class, provider name, outcome and media type.
        providerActivation: {
          api: providerActivationSnapshot(),
          extraction: extractionActivation,
        },
      });
    },
  );
}
