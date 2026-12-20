import { recordProviderActivation } from "@akp/observability";
import type { SearchHit, SearchRequest as SearchInput } from "@akp/contracts";
import type { AuthorizedVaultScope, Postgres } from "@akp/postgres";
import { queryKnowledge } from "./query-knowledge.js";
import type { RetrievalExecutionOptions } from "./retrieval-options.js";
import type { GraphScope } from "./scope-policy.js";

/**
 * One authorization decision resolved by the caller (the API for Search,
 * Context and, through HTTP, MCP): the vaults, path prefixes and raw-source
 * grants the actor may read. The engine never widens it.
 */
export interface AuthorizedRetrievalScope {
  principalVaultId: string | null;
  spaceId: string;
  vaultIds: string[];
  accessByVault: AuthorizedVaultScope["accessByVault"];
  graphScopes: GraphScope[];
  rawScopes: GraphScope[];
  pathAuthorizer: (documentPath: string, vaultId?: string) => boolean;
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

/** The one typed, scoped query invocation for both HTTP search and context. */

export async function executeScopedKnowledgeRetrieval(
  db: Postgres,
  input: SearchInput,
  authority: AuthorizedRetrievalScope,
  options: RetrievalExecutionOptions,
): Promise<SearchHit[]> {
  assertAuthorizedRetrievalRequest(input, authority);
  if (authority.vaultIds.length > 1)
    recordProviderActivation("federation", "multi-vault", "SELECTED");
  return queryKnowledge(db, input, {
    ...options,
    // Last-write authority: no caller option can broaden these constraints.
    vaultIds: authority.vaultIds,
    graphScopes: authority.graphScopes,
    rawScopes: authority.rawScopes,
    pathAuthorizer: authority.pathAuthorizer,
    authorizationResolved: true,
  });
}
