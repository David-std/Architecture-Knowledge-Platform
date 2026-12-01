import {
  PostgresAuthorizationPort,
  pathMatchesVaultPrefix,
  intersectVaultPathPrefixes,
  type AuthorizedVaultScope,
  type Postgres,
} from "@akp/postgres";
import { sameStringSet } from "./scope-policy.js";
import { rawScopesForActor } from "./scope-policy.js";
import { type GraphScope } from "./scope-policy.js";
import type { SearchHit, SearchRequest as SearchInput } from "@akp/contracts";
import {
  actorOf,
  hasSpaceAccess,
  pathPrefixesForPermission,
  hasPathAccess,
} from "../auth.js";

/** One API-owned authorization decision, reused by Search and Context (and MCP via HTTP). */

export interface AuthorizedRetrievalScope {
  principalVaultId: string | null;
  spaceId: string;
  vaultIds: string[];
  accessByVault: AuthorizedVaultScope["accessByVault"];
  graphScopes: GraphScope[];
  rawScopes: GraphScope[];
  pathAuthorizer: (documentPath: string, vaultId?: string) => boolean;
}
export async function resolveAuthorizedKnowledgeRetrieval(
  db: Postgres,
  actor: NonNullable<ReturnType<typeof actorOf>>,
  input: Pick<SearchInput, "spaceId" | "vaultId" | "vaultIds" | "federated">,
): Promise<AuthorizedRetrievalScope> {
  if (!hasSpaceAccess(actor, input.spaceId, "knowledge:read")) {
    throw new Error("SPACE_ACCESS_DENIED");
  }
  const principalVaultId =
    actor.principalKind === "AGENT_PROCESS" ? actor.principalVaultId : null;
  const explicitlyRequestedVaults = [
    ...(input.vaultId ? [input.vaultId] : []),
    ...input.vaultIds,
  ];
  if (
    principalVaultId &&
    (input.federated ||
      explicitlyRequestedVaults.some((id) => id !== principalVaultId))
  ) {
    throw new Error("PRINCIPAL_VAULT_SCOPE_DENIED");
  }
  const resolved = await new PostgresAuthorizationPort(db).resolveVaultScope({
    userId: actor.id,
    spaceId: input.spaceId,
    permission: "knowledge:read",
    ...(principalVaultId
      ? { vaultId: principalVaultId }
      : input.vaultId
        ? { vaultId: input.vaultId }
        : {}),
    vaultIds: principalVaultId ? [principalVaultId] : input.vaultIds,
    federated: principalVaultId ? false : input.federated,
  });
  const vaultIds = resolved.vaultIds;
  const accessByVault = resolved.accessByVault;
  const actorPathPrefixes = pathPrefixesForPermission(
    actor,
    input.spaceId,
    "knowledge:read",
  );
  const graphScopes = Object.entries(accessByVault).flatMap(
    ([vaultId, access]) =>
      actorPathPrefixes.flatMap((actorPathPrefix) => {
        const pathPrefix = intersectVaultPathPrefixes(
          actorPathPrefix,
          access.pathPrefix,
        );
        return pathPrefix === undefined ? [] : [{ vaultId, pathPrefix }];
      }),
  );
  const pathAuthorizer = (documentPath: string, vaultId?: string) => {
    const access = accessByVault[String(vaultId ?? "")];
    if (!access) return false;
    return (
      pathMatchesVaultPrefix(documentPath, access.pathPrefix) &&
      hasPathAccess(actor, input.spaceId, "knowledge:read", documentPath)
    );
  };
  return {
    principalVaultId,
    spaceId: input.spaceId,
    vaultIds,
    accessByVault,
    graphScopes,
    rawScopes: rawScopesForActor(actor, input.spaceId, accessByVault),
    pathAuthorizer,
  };
}
export function retrievalAuthorizationErrorStatus(code: string): number {
  switch (code) {
    case "SPACE_ACCESS_DENIED":
    case "PRINCIPAL_VAULT_SCOPE_DENIED":
    case "VAULT_ACCESS_DENIED":
      return 403;
    case "VAULT_SCOPE_NOT_FOUND":
      return 404;
    case "AUTHORIZATION_INDETERMINATE":
    case "AUTHORIZATION_BACKEND_UNAVAILABLE":
      return 503;
    default:
      return 400;
  }
}
/** Recheck exactly the same authority AFTER any long-running semantic Reader.
 * A valid pre-inference snapshot cannot justify a later Search hit if current
 * database membership or path restrictions changed during model execution.
 * This does NOT establish SOURCE object-store SHA or semantic truth.
 */

export function searchPostInferenceAuthorityUnchanged(
  before: Pick<
    AuthorizedRetrievalScope,
    | "spaceId"
    | "vaultIds"
    | "principalVaultId"
    | "accessByVault"
    | "graphScopes"
    | "rawScopes"
    | "pathAuthorizer"
  >,
  after: Pick<
    AuthorizedRetrievalScope,
    | "spaceId"
    | "vaultIds"
    | "principalVaultId"
    | "accessByVault"
    | "graphScopes"
    | "rawScopes"
    | "pathAuthorizer"
  >,
  returned: readonly Pick<SearchHit, "vaultId" | "document">[],
): boolean {
  if (
    before.spaceId !== after.spaceId ||
    before.principalVaultId !== after.principalVaultId ||
    !before.vaultIds.length ||
    !sameStringSet(before.vaultIds, after.vaultIds)
  )
    return false;

  const authorityAccess = (scope: typeof before): string[] | null => {
    const result: string[] = [];
    const allowed = new Set(scope.vaultIds);
    const ids = Object.keys(scope.accessByVault);
    if (ids.length !== allowed.size || ids.some((id) => !allowed.has(id)))
      return null;
    for (const id of [...scope.vaultIds].sort()) {
      const access = scope.accessByVault[id];
      if (!access) return null;
      result.push(id + ":" + (access.pathPrefix ?? ""));
    }
    return result;
  };
  const scopeGrants = (
    grants: readonly { vaultId: string; pathPrefix: string | null }[],
    valid: Set<string>,
  ): string[] | null => {
    if (grants.some((grant) => !valid.has(grant.vaultId))) return null;
    return grants
      .map((grant) => grant.vaultId + ":" + (grant.pathPrefix ?? ""))
      .sort();
  };
  const sameArray = (
    a: readonly string[] | null,
    b: readonly string[] | null,
  ) =>
    a !== null &&
    b !== null &&
    a.length === b.length &&
    a.every((item, index) => item === b[index]);
  const ids = new Set(before.vaultIds);
  if (
    !sameArray(authorityAccess(before), authorityAccess(after)) ||
    !sameArray(
      scopeGrants(before.graphScopes, ids),
      scopeGrants(after.graphScopes, ids),
    ) ||
    !sameArray(
      scopeGrants(before.rawScopes, ids),
      scopeGrants(after.rawScopes, ids),
    )
  )
    return false;
  return returned.every(
    (hit) =>
      ids.has(hit.vaultId) &&
      typeof hit.document?.path === "string" &&
      hit.document.path.length > 0 &&
      before.pathAuthorizer(hit.document.path, hit.vaultId) &&
      after.pathAuthorizer(hit.document.path, hit.vaultId),
  );
}
/** No downstream operation may widen a resolved authority through its query. */

export function assertAuthorizedRetrievalRequest(
  input: Pick<SearchInput, "spaceId" | "vaultId" | "vaultIds" | "federated">,
  authority: Pick<AuthorizedRetrievalScope, "spaceId" | "vaultIds">,
): void {
  const authorized = new Set(authority.vaultIds);
  const explicitlyRequested = new Set([
    ...(input.vaultId ? [input.vaultId] : []),
    ...input.vaultIds,
  ]);
  if (
    !authority.vaultIds.length ||
    input.spaceId !== authority.spaceId ||
    // Reject widening in either direction. An explicitly narrowed federated
    // query must never inherit the rest of a previously resolved vault set.
    [...explicitlyRequested].some((id) => !authorized.has(id)) ||
    (explicitlyRequested.size > 0 &&
      authority.vaultIds.some((id) => !explicitlyRequested.has(id))) ||
    (!input.federated &&
      (authority.vaultIds.length > 1 || explicitlyRequested.size > 1))
  ) {
    throw new Error("RETRIEVAL_AUTHORIZED_SCOPE_MISMATCH");
  }
}
