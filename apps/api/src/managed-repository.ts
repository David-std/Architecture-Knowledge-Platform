import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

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

export function repositoryPublicationKey(repositoryPath: string): string {
  const resolved = canonicalLocalPath(repositoryPath);
  return createHash("sha256").update(resolved).digest("hex");
}

function canonicalLocalPath(candidate: string): string {
  let resolved: string;
  try {
    resolved = realpathSync.native(candidate);
  } catch {
    resolved = path.resolve(candidate);
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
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
  const repository = canonicalLocalPath(repositoryPath);
  const vault = canonicalLocalPath(vaultPath);
  if (pathsOverlap(repository, vault)) {
    throw new Error(
      "MANAGED_REPOSITORY_OVERLAPS_READ_ONLY_VAULT: configure AKP_MANAGED_REPO outside AKP_VAULT_PATH.",
    );
  }
}
