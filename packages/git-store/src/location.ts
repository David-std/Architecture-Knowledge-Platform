import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

function installationRoot(): string | null {
  for (let folder = process.cwd(); ; folder = path.dirname(folder)) {
    if (existsSync(path.join(folder, "pnpm-workspace.yaml"))) return folder;
    if (path.dirname(folder) === folder) return null;
  }
}

/** That folder, whether or not there is anything in it. */
export function managedRepositoryFolder(
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const chosen = environment.AKP_MANAGED_REPO?.trim();
  if (chosen) return path.resolve(chosen);
  const root = installationRoot();
  const installation = root
    ? `${path.basename(root)}-${createHash("sha256").update(root.toLowerCase()).digest("hex").slice(0, 8)}`
    : "default";
  return path.join(homedir(), ".akp", installation, "knowledge");
}

/**
 * Where approved knowledge is kept: `AKP_MANAGED_REPO`, or a folder of the
 * person who runs it, one for each installation. Never the temporary folder,
 * which the system empties, nor inside the installation, which is itself a
 * Git repository.
 */
export function configuredManagedRepository(
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const folder = managedRepositoryFolder(environment);
  if (environment.AKP_MANAGED_REPO?.trim()) return folder;
  const before = path.join(tmpdir(), "akp-managed-knowledge");
  if (
    existsSync(path.join(before, ".git")) &&
    !existsSync(path.join(folder, ".git"))
  )
    throw new Error(
      `MANAGED_REPOSITORY_IN_TEMPORARY_FOLDER: earlier versions kept approved knowledge in ${before}. ` +
        `Run pnpm akp:update, which moves it to ${folder}, or say where it is with AKP_MANAGED_REPO. If it is not of this installation, delete it.`,
    );
  return folder;
}
