// Builds the package people install: one file, without dependencies.
import { spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.dirname(fileURLToPath(import.meta.url));
const output = path.join(root, "dist", "package");
const source = await readFile(path.join(root, "src", "main.ts"), "utf8");
const version = /\.version\("([\d.]+)"\)/u.exec(source)?.[1];
if (!version) throw new Error("CLI_VERSION_NOT_FOUND");

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await build({
  entryPoints: [path.join(root, "src", "main.ts")],
  outfile: path.join(output, "akp.mjs"),
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  define: { AKP_PACKAGED: "true" },
  // CommonJS dependencies ask for Node's modules with require.
  banner: {
    js: '#!/usr/bin/env node\nimport { createRequire as akpRequire } from "node:module";\nconst require = akpRequire(import.meta.url);',
  },
  legalComments: "eof",
});
await writeFile(
  path.join(output, "package.json"),
  `${JSON.stringify(
    {
      name: "akp-cli",
      version,
      description:
        "Ask, add sources, propose and decide in Architecture Knowledge Platform",
      type: "module",
      bin: { akp: "akp.mjs" },
      engines: { node: ">=20" },
      files: ["akp.mjs"],
      license: "SEE LICENSE IN LICENSE",
      keywords: ["mcp", "knowledge", "agents", "cli"],
    },
    null,
    2,
  )}\n`,
);
await copyFile(
  path.join(root, "README.package.md"),
  path.join(output, "README.md"),
);
await copyFile(
  path.join(root, "..", "..", "LICENSE"),
  path.join(output, "LICENSE"),
);
const packed = spawnSync("npm pack --pack-destination ..", {
  cwd: output,
  shell: true,
  encoding: "utf8",
});
if (packed.status !== 0) throw new Error(packed.stderr);
await rename(
  path.join(root, "dist", `akp-cli-${version}.tgz`),
  path.join(root, "dist", "akp-cli.tgz"),
);
