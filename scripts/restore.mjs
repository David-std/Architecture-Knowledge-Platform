/**
 * Puts a backup made by scripts/backup.ps1 in this installation:
 *
 *   pnpm restore backups/2026-12-25            an empty installation
 *   pnpm restore backups/2026-12-25 --replace  in place of what there is
 *
 * The services of docker-compose.yml have to be running, and AKP stopped.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cloneManagedRepository, sha256File } from "./restore-files.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stop = (message) => {
  console.error(message);
  process.exit(1);
};
const run = (command, args) =>
  execFileSync(command, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();

const [folder, ...options] = process.argv.slice(2);
if (!folder)
  stop("Say which backup: pnpm restore backups/<folder> [--replace]");
const from = path.resolve(folder);
const manifestFile = path.join(from, "manifest.json");
if (!existsSync(manifestFile)) stop(`There is no backup in ${from}.`);
const manifest = JSON.parse(
  readFileSync(manifestFile, "utf8").replace(/^\uFEFF/u, ""),
);
for (const { name, sha256 } of manifest.files) {
  const file = path.join(from, name);
  if (!existsSync(file) || (await sha256File(file)) !== sha256.toLowerCase())
    stop(`${name} is missing or is not what was saved. Nothing was changed.`);
}

if (existsSync(path.join(root, ".env")))
  process.loadEnvFile(path.join(root, ".env"));
const api = process.env.AKP_API_URL ?? "http://127.0.0.1:8080";
const running = await fetch(`${api}/health/liveness`, {
  signal: AbortSignal.timeout(2_000),
}).then(
  async (response) => /UP|ok/iu.test(await response.text()),
  () => false,
);
if (running) stop("AKP is running. Stop it first, with Ctrl+C.");

const container = (service) =>
  run("docker", ["compose", "ps", "-q", service]) ||
  stop(`Start the services first: docker compose up -d --wait ${service}`);
const postgres = container("postgres");
const minio = container("minio");
const psql = (query) =>
  run("docker", [
    "exec",
    postgres,
    "psql",
    "-U",
    "akp",
    "-d",
    "akp",
    "-Atq",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    query,
  ]);

const { configuredManagedRepository } =
  await import("../packages/git-store/dist/index.js");
const repository = configuredManagedRepository();
const holdsData =
  existsSync(repository) ||
  psql("select 1 from pg_tables where schemaname='public' limit 1") !== "";
if (holdsData && !options.includes("--replace"))
  stop(
    "This installation holds data. Add --replace to lose it and put the backup in its place.",
  );

run("docker", [
  "cp",
  path.join(from, "postgres.dump"),
  `${postgres}:/tmp/akp-restore.dump`,
]);
psql("drop schema public cascade");
psql("create schema public");
run("docker", [
  "exec",
  postgres,
  "pg_restore",
  "-U",
  "akp",
  "-d",
  "akp",
  "--no-owner",
  "--exit-on-error",
  "/tmp/akp-restore.dump",
]);
run("docker", ["exec", postgres, "rm", "-f", "/tmp/akp-restore.dump"]);
console.log("Database restored.");

// With the storage stopped, from a container that sees its volume.
const image = run("docker", ["inspect", "-f", "{{.Config.Image}}", postgres]);
run("docker", ["stop", minio]);
try {
  const helper = run("docker", [
    "create",
    "--volumes-from",
    minio,
    "--entrypoint",
    "sh",
    image,
    "-c",
    "find /data -mindepth 1 -delete && tar -xf /tmp/minio-data.tar -C /data",
  ]);
  try {
    run("docker", [
      "cp",
      path.join(from, "minio-data.tar"),
      `${helper}:/tmp/minio-data.tar`,
    ]);
    run("docker", ["start", "-a", helper]);
  } finally {
    run("docker", ["rm", "-f", helper]);
  }
} finally {
  run("docker", ["start", minio]);
}
console.log("Original files restored.");

const bundle = path.join(from, "managed-knowledge.bundle");
if (existsSync(bundle)) {
  if (existsSync(repository)) {
    const aside = `${repository}.before-${new Date().toISOString().replace(/[:.]/gu, "-")}`;
    renameSync(repository, aside);
    console.log(`The approved knowledge there was is now in ${aside}`);
  }
  await mkdir(path.dirname(repository), { recursive: true });
  cloneManagedRepository(bundle, repository);
  console.log(`Approved knowledge restored in ${repository}`);
} else console.log("The backup has no approved knowledge.");

// A backup of an earlier version has the tables of that version.
console.log(
  run(process.execPath, [
    path.join(root, "node_modules/tsx/dist/cli.mjs"),
    path.join(root, "apps/cli/src/operator/main.ts"),
    "db",
    "migrate",
  ]) || "The database is of this version.",
);

console.log(
  "\nRestored. Run `pnpm start`. If a base does not say “Al día”, rebuild its index in its settings.",
);
