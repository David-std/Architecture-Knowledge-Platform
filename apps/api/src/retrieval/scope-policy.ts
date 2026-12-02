import { GraphRelationType } from "@akp/contracts";
import {
  normalizeVaultPathPrefix,
  intersectVaultPathPrefixes,
  pathMatchesVaultPrefix,
  type AuthorizedVaultScope,
} from "@akp/postgres";
import { actorOf, pathPrefixesForPermission } from "../auth.js";
import type { QueryPlan } from "@akp/retrieval";

export type GraphDirectionPolicy = "outgoing" | "incoming" | "both";
/** Bounded policy for recursive graph expansion at the API query boundary. */

export interface GraphTraversalPolicy {
  maxHops: number;
  allowedRelationTypes: readonly GraphRelationType[];
  relationWeights: Partial<Record<GraphRelationType, number>>;
  decay: number;
  directionPolicy: GraphDirectionPolicy;
  maxPathsPerCandidate: number;
  maxCandidates: number;
}
export interface GraphScope {
  vaultId: string;
  pathPrefix: string | null;
}
export const ALL_GRAPH_RELATION_TYPES: readonly GraphRelationType[] =
  GraphRelationType.options;
export const GRAPH_HARD_MAX_HOPS = 3;
export const GRAPH_HARD_MAX_PATHS = 10;
export const GRAPH_HARD_MAX_CANDIDATES = 100;
export const GRAPH_HARD_MAX_FANOUT = 10;
export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function boundedNumber(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.trunc(value)));
}
export function boundedNonNegativeNumber(
  value: unknown,
  fallback: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(100, value));
}
export function normalizeGraphScopes(
  vaultIds: readonly string[],
  graphScopes:
    readonly { vaultId: string; pathPrefix: string | null }[] | undefined,
): GraphScope[] {
  const allowedVaults = new Set(vaultIds);
  const source =
    graphScopes ?? vaultIds.map((vaultId) => ({ vaultId, pathPrefix: null }));
  const scopesByVault = new Map<string, GraphScope>();
  const conflictingVaults = new Set<string>();
  for (const scope of source) {
    if (
      typeof scope?.vaultId !== "string" ||
      !allowedVaults.has(scope.vaultId) ||
      (scope.pathPrefix !== null && typeof scope.pathPrefix !== "string")
    ) {
      continue;
    }
    const pathPrefix = normalizeVaultPathPrefix(scope.pathPrefix);
    if (pathPrefix === undefined) {
      scopesByVault.delete(scope.vaultId);
      conflictingVaults.add(scope.vaultId);
      continue;
    }
    const existing = scopesByVault.get(scope.vaultId);
    if (!existing) {
      scopesByVault.set(scope.vaultId, { vaultId: scope.vaultId, pathPrefix });
      continue;
    }
    const intersection = intersectVaultPathPrefixes(
      existing.pathPrefix,
      pathPrefix,
    );
    if (intersection === undefined) {
      scopesByVault.delete(scope.vaultId);
      conflictingVaults.add(scope.vaultId);
      continue;
    }
    scopesByVault.set(scope.vaultId, {
      vaultId: scope.vaultId,
      pathPrefix: intersection,
    });
  }
  for (const vaultId of conflictingVaults) scopesByVault.delete(vaultId);
  return [...scopesByVault.values()];
}
export function normalizeRawScopes(
  vaultIds: readonly string[],
  rawScopes:
    readonly { vaultId: string; pathPrefix: string | null }[] | undefined,
  requireExplicit: boolean,
): GraphScope[] {
  const allowedVaults = new Set(vaultIds);
  const source =
    rawScopes ??
    (requireExplicit
      ? []
      : vaultIds.map((vaultId) => ({ vaultId, pathPrefix: null })));
  const seen = new Set<string>();
  const normalized: GraphScope[] = [];
  for (const scope of source) {
    if (
      typeof scope?.vaultId !== "string" ||
      !allowedVaults.has(scope.vaultId) ||
      (scope.pathPrefix !== null && typeof scope.pathPrefix !== "string")
    ) {
      continue;
    }
    const pathPrefix = normalizeVaultPathPrefix(scope.pathPrefix);
    if (pathPrefix === undefined) continue;
    const key = `${scope.vaultId}:${pathPrefix ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({ vaultId: scope.vaultId, pathPrefix });
  }
  return normalized;
}
export function pathAllowedByScopes(
  relativePath: string,
  vaultId: string,
  scopes: readonly GraphScope[],
): boolean {
  return scopes.some(
    (scope) =>
      scope.vaultId === vaultId &&
      pathMatchesVaultPrefix(relativePath, scope.pathPrefix),
  );
}
export function rawScopesForActor(
  actor: NonNullable<ReturnType<typeof actorOf>>,
  spaceId: string,
  accessByVault: AuthorizedVaultScope["accessByVault"],
): GraphScope[] {
  const knowledgePrefixes = pathPrefixesForPermission(
    actor,
    spaceId,
    "knowledge:read",
  );
  const sourcePrefixes = pathPrefixesForPermission(
    actor,
    spaceId,
    "source:read",
  );
  const scopes: GraphScope[] = [];
  for (const [vaultId, access] of Object.entries(accessByVault)) {
    if (!access.permissions.includes("source:read")) continue;
    for (const knowledgePrefix of knowledgePrefixes) {
      for (const sourcePrefix of sourcePrefixes) {
        const actorPrefix = intersectVaultPathPrefixes(
          knowledgePrefix,
          sourcePrefix,
        );
        if (actorPrefix === undefined) continue;
        const pathPrefix = intersectVaultPathPrefixes(
          actorPrefix,
          access.pathPrefix,
        );
        if (pathPrefix === undefined) continue;
        scopes.push({ vaultId, pathPrefix });
      }
    }
  }
  return normalizeRawScopes(Object.keys(accessByVault), scopes, true);
}
export function requiresSourceRead(layer: string, type: string): boolean {
  return layer === "resource" || type === "raw-resource";
}
export function normalizeGraphPolicy(
  input: Partial<GraphTraversalPolicy> | undefined,
  plan: QueryPlan,
  limit: number,
): GraphTraversalPolicy {
  const maxHops = boundedNumber(
    input?.maxHops,
    boundedNumber(plan.maxGraphHops, 1, 0, GRAPH_HARD_MAX_HOPS),
    0,
    GRAPH_HARD_MAX_HOPS,
  );
  const maxPathsPerCandidate = boundedNumber(
    input?.maxPathsPerCandidate,
    3,
    1,
    GRAPH_HARD_MAX_PATHS,
  );
  const maxCandidates = boundedNumber(
    input?.maxCandidates,
    Math.max(Number.isFinite(limit) ? Math.trunc(limit) * 2 : 20, 20),
    1,
    GRAPH_HARD_MAX_CANDIDATES,
  );
  const allowedRelationTypes =
    input?.allowedRelationTypes === undefined
      ? [...ALL_GRAPH_RELATION_TYPES]
      : ALL_GRAPH_RELATION_TYPES.filter((relationType) =>
          input.allowedRelationTypes?.includes(relationType),
        );
  const relationWeights: Partial<Record<GraphRelationType, number>> = {};
  for (const relationType of ALL_GRAPH_RELATION_TYPES) {
    relationWeights[relationType] = boundedNonNegativeNumber(
      input?.relationWeights?.[relationType],
      1,
    );
  }
  const directionPolicy =
    input?.directionPolicy === "outgoing" ||
    input?.directionPolicy === "incoming" ||
    input?.directionPolicy === "both"
      ? input.directionPolicy
      : "both";
  const decay =
    typeof input?.decay === "number" && Number.isFinite(input.decay)
      ? Math.max(0, Math.min(1, input.decay))
      : 0.5;
  return {
    maxHops,
    allowedRelationTypes,
    relationWeights,
    decay,
    directionPolicy,
    maxPathsPerCandidate,
    maxCandidates,
  };
}
export function sameStringSet(
  left: readonly string[],
  right: readonly string[],
) {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((value) => rightSet.has(value));
}
