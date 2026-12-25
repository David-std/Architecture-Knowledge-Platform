import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const COMMIT = /^[0-9a-f]{40}$/u;
const UNKNOWN = "0".repeat(40);

/**
 * The revision of AKP that is running, which every answer records: what the
 * build says, or the one of the repository it runs from. Without either it is
 * recorded as unknown; it is never a reason not to answer.
 */
export function buildCommit(
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const said = environment.AKP_BUILD_COMMIT_SHA?.trim() ?? "";
  if (COMMIT.test(said)) return said;
  if (said)
    throw new Error("AKP_BUILD_COMMIT_SHA must be a commit of 40 characters");
  try {
    const found = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: path.dirname(fileURLToPath(import.meta.url)),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
      windowsHide: true,
    }).trim();
    return COMMIT.test(found) ? found : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}
