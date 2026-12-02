import {
  PostgresAuthorizationPort,
  pathMatchesVaultPrefix,
  type AuthorizedVaultScope,
  type Postgres,
} from "@akp/postgres";
import {
  type GraphScope,
  requiresSourceRead,
  rawScopesForActor,
  pathAllowedByScopes,
  sameStringSet,
} from "./scope-policy.js";
import {
  type ContextSection,
  type ContextPacket,
  ContextRequest,
  ContextPacket as ContextPacketSchema,
  SearchRequest,
  type SearchRequest as SearchInput,
} from "@akp/contracts";
import { modeAllowsDocumentKind, TRUST_RANK } from "./query-knowledge.js";
import { actorOf, hasSpaceAccess, hasPathAccess } from "../auth.js";
import { sourceDiscoveryStillReadable } from "../source-passage-candidates.js";

export interface StoredContextPacketRow {
  id: string;
  space_id: string;
  corpus_revision: string;
  packet_hash: string;
  request: unknown;
  packet: unknown;
}
export interface StoredContextContinuationRow extends StoredContextPacketRow {
  handle: string;
  reason: string;
  remaining_tokens: number;
  sections: unknown;
}
export interface CurrentContextDocumentRow {
  id: string;
  space_id: string;
  vault_id: string;
  path: string;
  current_revision: string;
  lifecycle: string;
  refresh_status: string;
  trust_tier: string;
  layer: string;
  type: string;
}
export function sameAuthorizedVaultAccess(
  left: AuthorizedVaultScope["accessByVault"],
  right: AuthorizedVaultScope["accessByVault"],
): boolean {
  const leftVaultIds = Object.keys(left);
  const rightVaultIds = Object.keys(right);
  if (!sameStringSet(leftVaultIds, rightVaultIds)) return false;
  return leftVaultIds.every((vaultId) => {
    const expected = left[vaultId];
    const current = right[vaultId];
    return (
      expected !== undefined &&
      current !== undefined &&
      expected.pathPrefix === current.pathPrefix &&
      sameStringSet(expected.permissions, current.permissions)
    );
  });
}
export function sameGraphScopeSet(
  left: readonly GraphScope[],
  right: readonly GraphScope[],
): boolean {
  const stable = (scopes: readonly GraphScope[]) =>
    scopes.map((scope) => `${scope.vaultId}:${scope.pathPrefix ?? ""}`);
  return sameStringSet(stable(left), stable(right));
}
export function modeAllowsCurrentDocument(
  mode: SearchInput["mode"],
  row: CurrentContextDocumentRow,
): boolean {
  return modeAllowsDocumentKind(mode, row.layer, row.type);
}
/**
 * Re-authorize a persisted packet snapshot at read time. A handle is not a
 * bearer credential: every vault, path, lifecycle, trust tier and revision is
 * checked again so revocation or corpus mutation fails closed.
 */
export async function readableContextSnapshot(
  db: Postgres,
  actor: NonNullable<ReturnType<typeof actorOf>>,
  row: StoredContextPacketRow,
  sections: readonly ContextSection[],
): Promise<{ packet: ContextPacket; request: SearchInput } | null> {
  const packetResult = ContextPacketSchema.safeParse(row.packet);
  const requestResult = SearchRequest.safeParse(row.request);
  if (!packetResult.success || !requestResult.success) return null;
  const packet = packetResult.data;
  const contextRequest = requestResult.data;
  if (
    packet.packetId !== row.id ||
    packet.packetHash !== row.packet_hash ||
    packet.corpusRevision !== row.corpus_revision ||
    packet.scope.spaceId !== row.space_id ||
    contextRequest.spaceId !== row.space_id ||
    contextRequest.query !== packet.query ||
    contextRequest.mode !== packet.mode ||
    !sameStringSet(packet.scope.vaultIds, [
      ...new Set([
        ...(contextRequest.vaultId ? [contextRequest.vaultId] : []),
        ...contextRequest.vaultIds,
      ]),
    ]) ||
    !hasSpaceAccess(actor, row.space_id, "knowledge:read")
  ) {
    return null;
  }

  let accessByVault: AuthorizedVaultScope["accessByVault"];
  try {
    const currentScope = await new PostgresAuthorizationPort(
      db,
    ).resolveVaultScope({
      userId: actor.id,
      spaceId: row.space_id,
      permission: "knowledge:read",
      vaultIds: packet.scope.vaultIds,
      federated: packet.scope.federated,
    });
    if (!sameStringSet(currentScope.vaultIds, packet.scope.vaultIds)) {
      return null;
    }
    accessByVault = currentScope.accessByVault;
  } catch {
    return null;
  }
  const rawScopes = rawScopesForActor(actor, row.space_id, accessByVault);

  const documentIds = [
    ...new Set(sections.map((section) => section.documentId)),
  ];
  const currentDocuments =
    documentIds.length === 0
      ? { rows: [] as CurrentContextDocumentRow[] }
      : await db.pool.query<CurrentContextDocumentRow>(
          `
          select id,space_id,vault_id,path,current_revision,lifecycle,
                 refresh_status,trust_tier,layer,type
            from knowledge_documents
           where space_id=$1 and id=any($2::uuid[])
          `,
          [row.space_id, documentIds],
        );
  const currentById = new Map(
    currentDocuments.rows.map((document) => [String(document.id), document]),
  );
  const allowedLifecycles = new Set(
    contextRequest.mode === "DRAFT_INCLUDED"
      ? ["ACTIVE", "DISPUTED", "DRAFT"]
      : ["ACTIVE", "DISPUTED"],
  );
  const minimumTrust = TRUST_RANK[contextRequest.minimumTrust] ?? 1;
  for (const section of sections) {
    const current = currentById.get(section.documentId);
    const vaultAccess = accessByVault[section.vaultId];
    if (
      !current ||
      !vaultAccess ||
      current.space_id !== row.space_id ||
      current.vault_id !== section.vaultId ||
      current.path !== section.document.path ||
      current.current_revision !== section.documentRevision ||
      !allowedLifecycles.has(current.lifecycle) ||
      ["STALE_BLOCKED", "INVALID"].includes(current.refresh_status) ||
      (TRUST_RANK[current.trust_tier] ?? -1) < minimumTrust ||
      !modeAllowsCurrentDocument(contextRequest.mode, current) ||
      !pathMatchesVaultPrefix(current.path, vaultAccess.pathPrefix) ||
      !hasPathAccess(actor, row.space_id, "knowledge:read", current.path) ||
      (requiresSourceRead(current.layer, current.type) &&
        !pathAllowedByScopes(current.path, current.vault_id, rawScopes))
    ) {
      return null;
    }
  }
  if (packet.sourceDiscovery) {
    const originalRequest = ContextRequest.safeParse(row.request);
    if (
      !originalRequest.success ||
      !originalRequest.data.includeSourceCandidates ||
      !(await sourceDiscoveryStillReadable(
        db,
        actor,
        row.space_id,
        packet.query,
        packet.sourceDiscovery,
      ))
    )
      return null;
  }
  return { packet, request: contextRequest };
}
