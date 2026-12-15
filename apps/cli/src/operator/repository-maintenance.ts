import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  GitKnowledgeStore,
  inspectManagedRepositoryHealth,
  repositoryPublicationKey,
  type ManagedRepositoryHealth,
  type MaintenanceResult,
} from "@akp/git-store";
import {
  listRetainedDraftBranches,
  withManagedRepositoryMaintenanceLock,
  type Postgres,
} from "@akp/postgres";

export const DEFAULT_DRAFT_PRUNE_LIMIT = 500;

/** The managed repository this node publishes into (AKP_MANAGED_REPO). */
export function configuredManagedRepository(
  environment: NodeJS.ProcessEnv = process.env,
): string {
  return path.resolve(
    environment.AKP_MANAGED_REPO ||
      path.join(tmpdir(), "akp-managed-knowledge"),
  );
}

export function checkManagedRepository(
  repositoryPath: string,
): Promise<ManagedRepositoryHealth> {
  return inspectManagedRepositoryHealth(repositoryPath);
}

/**
 * Prune draft residue and gc the managed repository while no draft
 * operation, publication, rollback or backup uses it. Refuses with
 * REPOSITORY_BUSY_DRAFTS or REPOSITORY_BUSY_PUBLICATION instead of waiting.
 */
export async function maintainManagedRepository(
  db: Postgres,
  repositoryPath: string,
  options: { pruneLimit: number; gcTimeoutMs?: number },
): Promise<MaintenanceResult> {
  return withManagedRepositoryMaintenanceLock(
    db,
    repositoryPublicationKey(repositoryPath),
    `maintenance:${randomUUID()}`,
    async (signal) => {
      const store = new GitKnowledgeStore(repositoryPath, { signal });
      const retain = await listRetainedDraftBranches(db);
      return store.runMaintenance({
        retain,
        pruneLimit: options.pruneLimit,
        ...(options.gcTimeoutMs === undefined
          ? {}
          : { gcTimeoutMs: options.gcTimeoutMs }),
      });
    },
  );
}

/**
 * Repair the damage of an interrupted gc (missing refs directories, a
 * stale gc.pid) under the maintenance lock. Other damage is refused.
 */
export async function repairManagedRepository(
  db: Postgres,
  repositoryPath: string,
): Promise<ManagedRepositoryHealth> {
  return withManagedRepositoryMaintenanceLock(
    db,
    repositoryPublicationKey(repositoryPath),
    `repair:${randomUUID()}`,
    (signal) =>
      new GitKnowledgeStore(repositoryPath, { signal }).repairInterruptedGc(),
  );
}
