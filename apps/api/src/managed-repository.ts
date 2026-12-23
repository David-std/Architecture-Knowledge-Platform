import { tmpdir } from "node:os";
import path from "node:path";
import {
  GitKnowledgeStore,
  canonicalRepositoryPath,
  repositoryPublicationKey,
} from "@akp/git-store";
import {
  readVaultManagedRoot,
  type Postgres,
  withManagedRepositoryDraftLock,
} from "@akp/postgres";

/** How long an API draft operation waits for running repository maintenance. */
const DRAFT_LOCK_WAIT_MS = 30_000;

/**
 * The managed Git repository that holds approved knowledge, checked to lie
 * outside every read-only vault. Every route reads it through this function.
 */
export function managedRepositoryPath(): string {
  const managed =
    process.env.AKP_MANAGED_REPO ||
    path.join(tmpdir(), "akp-managed-knowledge");
  assertManagedRepositoryBoundary(managed);
  return managed;
}

/**
 * The managed repository seen from one base: its own folder, so that no base
 * reads or writes another one's files.
 */
export async function knowledgeStoreOf(
  db: Postgres,
  vaultId: string,
): Promise<GitKnowledgeStore> {
  return new GitKnowledgeStore(managedRepositoryPath(), {
    root: await readVaultManagedRoot(db, vaultId),
  });
}

/**
 * Run an operation that creates, writes or removes draft branches of a
 * managed repository. It never overlaps repository maintenance.
 */
export function withManagedRepositoryDraft<T>(
  db: Postgres,
  repositoryPath: string,
  operation: () => Promise<T>,
): Promise<T> {
  return withManagedRepositoryDraftLock(
    db,
    repositoryPublicationKey(repositoryPath),
    operation,
    { waitMs: DRAFT_LOCK_WAIT_MS },
  );
}

function pathsOverlap(left: string, right: string): boolean {
  const relativeLeft = path.relative(left, right);
  const relativeRight = path.relative(right, left);
  return (
    relativeLeft === "" ||
    relativeRight === "" ||
    (!relativeLeft.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativeLeft)) ||
    (!relativeRight.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativeRight))
  );
}

/** The managed publication repository must be separate from the read-only
 * canonical vault. Resolve existing symlinks before checking so aliases cannot
 * silently turn a Git publication into a vault write. */
export function assertManagedRepositoryBoundary(
  repositoryPath: string,
  vaultPath = process.env.AKP_VAULT_PATH,
): void {
  if (!vaultPath) return;
  const repository = canonicalRepositoryPath(repositoryPath);
  const vault = canonicalRepositoryPath(vaultPath);
  if (pathsOverlap(repository, vault)) {
    throw new Error(
      "MANAGED_REPOSITORY_OVERLAPS_READ_ONLY_VAULT: configure AKP_MANAGED_REPO outside AKP_VAULT_PATH.",
    );
  }
}
