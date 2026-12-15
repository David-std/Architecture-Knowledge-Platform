import { execFile } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import {
  GitCommandTimeoutError,
  GitKnowledgeStore,
  ManagedRepositoryUnavailableError,
  inspectManagedRepositoryHealth,
} from "../src/index.js";

vi.setConfig({ testTimeout: 60_000 });

const execFileAsync = promisify(execFile);
const author = ["Architecture Knowledge Platform", "akp@localhost"] as const;

async function git(workingTree: string, args: string[]): Promise<string> {
  return (
    await execFileAsync("git", ["-C", workingTree, ...args])
  ).stdout.trim();
}

async function configValue(
  workingTree: string,
  key: string,
): Promise<string | null> {
  return git(workingTree, ["config", "--local", "--get", key]).catch(
    () => null,
  );
}

async function exists(target: string): Promise<boolean> {
  return access(target).then(
    () => true,
    () => false,
  );
}

async function managedRepository(label: string) {
  const container = await mkdtemp(
    path.join(tmpdir(), `akp-liveness-${label}-`),
  );
  const repository = path.join(container, "managed");
  const store = new GitKnowledgeStore(repository);
  const base = await store.ensureRepository(...author);
  return { repository, store, base };
}

async function unavailableProblems(action: Promise<unknown>) {
  const error = await action.then(
    () => null,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(ManagedRepositoryUnavailableError);
  return error as ManagedRepositoryUnavailableError;
}

describe("managed repository housekeeping configuration", () => {
  it("disables automatic gc and maintenance when it creates a repository", async () => {
    const { repository } = await managedRepository("create");
    expect(await configValue(repository, "gc.auto")).toBe("0");
    expect(await configValue(repository, "maintenance.auto")).toBe("false");
  });

  it("restores the configuration when it opens an existing repository", async () => {
    const { repository } = await managedRepository("open");
    await git(repository, ["config", "gc.auto", "6700"]);
    await git(repository, ["config", "--unset", "maintenance.auto"]);

    await new GitKnowledgeStore(repository).ensureRepository(...author);

    expect(await configValue(repository, "gc.auto")).toBe("0");
    expect(await configValue(repository, "maintenance.auto")).toBe("false");
  });
});

describe("managed repository damage detection", () => {
  it("names a repository whose refs directory an interrupted gc removed, and repairs it", async () => {
    const { repository, store, base } = await managedRepository("refs");
    const draft = await store.createDraftBranch("kept-draft", base);
    await store.writeDraftFile("note.md", "# kept\n");
    const draftHead = await store.commitAll("kept draft", ...author);
    // Every ref is packed, as gc does, before the refs directory disappears.
    await git(repository, ["pack-refs", "--all"]);
    await rm(path.join(repository, ".git", "refs"), {
      recursive: true,
      force: true,
    });

    const health = await inspectManagedRepositoryHealth(repository);
    expect(health.status).toBe("DAMAGED");
    expect(health.problems).toContain("REFS_DIRECTORY_MISSING");

    const reopened = new GitKnowledgeStore(repository);
    const onOpen = await unavailableProblems(
      reopened.ensureRepository(...author),
    );
    expect(onOpen.code).toBe("MANAGED_REPOSITORY_DAMAGED");
    expect(onOpen.problems).toContain("REFS_DIRECTORY_MISSING");
    // A plain read reports the damage too instead of a generic root error.
    const onRead = await unavailableProblems(reopened.revision());
    expect(onRead.code).toBe("MANAGED_REPOSITORY_DAMAGED");

    const repaired = await reopened.repairInterruptedGc();
    expect(repaired.status).toBe("HEALTHY");
    expect(await reopened.revision()).toBe(base);
    expect(await git(repository, ["rev-parse", draft])).toBe(draftHead);
    await reopened.cleanupDraft(draft);
  });

  it("reports a stale gc.pid as damage and a live one as a running gc", async () => {
    const { repository, store } = await managedRepository("gc-pid");
    const gcPid = path.join(repository, ".git", "gc.pid");

    await writeFile(gcPid, `2147483646 ${hostname()}`, "utf8");
    const stale = await unavailableProblems(store.assertHealthy());
    expect(stale.code).toBe("MANAGED_REPOSITORY_DAMAGED");
    expect(stale.problems).toEqual(["STALE_GC_PID"]);

    await writeFile(gcPid, `${process.pid} ${hostname()}`, "utf8");
    const live = await unavailableProblems(store.assertHealthy());
    expect(live.code).toBe("MANAGED_REPOSITORY_BUSY");
    expect(live.problems).toEqual(["GC_IN_PROGRESS"]);
    // A running gc is not repaired away.
    await expect(store.repairInterruptedGc()).rejects.toBeInstanceOf(
      ManagedRepositoryUnavailableError,
    );

    await writeFile(gcPid, `2147483646 ${hostname()}`, "utf8");
    expect((await store.repairInterruptedGc()).status).toBe("HEALTHY");
    expect(await exists(gcPid)).toBe(false);
  });

  it("refuses to repair a repository whose objects are gone", async () => {
    const { repository, store } = await managedRepository("objects");
    await rm(path.join(repository, ".git", "objects"), {
      recursive: true,
      force: true,
    });
    const refused = await unavailableProblems(store.repairInterruptedGc());
    expect(refused.problems).toContain("OBJECTS_DIRECTORY_MISSING");
  });
});

describe("draft residue cleanup", () => {
  it("removes unretained draft branches and worktrees within the limit", async () => {
    const { repository, store, base } = await managedRepository("prune");
    for (const review of ["published", "rejected", "pending", "abandoned"]) {
      await store.createDraftBranch(review, base);
      await store.writeDraftFile(`${review}.md`, `# ${review}\n`);
      await store.commitAll(review, ...author);
    }
    const retain = new Set(["draft/pending"]);

    const first = await store.pruneDraftBranches({ retain, limit: 2 });
    expect(first.removed).toEqual(["draft/abandoned", "draft/published"]);
    expect(first).toMatchObject({ retained: 1, remaining: 1 });

    const second = await store.pruneDraftBranches({ retain, limit: 10 });
    expect(second.removed).toEqual(["draft/rejected"]);
    expect(second).toMatchObject({ retained: 1, remaining: 0 });

    expect(await store.listDraftBranches()).toEqual(["draft/pending"]);
    const drafts = `${repository}-drafts`;
    for (const removed of ["published", "rejected", "abandoned"]) {
      expect(await exists(path.join(drafts, removed))).toBe(false);
    }
    expect(await exists(path.join(drafts, "pending"))).toBe(true);
    const worktrees = await git(repository, [
      "worktree",
      "list",
      "--porcelain",
    ]);
    expect(worktrees.match(/^worktree /gmu)).toHaveLength(2);
  });

  it("prunes and gcs in the foreground and leaves a healthy repository", async () => {
    const { repository, store, base } = await managedRepository("maintain");
    await store.createDraftBranch("done", base);
    await store.commitAll("done", ...author);

    const result = await store.runMaintenance({
      retain: new Set(),
      pruneLimit: 10,
    });

    expect(result.draftsPruned.removed).toEqual(["draft/done"]);
    expect(result.health.status).toBe("HEALTHY");
    expect(await exists(path.join(repository, ".git", "gc.pid"))).toBe(false);
    expect(await exists(path.join(repository, ".git", "refs", "heads"))).toBe(
      true,
    );
    expect(await store.revision()).toBe(base);
  });
});

describe("Git child process bounds", () => {
  it("kills a Git child that outlives its timeout", async () => {
    const { repository } = await managedRepository("timeout");
    const store = new GitKnowledgeStore(repository, { commandTimeoutMs: 500 });
    // `hash-object --stdin` waits for input that never arrives.
    const hung = (
      store as unknown as { execGit(args: string[]): Promise<unknown> }
    ).execGit(["-C", repository, "hash-object", "--stdin"]);
    await expect(hung).rejects.toMatchObject({ code: "GIT_COMMAND_TIMEOUT" });
  });

  it("kills a Git child when its signal aborts", async () => {
    const { repository } = await managedRepository("abort");
    const controller = new AbortController();
    const store = new GitKnowledgeStore(repository, {
      signal: controller.signal,
    });
    const hung = (
      store as unknown as { execGit(args: string[]): Promise<unknown> }
    ).execGit(["-C", repository, "hash-object", "--stdin"]);
    setTimeout(() => controller.abort(), 200);
    const error = await hung.then(
      () => null,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(GitCommandTimeoutError);
    expect((error as GitCommandTimeoutError).code).toBe("GIT_COMMAND_ABORTED");
    await expect(store.revision()).rejects.toMatchObject({
      code: "GIT_COMMAND_ABORTED",
    });
  });
});
