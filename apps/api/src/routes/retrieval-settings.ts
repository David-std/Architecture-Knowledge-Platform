/**
 * Per-knowledge-base retrieval settings, stored in `vaults.retrieval_config`
 * under `settings`. Search and answers read them for one-vault requests and
 * apply them only where the request leaves a value unset. Reading needs
 * knowledge:read on the vault; changing needs unrestricted admin on it, and
 * every change is audited.
 */
import type { FastifyInstance } from "fastify";
import { VaultRetrievalSettings } from "@akp/contracts";
import { resolveAuthorizedVaultScope, type Postgres } from "@akp/postgres";
import { actorOf, audit, requirePermission } from "../auth.js";

export interface RetrievalCapabilities {
  rerankAvailable: boolean;
  maxRerankCandidates: number;
  deploymentLexicalRanking: "BM25" | "ALL_TERMS";
  deploymentRerankCandidates: number | null;
}

/** Settings of one vault; invalid or absent stored values read as empty. */
export async function loadVaultRetrievalSettings(
  db: Postgres,
  vaultId: string,
): Promise<VaultRetrievalSettings> {
  const result = await db.pool.query<{ settings: unknown }>(
    "select retrieval_config->'settings' settings from vaults where id=$1",
    [vaultId],
  );
  const parsed = VaultRetrievalSettings.safeParse(
    result.rows[0]?.settings ?? {},
  );
  return parsed.success ? parsed.data : {};
}

async function vaultSpace(db: Postgres, vaultId: string) {
  const result = await db.pool.query<{ space_id: string }>(
    "select space_id from vaults where id=$1 and enabled",
    [vaultId],
  );
  return result.rows[0]?.space_id ?? null;
}

async function canAccess(
  db: Postgres,
  userId: string,
  spaceId: string,
  vaultId: string,
  permission: "knowledge:read" | "admin",
): Promise<boolean> {
  try {
    const scope = await resolveAuthorizedVaultScope(db, {
      userId,
      spaceId,
      vaultId,
      permission,
      federated: false,
    });
    const access = scope.accessByVault[vaultId];
    // Settings apply to the whole vault, so a path-limited grant cannot change them.
    return (
      !!access &&
      (permission === "knowledge:read" || access.pathPrefix === null)
    );
  } catch {
    return false;
  }
}

export function registerRetrievalSettingsRoutes(
  app: FastifyInstance,
  db: Postgres,
  capabilities: RetrievalCapabilities,
): void {
  app.get<{ Params: { vaultId: string } }>(
    "/v1/vaults/:vaultId/retrieval-settings",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const actor = actorOf(request)!;
      const spaceId = await vaultSpace(db, request.params.vaultId);
      if (
        !spaceId ||
        !(await canAccess(
          db,
          actor.id,
          spaceId,
          request.params.vaultId,
          "knowledge:read",
        ))
      )
        return reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      return {
        settings: await loadVaultRetrievalSettings(db, request.params.vaultId),
        capabilities,
      };
    },
  );

  app.put<{ Params: { vaultId: string }; Body: unknown }>(
    "/v1/vaults/:vaultId/retrieval-settings",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const parsed = VaultRetrievalSettings.safeParse(request.body);
      if (!parsed.success)
        return reply.code(400).send({ code: "INVALID_RETRIEVAL_SETTINGS" });
      const actor = actorOf(request)!;
      const vaultId = request.params.vaultId;
      const spaceId = await vaultSpace(db, vaultId);
      if (
        !spaceId ||
        !(await canAccess(db, actor.id, spaceId, vaultId, "admin"))
      )
        return reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      const before = await loadVaultRetrievalSettings(db, vaultId);
      await db.pool.query(
        `update vaults
            set retrieval_config=jsonb_set(coalesce(retrieval_config,'{}'::jsonb),
                                           '{settings}',$2::jsonb)
          where id=$1`,
        [vaultId, JSON.stringify(parsed.data)],
      );
      await audit(
        db,
        request,
        "vault.retrieval_settings.update",
        "vault",
        vaultId,
        { vaultId, before, after: parsed.data },
        spaceId,
      );
      return { settings: parsed.data, capabilities };
    },
  );
}
