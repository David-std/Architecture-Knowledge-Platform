/**
 * Read-only navigation of a knowledge base's entity graph: find entity and
 * concept nodes by name, and read one node with its definition quote,
 * neighbours by relation and the passages that mention it. Reads go through
 * the caller's vault and path scope, and an agent's trust and screening
 * floor. The graph is a DERIVED_INDEX: a definition quote is citable only
 * through its source passage, and nothing here is evidence by itself.
 */
import type { FastifyInstance } from "fastify";
import {
  documentScreenings,
  readEnabledVaultSpaceId,
  readEntityGraphNode,
  searchKnowledgeEntityCandidates,
  type KnowledgeRetrievalScope,
  type Postgres,
} from "@akp/postgres";
import { linkQueryEntities, queryEntityMatchKeys } from "@akp/retrieval";
import { actorOf, requirePermission, type Actor } from "../auth.js";
import { agentContentFloor } from "../agent-content-policy.js";
import { TRUST_RANK } from "@akp/retrieval-engine";
import { resolveAuthorizedKnowledgeRetrieval } from "../retrieval/authorized-scope.js";
import type { TrustTier } from "@akp/contracts";
import { visibleThemeReports } from "../overview-answer.js";
import { loadVaultRetrievalSettings } from "./retrieval-settings.js";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface NavigationScope {
  scope: KnowledgeRetrievalScope;
  excludeFlagged: boolean;
  authorized: Awaited<ReturnType<typeof resolveAuthorizedKnowledgeRetrieval>>;
  minimumTrust: TrustTier | undefined;
}

async function navigationScope(
  db: Postgres,
  actor: Actor,
  vaultId: string,
): Promise<NavigationScope | null> {
  if (!UUID.test(vaultId)) return null;
  const spaceId = await readEnabledVaultSpaceId(db, vaultId);
  if (!spaceId) return null;
  let authorized;
  try {
    authorized = await resolveAuthorizedKnowledgeRetrieval(db, actor, {
      spaceId,
      vaultId,
      vaultIds: [],
      federated: false,
    });
  } catch {
    return null;
  }
  const toJson = (
    scopes: readonly { vaultId: string; pathPrefix: string | null }[],
  ) =>
    JSON.stringify(
      scopes
        .filter((item) => item.vaultId === vaultId)
        .map((item) => ({
          vault_id: item.vaultId,
          path_prefix: item.pathPrefix,
        })),
    );
  if (!authorized.vaultIds.includes(vaultId)) return null;
  const floor = await agentContentFloor(db, actor);
  return {
    scope: {
      spaceId,
      vaultIds: [vaultId],
      minimumTrustRank: floor?.minimumTrust
        ? (TRUST_RANK[floor.minimumTrust] ?? 0)
        : 0,
      documentScopeJson: toJson(authorized.graphScopes),
      rawAuthorizationJson: toJson(authorized.rawScopes),
    },
    excludeFlagged: floor?.flaggedSources === "EXCLUDE",
    authorized,
    minimumTrust: floor?.minimumTrust,
  };
}

const boundedInteger = (
  value: unknown,
  fallback: number,
  maximum: number,
): number | null => {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= maximum
    ? parsed
    : null;
};

export function registerEntityGraphRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  // Themes of the entity graph (beta) with the statements of their reports
  // that the caller may read: each names the passages that support it, and
  // a title appears only when no statement was withheld. Derived, never
  // evidence: read the passages to cite.
  app.get<{ Params: { vaultId: string } }>(
    "/v1/vaults/:vaultId/themes",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const resolved = await navigationScope(
        db,
        actorOf(request)!,
        request.params.vaultId,
      );
      if (!resolved) return reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      const settings = await loadVaultRetrievalSettings(
        db,
        request.params.vaultId,
      );
      if (settings.overview?.enabled !== true)
        return {
          themes: [],
          unavailable: "OVERVIEW_DISABLED",
          derivedIndex: true,
        };
      const seen = await visibleThemeReports(db, {
        vaultId: request.params.vaultId,
        scope: resolved.authorized,
        minimumTrust: resolved.minimumTrust,
        flaggedSources: resolved.excludeFlagged ? "EXCLUDE" : "WARN",
      });
      if ("unavailable" in seen)
        return {
          themes: [],
          unavailable: seen.unavailable,
          derivedIndex: true,
        };
      return {
        themes: seen.visible.map((entry) => ({
          themeKey: entry.report.themeKey,
          level: entry.report.level,
          parentKey: entry.report.parentKey,
          title: entry.title,
          statements: entry.statements.map((statement) => ({
            text: statement.text,
            passages: statement.support.map((support) => {
              const unit = seen.units.get(
                `${support.documentId}\0${support.unitKey}`,
              )!;
              return {
                documentId: unit.documentId,
                unitId: unit.unitId,
                path: unit.path,
              };
            }),
          })),
          withheldStatements: entry.withheld,
        })),
        derivedIndex: true,
      };
    },
  );

  app.get<{
    Params: { vaultId: string };
    Querystring: { q?: string; limit?: string };
  }>(
    "/v1/vaults/:vaultId/entity-graph/nodes",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const query = String(request.query.q ?? "").trim();
      const limit = boundedInteger(request.query.limit, 20, 50);
      if (!query || query.length > 500 || limit === null)
        return reply.code(400).send({ code: "INVALID_ENTITY_GRAPH_QUERY" });
      const resolved = await navigationScope(
        db,
        actorOf(request)!,
        request.params.vaultId,
      );
      if (!resolved) return reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      const candidates = await searchKnowledgeEntityCandidates(
        db,
        resolved.scope,
        { matchKeys: queryEntityMatchKeys(query), limit: 200 },
      );
      const byId = new Map(candidates.map((row) => [row.entity_id, row]));
      const linked = linkQueryEntities(
        query,
        candidates.map((row) => ({
          entityId: row.entity_id,
          scopeId: row.vault_id,
          names: [row.display_name, ...(row.aliases ?? [])],
          mentionCount: Number(row.mention_count),
        })),
        { minimumCoverage: 0.5, maxSeedEntities: limit },
      );
      return {
        nodes: linked.map((entity) => {
          const row = byId.get(entity.entityId)!;
          return {
            id: row.entity_id,
            name: row.display_name,
            kind: row.node_kind,
            mentionCount: Number(row.mention_count),
            coverage: entity.coverage,
          };
        }),
        derivedIndex: true,
      };
    },
  );

  app.get<{
    Params: { vaultId: string; nodeId: string };
    Querystring: { neighbours?: string; passages?: string };
  }>(
    "/v1/vaults/:vaultId/entity-graph/nodes/:nodeId",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const neighbourLimit = boundedInteger(request.query.neighbours, 50, 2000);
      const passageLimit = boundedInteger(request.query.passages, 20, 1000);
      if (
        !UUID.test(request.params.nodeId) ||
        neighbourLimit === null ||
        passageLimit === null
      )
        return reply.code(400).send({ code: "INVALID_ENTITY_GRAPH_QUERY" });
      const resolved = await navigationScope(
        db,
        actorOf(request)!,
        request.params.vaultId,
      );
      if (!resolved) return reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      const detail = await readEntityGraphNode(db, resolved.scope, {
        entityId: request.params.nodeId,
        neighbourLimit,
        passageLimit,
      });
      if (!detail)
        return reply.code(404).send({ code: "ENTITY_GRAPH_NODE_NOT_FOUND" });
      const flagged = new Set<string>();
      if (resolved.excludeFlagged) {
        const screenings = await documentScreenings(db, [
          ...new Set([
            ...(detail.definition ? [detail.definition.document_id] : []),
            ...detail.neighbours.map((row) => row.document_id),
            ...detail.passages.map((row) => row.document_id),
          ]),
        ]);
        for (const [id, screening] of screenings)
          if (screening.outcome === "FLAGGED") flagged.add(id);
      }
      const definition =
        detail.definition && !flagged.has(detail.definition.document_id)
          ? detail.definition
          : null;
      return {
        node: {
          id: detail.node.entity_id,
          vaultId: detail.node.vault_id,
          name: detail.node.display_name,
          aliases: detail.node.aliases ?? [],
          kind: detail.node.node_kind,
          mentionCount: Number(detail.node.mention_count),
          graphRevision: detail.node.graph_revision,
        },
        definition: definition
          ? {
              quote: definition.quote,
              source: {
                documentId: definition.document_id,
                unitId: definition.unit_id,
                path: definition.path,
                title: definition.title,
                headingPath: definition.heading_path ?? [],
                locator: definition.locator ?? null,
              },
            }
          : null,
        neighbours: detail.neighbours
          .filter((row) => !flagged.has(row.document_id))
          .map((row) => ({
            id: row.entity_id,
            name: row.display_name,
            kind: row.node_kind,
            relation: row.relation,
            direction: row.direction,
            source: { documentId: row.document_id, path: row.path },
          })),
        passages: detail.passages
          .filter((row) => !flagged.has(row.document_id))
          .map((row) => ({
            documentId: row.document_id,
            unitId: row.unit_id,
            path: row.path,
            title: row.title,
            headingPath: row.heading_path ?? [],
            locator: row.locator ?? null,
            excerpt: row.excerpt,
            statesFact: row.fact_source,
          })),
        derivedIndex: true,
      };
    },
  );
}
