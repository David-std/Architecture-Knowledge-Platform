import { tmpdir } from "node:os";
import path from "node:path";
import { assertManagedRepositoryBoundary } from "./projections.js";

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
