import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { cloneManagedRepository, sha256File } from "./restore-files.mjs";

const scripts = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../ops/public",
);
const work = mkdtempSync(path.join(tmpdir(), "akp-backup-restore-"));
after(() => rmSync(work, { recursive: true, force: true }));

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

/** A managed repository with one proposal that waits for its review. */
function repositoryWithDraft(folder) {
  mkdirSync(folder, { recursive: true });
  git(folder, "init", "-q", "-b", "main");
  git(folder, "commit", "-q", "--allow-empty", "-m", "first");
  git(folder, "update-ref", "refs/heads/draft/one", "HEAD");
  return git(folder, "rev-parse", "HEAD");
}

/** The shell scripts of the node, with their folders and programs here. */
function publicNode(name, programs) {
  const root = path.join(work, name);
  for (const folder of ["bin", "backups", "original", "managed"])
    mkdirSync(path.join(root, folder), { recursive: true });
  for (const [program, body] of Object.entries(programs)) {
    const file = path.join(root, "bin", program);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  }
  for (const script of ["backup.sh", "restore.sh", "node.sh"])
    writeFileSync(
      path.join(root, script),
      readFileSync(path.join(scripts, script), "utf8")
        .replaceAll("/var/lib/akp/managed-knowledge", `${root}/managed`)
        .replaceAll("/backups/", `${root}/backups/`)
        .replaceAll("/tmp/restored", `${root}/restored`)
        .replaceAll(/ \/minio\b/gu, ` ${root}/original`),
    );
  return {
    root,
    run: (script, ...args) =>
      spawnSync("sh", [path.join(root, script), ...args], {
        encoding: "utf8",
        timeout: 20_000,
        env: {
          ...process.env,
          PATH: `${root}/bin:${process.env.PATH}`,
          AKP_BACKUP_KEEP: "1",
          PGDATABASE: "akp",
        },
      }),
  };
}

const onlyShell = {
  skip: process.platform === "win32" && "the public node runs on Linux",
};
// Answers the lock with whoever asks for it, like PostgreSQL.
const psql = `case "$*" in *"insert into"*) echo "$*" | grep -o "backup:[0-9TZ]*" | head -n1 ;; esac`;
// The first rest ends the program that goes on every day.
const sleep = "echo slept $1; kill $PPID";

test("checks a file of more than 2 GiB", async () => {
  const file = path.join(work, "large");
  closeSync(openSync(file, "w"));
  truncateSync(file, 2 ** 31 + 1);
  try {
    assert.match(await sha256File(file), /^[a-f0-9]{64}$/u);
  } finally {
    rmSync(file);
  }
});

test("a restored repository keeps the proposals that wait", () => {
  const original = path.join(work, "original");
  const head = repositoryWithDraft(original);
  const bundle = path.join(work, "knowledge.bundle");
  git(original, "bundle", "create", "-q", bundle, "--all");
  const restored = path.join(work, "restored");
  cloneManagedRepository(bundle, restored);
  assert.equal(git(restored, "rev-parse", "refs/heads/draft/one"), head);
  assert.equal(git(restored, "remote"), "");
});

test(
  "a daily backup that fails is not kept in place of a good one",
  onlyShell,
  () => {
    const node = publicNode("failing", {
      psql,
      sleep,
      pg_dump: 'echo "no space left" >&2; exit 1',
    });
    const good = path.join(node.root, "backups/20260101T000000Z");
    mkdirSync(good);
    const { stdout } = node.run("backup.sh", "every-day");
    assert.match(stdout, /slept 900/u);
    assert.deepEqual(readdirSync(path.join(node.root, "backups")), [
      "20260101T000000Z",
    ]);
  },
);

test(
  "a daily backup takes the place of the oldest and can be restored",
  onlyShell,
  () => {
    const node = publicNode("working", {
      psql,
      sleep,
      pg_dump: 'for last; do :; done; echo dump > "$last"',
      pg_restore: "exit 0",
    });
    const managed = path.join(node.root, "managed");
    const head = repositoryWithDraft(managed);
    writeFileSync(path.join(node.root, "original/file"), "original");
    mkdirSync(path.join(node.root, "backups/20260101T000000Z"));
    const { stdout } = node.run("backup.sh", "every-day");
    assert.match(stdout, /slept 86400/u);
    const kept = readdirSync(path.join(node.root, "backups"));
    assert.equal(kept.length, 1);
    assert.notEqual(kept[0], "20260101T000000Z");

    git(managed, "update-ref", "-d", "refs/heads/draft/one");
    rmSync(path.join(node.root, "original/file"));
    const restored = node.run("restore.sh", kept[0]);
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(git(managed, "rev-parse", "refs/heads/draft/one"), head);
    assert.ok(existsSync(path.join(node.root, "original/file")));
  },
);

test(
  "a node starts again when the restore changed nothing, and only then",
  onlyShell,
  () => {
    for (const [code, starts] of [
      [0, true],
      [3, true],
      [1, false],
    ]) {
      const node = publicNode(`restore-${code}`, {
        docker: `echo "$*" >> "$(dirname "$0")/calls"; case "$*" in *restore.sh*) exit ${code} ;; esac`,
      });
      const { status } = node.run("node.sh", "restore", "20260101T000000Z");
      const calls = readFileSync(path.join(node.root, "bin/calls"), "utf8");
      assert.equal(status, code);
      assert.equal(/ up -d/u.test(calls), starts, calls);
    }
  },
);
