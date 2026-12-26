import { existsSync } from "node:fs";
import path from "node:path";

/** The nearest folder above that is the root of the repository. */
export function repositoryRoot(from: string): string | null {
  for (let folder = path.resolve(from); ; folder = path.dirname(folder)) {
    if (existsSync(path.join(folder, "pnpm-workspace.yaml"))) return folder;
    if (path.dirname(folder) === folder) return null;
  }
}

/**
 * Reads the `.env` at the root of the repository, the same for every process
 * and whether it runs compiled or not. What is already set wins.
 */
export function loadRepositoryEnvironment(from: string): void {
  const root = repositoryRoot(from);
  const file = root && path.join(root, ".env");
  if (file && existsSync(file)) process.loadEnvFile(file);
}
