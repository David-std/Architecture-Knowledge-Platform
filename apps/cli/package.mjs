// Builds the package people install: without dependencies, and with the
// language readers apart so that only the command that needs them loads them.
import { spawnSync } from "node:child_process";
import {
  copyFile,
  cp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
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
  outdir: output,
  entryNames: "akp",
  chunkNames: "akp-[hash]",
  outExtension: { ".js": ".mjs" },
  splitting: true,
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  define: { AKP_PACKAGED: "true" },
  // CommonJS dependencies ask for Node's modules with require, and where they are.
  banner: {
    js: '#!/usr/bin/env node\nimport { createRequire as akpRequire } from "node:module";\nimport { fileURLToPath as akpPath } from "node:url";\nconst require = akpRequire(import.meta.url), __filename = akpPath(import.meta.url), __dirname = akpPath(new URL(".", import.meta.url));',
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
      files: ["*.mjs", "lib", "templates"],
      license: "SEE LICENSE IN LICENSE",
      keywords: ["mcp", "knowledge", "agents", "cli"],
    },
    null,
    2,
  )}\n`,
);
// The compiler checks against these; without them no built-in type resolves.
const compiler = path.dirname(
  createRequire(
    path.join(root, "..", "..", "packages", "code-map", "package.json"),
  ).resolve("typescript"),
);
await mkdir(path.join(output, "lib"));
for (const file of await readdir(compiler))
  if (/^lib\..*\.d\.ts$/u.test(file))
    await copyFile(path.join(compiler, file), path.join(output, "lib", file));
await copyFile(
  path.join(compiler, "..", "LICENSE.txt"),
  path.join(output, "lib", "LICENSE.typescript.txt"),
);
await cp(path.join(root, "templates"), path.join(output, "templates"), {
  recursive: true,
});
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
