import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import type { NextConfig } from "next";

// Next executes this workspace script with `apps/web` as its working
// directory. Avoid `import.meta` here because the package intentionally uses
// Next's CommonJS-compatible config loading during `tsc --noEmit`.
const repositoryRoot = path.resolve(process.cwd(), "../..");

// The same settings as the API and the worker, from the root. What is already
// set wins, and PORT is of the API.
const settings = path.join(repositoryRoot, ".env");
if (existsSync(settings))
  for (const [name, value] of Object.entries(
    parseEnv(readFileSync(settings, "utf8")),
  ))
    if (/^(?:NEXT_PUBLIC_)?AKP_/u.test(name)) process.env[name] ??= value;

const config: NextConfig = {
  allowedDevOrigins: ["127.0.0.1"],
  // A Team Context Node ships the web surface as a container. Standalone
  // output traces exactly the workspace files the server needs instead of
  // requiring the whole monorepo install at runtime.
  output: "standalone",
  outputFileTracingRoot: repositoryRoot,
  turbopack: {
    root: repositoryRoot,
  },
};

export default config;
