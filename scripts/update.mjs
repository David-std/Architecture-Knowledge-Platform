/**
 * Brings this installation to the newest version:
 *
 *   pnpm akp:update                   with a backup before
 *   pnpm akp:update --without-backup  when you have made one another way
 *
 * It stops at the first thing that fails and says what to do; running it
 * again goes on from there.
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withNewSettings } from "./settings.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
const options = process.argv.slice(2);
const say = (message) => console.log(`\n== ${message}`);
const stop = (message) => {
  console.error(`\n${message}\n`);
  process.exit(1);
};
const git = (...args) =>
  spawnSync("git", args, { encoding: "utf8" }).stdout?.trim() ?? "";
// Each command reads .env by itself; here it would make the compiler believe
// that it works for a developer.
const env = { ...process.env };
function run(what, command, args) {
  // pnpm is a script on Windows; every argument here is written in this file.
  const { status } =
    process.platform === "win32" && command === "pnpm"
      ? spawnSync([command, ...args].join(" "), {
          stdio: "inherit",
          shell: true,
          env,
        })
      : spawnSync(command, args, { stdio: "inherit", env });
  if (status !== 0)
    stop(
      `${what} failed. Nothing after it was done: correct it and run pnpm akp:update again.`,
    );
}

if (!existsSync(".env"))
  stop("There is no .env here: this is a new installation. See the README.");
process.loadEnvFile(".env");

/** Approved knowledge that an earlier version kept in the temporary folder. */
async function leftBehind() {
  const old = path.join(tmpdir(), "akp-managed-knowledge");
  if (
    process.env.AKP_MANAGED_REPO?.trim() ||
    !existsSync(path.join(old, ".git"))
  )
    return null;
  // One compiled before there was another folder only knows the old one.
  const { managedRepositoryFolder } =
    await import("../packages/git-store/dist/index.js").catch(() => ({}));
  const kept = managedRepositoryFolder?.();
  return kept && existsSync(path.join(kept, ".git")) ? null : { old, kept };
}

if (!options.includes("--downloaded")) {
  const api = process.env.AKP_API_URL ?? "http://127.0.0.1:8080";
  const running = await fetch(`${api}/health/liveness`, {
    signal: AbortSignal.timeout(2_000),
  }).then(
    async (response) => /"UP"/u.test(await response.text()),
    () => false,
  );
  if (running) stop("AKP is running. Stop it first, with Ctrl+C.");
  if (git("status", "--porcelain", "--untracked-files=no"))
    stop("There are changes in the files of AKP. Keep or undo them first.");

  if (!options.includes("--without-backup")) {
    const folder = `backups/before-${new Date().toISOString().slice(0, 19).replace(/:/gu, "-")}`;
    say(`Backup in ${folder}`);
    run("Starting the services", "docker", [
      "compose",
      "up",
      "-d",
      "--wait",
      "postgres",
      "minio",
    ]);
    if (spawnSync("pwsh", ["-Version"]).status !== 0)
      stop(
        "The backup needs PowerShell 7 (pwsh). Install it, or make a backup your own way and add --without-backup.",
      );
    const behind = await leftBehind();
    run("The backup", "pwsh", [
      "-NoProfile",
      "-File",
      "scripts/backup.ps1",
      "-OutputDirectory",
      folder,
      ...(behind ? ["-ManagedRepository", behind.old] : []),
    ]);
    console.log(`To go back to it: pnpm restore ${folder} --replace`);
  }

  say("Downloading");
  const before = git("rev-parse", "HEAD");
  run("Downloading", "git", ["pull", "--ff-only"]);
  if (git("rev-parse", "HEAD") === before)
    console.log("It was the newest already; the rest is checked anyway.");
  // The version just downloaded knows best how to finish.
  const rest = spawnSync(
    process.execPath,
    ["scripts/update.mjs", "--downloaded"],
    { stdio: "inherit", env },
  );
  process.exit(rest.status ?? 1);
}

const { text, added } = withNewSettings(
  readFileSync(".env", "utf8"),
  readFileSync(".env.example", "utf8"),
);
if (added.length) {
  say("New settings in .env");
  writeFileSync(".env", text, { mode: 0o600 });
  console.log(added.join("\n"));
  process.loadEnvFile(".env");
}

say("Installing and compiling");
run("Installing", "pnpm", [
  "install",
  "--frozen-lockfile",
  "--strict-peer-dependencies",
]);
run("Compiling", "pnpm", ["build"]);

const behind = await leftBehind();
if (behind) {
  const { old, kept } = behind;
  say(`Moving the approved knowledge out of the temporary folder, to ${kept}`);
  mkdirSync(path.dirname(kept), { recursive: true });
  try {
    renameSync(old, kept);
  } catch {
    // Another disk: copied whole before the first one goes.
    cpSync(old, kept, { recursive: true });
    rmSync(old, { recursive: true, force: true });
  }
}

say("Services and database");
run("Starting the services", "docker", [
  "compose",
  "up",
  "-d",
  "--build",
  "--wait",
  "postgres",
  "minio",
  "extractor",
]);
run("Updating the database", "pnpm", ["akp-operator", "db", "migrate"]);

console.log(
  `\nUpdated to ${git("log", "-1", "--format=%h, %cs")}. Start it with: pnpm start\n`,
);
