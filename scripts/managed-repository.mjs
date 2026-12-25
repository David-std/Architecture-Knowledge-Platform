/**
 * Prints where this installation keeps its approved knowledge, with the
 * settings of .env, for scripts that are not written in JavaScript.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (existsSync(path.join(root, ".env")))
  process.loadEnvFile(path.join(root, ".env"));
const { configuredManagedRepository } =
  await import("../packages/git-store/dist/index.js");
process.stdout.write(configuredManagedRepository());
