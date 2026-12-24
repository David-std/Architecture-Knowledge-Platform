import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  getOpenTelemetryStatus,
  providerActivationSnapshot,
} from "@akp/observability";
import {
  readExtractionProviderActivation,
  readAgentProcessCredential,
  readApiTokenScopes,
  readOperatorGraphEdges,
  readOperatorGraphNodes,
  readOperatorHealthRecords,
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

function boundedLimit(
  value: unknown,
  fallback: number,
  maximum: number,
): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(maximum, Math.trunc(parsed)));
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
      });
    },
  );

  app.get<{
    Querystring: { limit?: string; vaultId?: string; asOf?: string };
  }>(
    "/v1/operator/graph",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const scope = await operatorScope(db, actorOf(request), "knowledge:read");
      if (!scope.vaultIds.length) {
        return reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      }
      const requestedVault = request.query.vaultId?.trim();
      const vaultIds = requestedVault
        ? scope.vaultIds.includes(requestedVault)
          ? [requestedVault]
          : []
        : scope.vaultIds;
      if (!vaultIds.length) {
        return reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      }
      const limit = boundedLimit(request.query.limit, 120, 1000);
      const asOfRaw = request.query.asOf?.trim();
      const asOfDate = asOfRaw ? new Date(asOfRaw) : null;
      if (asOfDate && Number.isNaN(asOfDate.getTime())) {
        return reply.code(400).send({ code: "INVALID_GRAPH_AS_OF" });
      }
      const asOf = asOfDate?.toISOString() ?? null;

      const {
        knowledgeNodes: knowledgeNodeRows,
        federatedNodes: federatedNodeRows,
      } = await readOperatorGraphNodes(db, {
        spaces: scope.spaces,
        vaultIds,
        limit,
      });

      const knowledgeNodes = knowledgeNodeRows.map((row) => ({
        id: `knowledge:${String(row.id)}`,
        entityId: String(row.id),
        nodeSource: "KNOWLEDGE",
        graph_domain: "EPISTEMIC",
        scope_id: `vault:${String(row.vault_id)}`,
        kind: String(row.type),
        canonical_key: String(row.external_id ?? row.path ?? row.id),
        vault_id: row.vault_id,
        external_id: row.external_id,
        path: row.path,
        title: row.title,
        type: row.type,
        layer: row.layer ?? "EPISTEMIC",
        lifecycle: row.lifecycle,
        trust_tier: row.trust_tier,
        refresh_status: row.refresh_status,
        current_revision: row.current_revision,
        updated_at: row.updated_at,
        payload: {
          documentId: row.id,
          externalId: row.external_id,
          path: row.path,
          title: row.title,
        },
      }));
      const federatedNodes = federatedNodeRows.map((row) => {
        const payload =
          row.payload && typeof row.payload === "object"
            ? (row.payload as Record<string, unknown>)
            : {};
        return {
          id: `federated:${String(row.id)}`,
          entityId: String(row.id),
          nodeSource: "FEDERATED",
          graph_domain: String(row.graph_domain),
          scope_id: String(row.scope_id),
          kind: String(row.kind),
          canonical_key: String(row.canonical_key),
          vault_id: row.vault_id,
          external_id: row.canonical_key,
          path: row.authorization_path ?? null,
          title: String(
            payload.title ??
              payload.name ??
              payload.qualifiedName ??
              row.canonical_key,
          ),
          type: row.kind,
          layer: row.graph_domain,
          lifecycle: row.projection_lifecycle,
          trust_tier: String(
            payload.trustTier ?? payload.trust_tier ?? "DERIVED",
          ),
          refresh_status: row.freshness,
          current_revision: row.revision,
          updated_at: row.projection_updated_at,
          payload,
        };
      });

      // Both come with the most related first. Code has far more relations
      // than documents and must not push them out of the answer.
      const documents = knowledgeNodes.slice(
        0,
        Math.max(Math.ceil(limit / 2), limit - federatedNodes.length),
      );
      const nodes = [
        ...documents,
        ...federatedNodes.slice(0, limit - documents.length),
      ];
      const knowledgeIds = nodes
        .filter((node) => node.nodeSource === "KNOWLEDGE")
        .map((node) => node.entityId);
      const federatedIds = nodes
        .filter((node) => node.nodeSource === "FEDERATED")
        .map((node) => node.entityId);

      const { knowledgeEdges, federatedEdges } = await readOperatorGraphEdges(
        db,
        { knowledgeIds, federatedIds, spaces: scope.spaces, vaultIds, asOf },
      );

      const edges = [
        ...knowledgeEdges.map((row) => ({
          id: `knowledge-edge:${String(row.id)}`,
          entityId: String(row.id),
          edgeSource: "KNOWLEDGE",
          from: `knowledge:${String(row.from)}`,
          to: `knowledge:${String(row.to)}`,
          type: row.type,
          weight: row.weight,
          owner_graph_domain: "EPISTEMIC",
          derivation: null,
          confidence: null,
          provenance: row.provenance,
          provenance_revision: null,
          source_ids: [],
          evidence_ids: [],
          locator_refs: [],
          support_set_id: null,
          valid_from: null,
          valid_to: null,
          recorded_at: null,
          assertion_lifecycle: null,
          temporal_state: asOf ? "HISTORICAL" : "CURRENT",
        })),
        ...federatedEdges.map((row) => ({
          id: `federated-edge:${String(row.id)}`,
          entityId: String(row.id),
          edgeSource: "FEDERATED",
          from: `federated:${String(row.from)}`,
          to: `federated:${String(row.to)}`,
          type: row.type,
          weight: null,
          owner_graph_domain: row.owner_graph_domain,
          derivation: row.derivation,
          confidence: row.confidence,
          provenance: {
            sourceIds: row.source_ids,
            evidenceIds: row.evidence_ids,
            locatorRefs: row.locator_refs,
          },
          provenance_revision: row.provenance_revision,
          source_ids: row.source_ids,
          evidence_ids: row.evidence_ids,
          locator_refs: row.locator_refs,
          support_set_id: row.support_set_id,
          valid_from: row.valid_from,
          valid_to: row.valid_to,
          recorded_at: row.recorded_at,
          assertion_lifecycle: row.assertion_lifecycle,
          temporal_state:
            row.assertion_lifecycle === "SUPERSEDED" ||
            row.assertion_lifecycle === "RETIRED"
              ? row.assertion_lifecycle
              : asOf
                ? "HISTORICAL"
                : "CURRENT",
        })),
      ];

      const byRelationType = new Map<string, number>();
      const byLayer = new Map<string, number>();
      const connected = new Set<string>();
      for (const node of nodes) {
        const layer = String(node.graph_domain);
        byLayer.set(layer, (byLayer.get(layer) ?? 0) + 1);
      }
      for (const edge of edges) {
        const type = String(edge.type);
        byRelationType.set(type, (byRelationType.get(type) ?? 0) + 1);
        connected.add(String(edge.from));
        connected.add(String(edge.to));
      }

      return sanitizeOperationalValue({
        scope: { vaultIds },
        asOf,
        truncated:
          knowledgeNodeRows.length === limit ||
          federatedNodeRows.length === limit ||
          nodes.length === limit,
        nodes,
        edges,
        byLayer: [...byLayer.entries()]
          .map(([graph_domain, count]) => ({ graph_domain, nodes: count }))
          .sort((left, right) => right.nodes - left.nodes),
        byRelationType: [...byRelationType.entries()]
          .map(([relation_type, count]) => ({ relation_type, edges: count }))
          .sort((left, right) => right.edges - left.edges),
        orphanDocuments: nodes.filter((node) => !connected.has(node.id)).length,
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
      ]);
      const telemetry = getOpenTelemetryStatus();
      const status =
        database && rawStore.ok && extractor.ok ? "UP" : "DEGRADED";
      return sanitizeOperationalValue({
        status,
        services: {
          database: { ok: database },
          rawStore: { ok: rawStore.ok, status: rawStore.status },
          extractor: { ok: extractor.ok, status: extractor.status },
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
        // Counts only: provider class, provider name, outcome and media type.
        providerActivation: {
          api: providerActivationSnapshot(),
          extraction: extractionActivation,
        },
      });
    },
  );
}
