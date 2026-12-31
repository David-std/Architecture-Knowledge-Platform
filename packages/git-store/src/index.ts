export {
  configuredManagedRepository,
  managedRepositoryFolder,
} from "./location.js";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { promisify } from "node:util";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

const exec = promisify(execFile);

/**
 * Configuration every Git command AKP runs carries on its command line.
 * Automatic gc and background maintenance must never start inside an
 * operation: with thousands of draft branches and linked worktrees an
 * automatic gc can run for a long time, hold Git's locks and, interrupted,
 * leave the repository without its refs directory. Housekeeping runs only
 * through the explicit, locked `runMaintenance` operation.
 */
const NO_AUTOMATIC_HOUSEKEEPING = [
  "-c",
  "gc.auto=0",
  "-c",
  "maintenance.auto=false",
] as const;

/** Repository configuration AKP writes when it creates or opens the repository. */
const MANAGED_REPOSITORY_CONFIG: ReadonlyArray<readonly [string, string]> = [
  ["gc.auto", "0"],
  ["maintenance.auto", "false"],
];

export const DEFAULT_GIT_COMMAND_TIMEOUT_MS = 120_000;
export const DEFAULT_GIT_MAINTENANCE_TIMEOUT_MS = 30 * 60_000;
/** Git itself treats a gc.pid older than this as abandoned. */
const GC_PID_STALE_AFTER_MS = 12 * 60 * 60_000;

/** A Git child process that exceeded its timeout or was aborted and was killed. */
export class GitCommandTimeoutError extends Error {
  readonly code: "GIT_COMMAND_TIMEOUT" | "GIT_COMMAND_ABORTED";

  constructor(code: "GIT_COMMAND_TIMEOUT" | "GIT_COMMAND_ABORTED") {
    super(code);
    this.name = "GitCommandTimeoutError";
    this.code = code;
  }
}

export type ManagedRepositoryProblem =
  | "GIT_DIRECTORY_MISSING"
  | "HEAD_MISSING"
  | "OBJECTS_DIRECTORY_MISSING"
  | "REFS_DIRECTORY_MISSING"
  | "REFS_HEADS_DIRECTORY_MISSING"
  | "REFS_TAGS_DIRECTORY_MISSING"
  | "STALE_GC_PID"
  | "GC_IN_PROGRESS";

export interface ManagedRepositoryHealth {
  status: "ABSENT" | "HEALTHY" | "DAMAGED" | "BUSY";
  /** The directory holding HEAD, objects and refs (the common Git directory). */
  gitDirectory: string | null;
  problems: ManagedRepositoryProblem[];
}

/**
 * The managed repository is structurally damaged (for example its refs
 * directory is missing after an interrupted gc) or a gc is running in it.
 * Operations refuse to continue instead of failing every job or hanging; the
 * repair is documented in the local operations runbook.
 */
export class ManagedRepositoryUnavailableError extends Error {
  readonly code: "MANAGED_REPOSITORY_DAMAGED" | "MANAGED_REPOSITORY_BUSY";
  readonly problems: ManagedRepositoryProblem[];

  constructor(health: ManagedRepositoryHealth) {
    const code =
      health.status === "BUSY"
        ? "MANAGED_REPOSITORY_BUSY"
        : "MANAGED_REPOSITORY_DAMAGED";
    super(`${code}: ${health.problems.join(",")}`);
    this.name = "ManagedRepositoryUnavailableError";
    this.code = code;
    this.problems = [...health.problems];
  }
}

async function entryKind(
  target: string,
): Promise<"file" | "directory" | "other" | null> {
  try {
    const info = await lstat(target);
    if (info.isDirectory()) return "directory";
    if (info.isFile()) return "file";
    return "other";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Resolve the common Git directory of a work tree (main or linked). */
async function commonGitDirectory(
  workingTree: string,
): Promise<string | null | "INVALID"> {
  const marker = path.join(workingTree, ".git");
  const kind = await entryKind(marker);
  if (kind === null) return null;
  if (kind === "directory") return marker;
  if (kind !== "file") return "INVALID";
  const pointer = /^gitdir:\s*(.+)\s*$/mu.exec(await readFile(marker, "utf8"));
  if (!pointer?.[1]) return "INVALID";
  const worktreeGitDirectory = path.resolve(workingTree, pointer[1].trim());
  try {
    const common = (
      await readFile(path.join(worktreeGitDirectory, "commondir"), "utf8")
    ).trim();
    return path.resolve(worktreeGitDirectory, common);
  } catch {
    return worktreeGitDirectory;
  }
}

function gcProcessAlive(content: string, modifiedAtMs: number): boolean {
  if (Date.now() - modifiedAtMs > GC_PID_STALE_AFTER_MS) return false;
  const [pidText, owner] = content.trim().split(/\s+/u);
  const pid = Number(pidText);
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  // A gc started on another host cannot be checked from here; Git's own
  // twelve-hour rule applies to it.
  if (owner && owner !== hostname()) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Inspect the managed repository's structure on disk without running Git,
 * which cannot even recognise a repository whose refs directory is gone.
 */
export async function inspectManagedRepositoryHealth(
  repositoryPath: string,
): Promise<ManagedRepositoryHealth> {
  const workingTree = path.resolve(repositoryPath);
  const gitDirectory = await commonGitDirectory(workingTree);
  if (gitDirectory === null) {
    return { status: "ABSENT", gitDirectory: null, problems: [] };
  }
  if (gitDirectory === "INVALID") {
    return {
      status: "DAMAGED",
      gitDirectory: null,
      problems: ["GIT_DIRECTORY_MISSING"],
    };
  }
  const problems: ManagedRepositoryProblem[] = [];
  if ((await entryKind(gitDirectory)) !== "directory") {
    problems.push("GIT_DIRECTORY_MISSING");
  } else {
    if ((await entryKind(path.join(gitDirectory, "HEAD"))) !== "file")
      problems.push("HEAD_MISSING");
    if ((await entryKind(path.join(gitDirectory, "objects"))) !== "directory")
      problems.push("OBJECTS_DIRECTORY_MISSING");
    if ((await entryKind(path.join(gitDirectory, "refs"))) !== "directory") {
      problems.push("REFS_DIRECTORY_MISSING");
    } else {
      if (
        (await entryKind(path.join(gitDirectory, "refs", "heads"))) !==
        "directory"
      )
        problems.push("REFS_HEADS_DIRECTORY_MISSING");
      if (
        (await entryKind(path.join(gitDirectory, "refs", "tags"))) !==
        "directory"
      )
        problems.push("REFS_TAGS_DIRECTORY_MISSING");
    }
    const gcPid = path.join(gitDirectory, "gc.pid");
    if ((await entryKind(gcPid)) === "file") {
      const [content, info] = await Promise.all([
        readFile(gcPid, "utf8").catch(() => ""),
        stat(gcPid),
      ]);
      problems.push(
        gcProcessAlive(content, info.mtimeMs)
          ? "GC_IN_PROGRESS"
          : "STALE_GC_PID",
      );
    }
  }
  const damaged = problems.some((problem) => problem !== "GC_IN_PROGRESS");
  return {
    status: damaged ? "DAMAGED" : problems.length ? "BUSY" : "HEALTHY",
    gitDirectory: gitDirectory,
    problems,
  };
}

/** A local path with symlinks resolved, lower-cased on Windows. */
export function canonicalRepositoryPath(candidate: string): string {
  let resolved: string;
  try {
    resolved = realpathSync.native(candidate);
  } catch {
    resolved = path.resolve(candidate);
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * The key that serializes publication, backup and maintenance of one managed
 * repository across processes: one repository can serve several spaces.
 */
export function repositoryPublicationKey(repositoryPath: string): string {
  return createHash("sha256")
    .update(canonicalRepositoryPath(repositoryPath))
    .digest("hex");
}

interface GitExecOptions {
  timeoutMs?: number;
  /** Written to the child's stdin, which is then closed. */
  input?: string;
  env?: NodeJS.ProcessEnv;
}

export interface GitKnowledgeStoreOptions {
  /** Every Git child process is killed after this long. */
  commandTimeoutMs?: number;
  /** Aborting kills the running Git child process. */
  signal?: AbortSignal;
  /**
   * In the managed repository, the folder of one base (`bases/<id>`), or ''
   * for a base kept at the repository root. Paths are given and returned
   * relative to it, and nothing of another base can be read, written or
   * listed. Left out, the store works on the whole of any repository.
   */
  root?: string;
}

/** Where bases with a folder of their own live; never part of the root. */
const BASES_FOLDER = "bases";

export interface DraftPruneResult {
  removed: string[];
  retained: number;
  /** Removable drafts left for a later run because of the limit. */
  remaining: number;
}

export interface LegacyDraftWorktreeResult {
  /** Branches whose linked worktree was removed; the branch is kept. */
  detached: string[];
  kept: Array<{
    branch: string | null;
    reason:
      | "UNCOMMITTED_CHANGES"
      | "DETACHED_HEAD"
      | "HEAD_NOT_ON_BRANCH"
      | "UNREADABLE"
      | "REMOVE_REFUSED";
  }>;
  /** Legacy draft worktrees left for a later run because of the limit. */
  remaining: number;
}

export interface MaintenanceResult {
  legacyWorktrees: LegacyDraftWorktreeResult;
  draftsPruned: DraftPruneResult;
  gc: "COMPLETED";
  health: ManagedRepositoryHealth;
}

/** Undoing a publication would undo part of a later one. Nothing changed. */
export class RollbackConflictError extends Error {
  readonly code = "ROLLBACK_CONFLICT";

  constructor(commit: string, cause: unknown) {
    super(`ROLLBACK_CONFLICT: ${commit}`, { cause });
    this.name = "RollbackConflictError";
  }
}

export class GitKnowledgeFileNotFoundError extends Error {
  constructor(revision: string, relativePath: string) {
    super(
      `Knowledge file is absent from revision ${revision}: ${relativePath}`,
    );
    this.name = "GitKnowledgeFileNotFoundError";
  }
}

function gitFailureText(error: unknown): string {
  const failure = error as Error & { stderr?: string; stdout?: string };
  return [failure?.message, failure?.stderr, failure?.stdout].join("\n");
}

function isMissingGitPathError(error: unknown): boolean {
  const detail = gitFailureText(error);
  return /path .* does not exist|exists on disk, but not in|path .* not in .* tree/i.test(
    detail,
  );
}

export class GitKnowledgeStore {
  /** The draft this store writes to: its ref, last commit and unwritten files. */
  private activeDraft: {
    branch: string;
    head: string;
    /** File content to write, or null to remove the path. */
    pending: Map<string, string | null>;
  } | null = null;

  private repositoryPath: string;

  private readonly commandTimeoutMs: number;

  private readonly signal: AbortSignal | undefined;

  private housekeepingConfigured = false;

  private readonly root: string | null;

  constructor(repositoryPath: string, options: GitKnowledgeStoreOptions = {}) {
    this.repositoryPath = path.resolve(repositoryPath);
    const timeout = options.commandTimeoutMs ?? DEFAULT_GIT_COMMAND_TIMEOUT_MS;
    if (!Number.isSafeInteger(timeout) || timeout < 1) {
      throw new Error("GIT_COMMAND_TIMEOUT_INVALID");
    }
    this.commandTimeoutMs = timeout;
    this.signal = options.signal;
    this.root = options.root ?? null;
    if (this.root && !/^bases\/[0-9a-f-]{36}$/u.test(this.root))
      throw new Error("MANAGED_ROOT_INVALID");
  }

  /** The same repository seen from one base's folder. */
  scoped(root: string): GitKnowledgeStore {
    return new GitKnowledgeStore(this.repositoryPath, {
      commandTimeoutMs: this.commandTimeoutMs,
      ...(this.signal ? { signal: this.signal } : {}),
      root,
    });
  }

  /** Inspect the managed repository on disk; see inspectManagedRepositoryHealth. */
  health(): Promise<ManagedRepositoryHealth> {
    return inspectManagedRepositoryHealth(this.repositoryPath);
  }

  /**
   * Refuse to operate on a damaged repository or one in which a gc runs.
   * An absent repository is acceptable: ensureRepository creates it.
   */
  async assertHealthy(): Promise<ManagedRepositoryHealth> {
    const health = await this.health();
    if (health.status === "DAMAGED" || health.status === "BUSY") {
      throw new ManagedRepositoryUnavailableError(health);
    }
    return health;
  }

  private gitEnvironment(): NodeJS.ProcessEnv {
    const environment = { ...process.env };
    // A caller's Git environment must not redirect commands away from the
    // requested worktree. Linked worktrees resolve their metadata through the
    // .git file and do not need these overrides.
    delete environment.GIT_DIR;
    delete environment.GIT_WORK_TREE;
    delete environment.GIT_COMMON_DIR;
    delete environment.GIT_INDEX_FILE;
    delete environment.GIT_OBJECT_DIRECTORY;
    delete environment.GIT_ALTERNATE_OBJECT_DIRECTORIES;
    // A Git child must never wait for a credential prompt.
    environment.GIT_TERMINAL_PROMPT = "0";
    // Its messages are read below (a missing path, not a repository), so they
    // must not depend on the language of the machine.
    environment.LC_ALL = "C";
    environment.LANGUAGE = "";
    return environment;
  }

  private async execGit(args: string[], options: GitExecOptions = {}) {
    if (this.signal?.aborted) {
      throw new GitCommandTimeoutError("GIT_COMMAND_ABORTED");
    }
    try {
      const pending = exec("git", [...NO_AUTOMATIC_HOUSEKEEPING, ...args], {
        env: { ...this.gitEnvironment(), ...(options.env ?? {}) },
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
        timeout: options.timeoutMs ?? this.commandTimeoutMs,
        killSignal: "SIGKILL",
        ...(this.signal ? { signal: this.signal } : {}),
      });
      if (options.input !== undefined) pending.child.stdin?.end(options.input);
      return await pending;
    } catch (error) {
      const failure = error as NodeJS.ErrnoException & {
        killed?: boolean;
        signal?: string | null;
      };
      if (failure.name === "AbortError" || this.signal?.aborted) {
        throw new GitCommandTimeoutError("GIT_COMMAND_ABORTED");
      }
      if (failure.killed && failure.signal) {
        throw new GitCommandTimeoutError("GIT_COMMAND_TIMEOUT");
      }
      throw error;
    }
  }

  /**
   * Write the no-automatic-housekeeping configuration into the repository
   * once per store, so Git commands run outside AKP (an operator's shell, a
   * backup script) do not start an automatic gc either.
   */
  private async configureHousekeeping(): Promise<void> {
    if (this.housekeepingConfigured) return;
    // One read for every key: `--get-regexp` exits 1 when none is set.
    const listed = await this.git([
      "config",
      "--local",
      "--get-regexp",
      "^(gc\\.auto|maintenance\\.auto)$",
    ]).catch(() => "");
    const current = new Map(
      listed
        .split(/\r?\n/u)
        .map((line) => line.trim().split(/\s+/u))
        .map(([key = "", value = ""]) => [key.toLowerCase(), value] as const),
    );
    for (const [key, value] of MANAGED_REPOSITORY_CONFIG) {
      if (current.get(key.toLowerCase()) !== value) {
        await this.git(["config", "--local", key, value]);
      }
    }
    this.housekeepingConfigured = true;
  }

  private async gitRootFor(directory: string): Promise<string | null> {
    let result: Awaited<ReturnType<typeof exec>>;
    try {
      result = await this.execGit([
        "-C",
        directory,
        "rev-parse",
        "--show-toplevel",
      ]);
    } catch (error) {
      if (error instanceof GitCommandTimeoutError) throw error;
      const failure = error as NodeJS.ErrnoException & { stderr?: string };
      const detail = `${failure.message ?? ""}\n${failure.stderr ?? ""}`;
      if (
        String(failure.code) !== "128" ||
        !/not a git repository|must be run in a work tree/i.test(detail)
      ) {
        throw new Error("GIT_REPOSITORY_ROOT_INVALID");
      }
      return null;
    }
    const reportedRoot = result.stdout.toString().trim();
    if (!reportedRoot) throw new Error("GIT_REPOSITORY_ROOT_INVALID");
    const absoluteRoot = path.isAbsolute(reportedRoot)
      ? reportedRoot
      : path.resolve(directory, reportedRoot);
    try {
      return await realpath(absoluteRoot);
    } catch {
      throw new Error("GIT_REPOSITORY_ROOT_INVALID");
    }
  }

  private async hasGitMetadata(directory: string): Promise<boolean> {
    let candidate = path.resolve(directory);
    while (true) {
      let gitMarker = false;
      try {
        await lstat(path.join(candidate, ".git"));
        gitMarker = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw new Error("GIT_REPOSITORY_ROOT_INVALID");
        }
      }
      if (gitMarker) return true;

      const [head, config, objects, refs] = await Promise.all([
        this.pathExists(path.join(candidate, "HEAD")),
        this.pathExists(path.join(candidate, "config")),
        this.pathIsDirectory(path.join(candidate, "objects")),
        this.pathIsDirectory(path.join(candidate, "refs")),
      ]);
      if (head && config && objects && refs) return true;

      const parent = path.dirname(candidate);
      if (parent === candidate) return false;
      candidate = parent;
    }
  }

  private async pathExists(target: string): Promise<boolean> {
    try {
      await lstat(target);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw new Error("GIT_REPOSITORY_ROOT_INVALID");
    }
  }

  private async pathIsDirectory(target: string): Promise<boolean> {
    try {
      return (await lstat(target)).isDirectory();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw new Error("GIT_REPOSITORY_ROOT_INVALID");
    }
  }

  private async nearestExistingGitProbe(target: string): Promise<string> {
    let candidate = path.resolve(target);
    while (true) {
      try {
        const info = await lstat(candidate);
        if (info.isDirectory() || info.isSymbolicLink()) return candidate;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw new Error("GIT_REPOSITORY_ROOT_INVALID");
        }
      }
      const parent = path.dirname(candidate);
      if (parent === candidate) return candidate;
      candidate = parent;
    }
  }

  private async inspectGitPath(
    requestedPath: string,
  ): Promise<{ kind: "repository"; root: string } | { kind: "independent" }> {
    const target = path.resolve(requestedPath);
    let targetInfo: Awaited<ReturnType<typeof lstat>> | null = null;
    try {
      targetInfo = await lstat(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error("GIT_REPOSITORY_ROOT_INVALID");
      }
    }

    const probe =
      targetInfo && (targetInfo.isDirectory() || targetInfo.isSymbolicLink())
        ? target
        : await this.nearestExistingGitProbe(target);
    const hasMetadata = await this.hasGitMetadata(probe);
    const discoveredRoot = await this.gitRootFor(probe);
    if (!discoveredRoot) {
      if (hasMetadata) {
        // Git no longer recognises a directory that carries Git metadata.
        // Name a damaged managed repository precisely instead of reporting
        // a generic root error for every later operation.
        const health = await inspectManagedRepositoryHealth(probe);
        if (health.status === "DAMAGED" || health.status === "BUSY") {
          throw new ManagedRepositoryUnavailableError(health);
        }
        throw new Error("GIT_REPOSITORY_ROOT_INVALID");
      }
      return { kind: "independent" };
    }

    if (!targetInfo) {
      // The requested path would be created beneath an existing repository.
      throw new Error("GIT_REPOSITORY_ROOT_INVALID");
    }

    let canonicalTarget: string;
    try {
      canonicalTarget = await realpath(target);
    } catch {
      throw new Error("GIT_REPOSITORY_ROOT_INVALID");
    }
    if (!this.sameCanonicalPath(discoveredRoot, canonicalTarget)) {
      throw new Error("GIT_REPOSITORY_ROOT_INVALID");
    }
    return { kind: "repository", root: discoveredRoot };
  }

  private sameCanonicalPath(left: string, right: string): boolean {
    const normalize = (value: string): string => {
      const normalized = path.normalize(value);
      return process.platform === "win32"
        ? normalized.toLowerCase()
        : normalized;
    };
    return normalize(left) === normalize(right);
  }

  private async assertGitWorktreeRoot(workingTree: string): Promise<void> {
    const inspection = await this.inspectGitPath(workingTree);
    if (inspection.kind !== "repository") {
      throw new Error("GIT_REPOSITORY_ROOT_INVALID");
    }
    if (
      this.sameCanonicalPath(path.resolve(workingTree), this.repositoryPath)
    ) {
      this.repositoryPath = inspection.root;
    }
  }

  private async gitRaw(
    args: string[],
    workingTree = this.repositoryPath,
    options: GitExecOptions = {},
  ): Promise<string> {
    await this.assertGitWorktreeRoot(workingTree);
    const result = await this.execGit(["-C", workingTree, ...args], options);
    return result.stdout;
  }

  private async git(
    args: string[],
    workingTree = this.repositoryPath,
    options: GitExecOptions = {},
  ): Promise<string> {
    return (await this.gitRaw(args, workingTree, options)).trim();
  }

  /**
   * Run Git in the managed repository whose root the calling operation has
   * already asserted, so a multi-command operation checks it once.
   */
  private async gitInRepository(
    args: string[],
    options: GitExecOptions = {},
  ): Promise<string> {
    const result = await this.execGit(
      ["-C", this.repositoryPath, ...args],
      options,
    );
    return result.stdout.trim();
  }

  revision(): Promise<string> {
    return this.git(["rev-parse", "HEAD"]);
  }

  async listTreeEntries(
    revision = "HEAD",
  ): Promise<Array<{ path: string; blob: string; mode: string }>> {
    const output = await this.gitRaw([
      "ls-tree",
      "-r",
      "-z",
      "--full-tree",
      `${revision}^{tree}`,
    ]);
    return output
      .split("\0")
      .filter(Boolean)
      .flatMap((record) => {
        const tab = record.indexOf("\t");
        if (tab < 0) return [];
        const header = record.slice(0, tab).split(" ");
        const relativePath = record.slice(tab + 1);
        const [mode, type, blob] = header;
        if (!mode || type !== "blob" || !blob || !relativePath) return [];
        const normalized = this.safePath(relativePath);
        const own = this.root
          ? normalized.startsWith(`${this.root}/`)
          : this.root === null || normalized.split("/")[0] !== BASES_FOLDER;
        if (!own) return [];
        return [
          {
            path: this.root
              ? normalized.slice(this.root.length + 1)
              : normalized,
            blob,
            mode,
          },
        ];
      });
  }

  /**
   * The main-branch commit in effect at `asOf`: the commit itself when `asOf`
   * is a full commit hash on main, else the last commit at or before that
   * time. Null when nothing was committed by then.
   */
  async commitAt(
    asOf: string,
  ): Promise<{ revision: string; committedAt: string } | null> {
    let revision: string;
    if (/^[0-9a-f]{40}$/u.test(asOf)) {
      if (!(await this.isAncestor(asOf, "main"))) return null;
      revision = asOf;
    } else {
      const time = new Date(asOf);
      if (Number.isNaN(time.getTime())) throw new Error("INVALID_AS_OF");
      revision = await this.git([
        "rev-list",
        "-1",
        `--before=${time.toISOString()}`,
        "main",
      ]);
      if (!revision) return null;
    }
    const committedAt = await this.git([
      "show",
      "-s",
      "--format=%cI",
      `${revision}^{commit}`,
    ]);
    return { revision, committedAt: new Date(committedAt).toISOString() };
  }

  async commitMetadata(revision = "HEAD"): Promise<{
    revision: string;
    parents: string[];
    tree: string;
    subject: string;
  }> {
    const output = await this.git([
      "show",
      "-s",
      "--format=%H%x00%P%x00%T%x00%s",
      `${revision}^{commit}`,
    ]);
    const [resolved, parents = "", tree = "", subject = ""] =
      output.split("\0");
    if (!resolved || !tree) throw new Error("GIT_COMMIT_METADATA_INVALID");
    return {
      revision: resolved,
      parents: parents.split(" ").filter(Boolean),
      tree,
      subject,
    };
  }

  /** Repositories being made now, by path: the first files of a new
   * installation arrive together and only one of them may make it. */
  private static readonly starting = new Map<string, Promise<string>>();

  async ensureRepository(
    authorName: string,
    authorEmail: string,
  ): Promise<string> {
    const key = path.resolve(this.repositoryPath);
    const before = GitKnowledgeStore.starting.get(key);
    if (before) await before.catch(() => undefined);
    const mine = this.openRepository(authorName, authorEmail);
    GitKnowledgeStore.starting.set(key, mine);
    try {
      return await mine;
    } finally {
      if (GitKnowledgeStore.starting.get(key) === mine)
        GitKnowledgeStore.starting.delete(key);
    }
  }

  private async openRepository(
    authorName: string,
    authorEmail: string,
  ): Promise<string> {
    await this.assertHealthy();
    const before = await this.inspectGitPath(this.repositoryPath);
    if (before.kind === "repository") {
      this.repositoryPath = before.root;
      await this.configureHousekeeping();
      // An existing repository is never reinitialized after a checkout or
      // revision failure. In particular, this preserves linked worktrees,
      // whose main branch may be checked out elsewhere.
      await this.checkoutMain();
      return await this.revision();
    }

    await mkdir(this.repositoryPath, { recursive: true });

    // Recheck after creating a previously absent directory in case another
    // process initialized it concurrently. An ancestor repository is still a
    // scope violation and must be rejected before any Git mutation.
    const after = await this.inspectGitPath(this.repositoryPath);
    if (after.kind === "repository") {
      this.repositoryPath = after.root;
      await this.configureHousekeeping();
      await this.checkoutMain();
      return await this.revision();
    }

    await this.execGit(["init", "-b", "main", this.repositoryPath]);
    await this.assertGitWorktreeRoot(this.repositoryPath);
    await this.configureHousekeeping();
    await this.git(["config", "user.name", authorName]);
    await this.git(["config", "user.email", authorEmail]);
    await writeFile(
      path.join(this.repositoryPath, "README.md"),
      "# Managed Architecture Knowledge\n\nHuman-reviewed supplemental knowledge.\n",
      "utf8",
    );
    await this.git(["add", "--all"]);
    await this.git([
      "-c",
      `user.name=${authorName}`,
      "-c",
      `user.email=${authorEmail}`,
      "commit",
      "-m",
      "chore: initialize managed knowledge repository",
    ]);
    return this.revision();
  }

  /**
   * Put main in the work tree. A repository already on it is left alone:
   * checking it out again takes the index lock, and drafts are started while
   * others are published.
   */
  private async checkoutMain(): Promise<void> {
    const branch = await this.git([
      "rev-parse",
      "--symbolic-full-name",
      "HEAD",
    ]).catch(() => "");
    if (branch !== "refs/heads/main") await this.git(["checkout", "main"]);
  }

  /**
   * Run a change of main that Git makes in several commands. What an earlier
   * one left half done, when its process stopped, is dropped first, or it
   * would be committed with this one; what this one leaves when it fails is
   * dropped too, or no later publication could check out main.
   */
  private async changeMain<T>(change: () => Promise<T>): Promise<T> {
    const discard = () => this.git(["reset", "--quiet", "--merge", "HEAD"]);
    await discard();
    try {
      await this.checkoutMain();
      return await change();
    } catch (error) {
      await discard().catch(() => undefined);
      throw error;
    }
  }

  /**
   * Start a draft: the branch `draft/<reviewId>` pointing at `baseRevision`.
   * A draft is only a ref and its commits; no worktree is created, so the
   * cost of drafting and publishing does not grow with the number of
   * pending drafts. A branch left by an earlier failed attempt is reset.
   */
  async createDraftBranch(
    reviewId: string,
    baseRevision: string,
  ): Promise<string> {
    await this.assertGitWorktreeRoot(this.repositoryPath);
    const branch = `draft/${reviewId}`;
    this.assertDraftBranchName(branch);
    await this.removeLegacyDraftWorktree(branch);
    const base = await this.gitInRepository([
      "rev-parse",
      "--verify",
      `${baseRevision}^{commit}`,
    ]);
    await this.gitInRepository(["update-ref", `refs/heads/${branch}`, base]);
    this.activeDraft = { branch, head: base, pending: new Map() };
    return branch;
  }

  /** Stage a file for the active draft's next commit. Nothing touches disk. */
  async writeDraftFile(relativePath: string, content: string): Promise<void> {
    const normalized = this.locate(relativePath);
    if (!this.activeDraft) throw new Error("No draft is active.");
    this.activeDraft.pending.set(normalized, content);
  }

  /** Stage the removal of a file from the active draft's next commit. */
  async removeDraftFile(relativePath: string): Promise<void> {
    const normalized = this.locate(relativePath);
    if (!this.activeDraft) throw new Error("No draft is active.");
    this.activeDraft.pending.set(normalized, null);
  }

  /**
   * Commit the staged files onto the active draft's ref with Git plumbing:
   * a private temporary index built from the draft head, blobs written
   * straight into the object store, and a compare-and-swap ref update that
   * fails if anything else moved the draft meanwhile.
   */
  async commitAll(
    message: string,
    authorName: string,
    authorEmail: string,
  ): Promise<string> {
    const draft = this.activeDraft;
    if (!draft) throw new Error("No draft is active.");
    await this.assertGitWorktreeRoot(this.repositoryPath);
    const staging = await mkdtemp(path.join(tmpdir(), "akp-draft-"));
    const index = { GIT_INDEX_FILE: path.join(staging, "index") };
    try {
      await this.gitInRepository(["read-tree", draft.head], {
        env: index,
      });
      const writes = [...draft.pending.entries()].filter(
        (entry): entry is [string, string] => entry[1] !== null,
      );
      const removals = [...draft.pending.entries()]
        .filter(([, content]) => content === null)
        .map(([file]) => file);
      let blobs: string[] = [];
      if (writes.length) {
        const contentPaths = await Promise.all(
          writes.map(async ([file, content], position) => {
            // Keep the extension so the repository's input filters (as
            // `git add` applied them, e.g. core.autocrlf) see the same kind.
            const contentPath = path.join(
              staging,
              `blob-${position}${path.posix.extname(file)}`,
            );
            await writeFile(contentPath, content, "utf8");
            return contentPath;
          }),
        );
        blobs = (
          await this.gitInRepository(["hash-object", "-w", "--stdin-paths"], {
            input: `${contentPaths.join("\n")}\n`,
          })
        )
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter(Boolean);
        if (blobs.length !== writes.length) {
          throw new Error("GIT_DRAFT_BLOB_WRITE_FAILED");
        }
      }
      if (writes.length || removals.length) {
        // Mode 0 removes a path from the index.
        const records = [
          ...removals.map((file) => `0 ${"0".repeat(40)}\t${file}\0`),
          ...writes.map(
            ([file], position) => `100644 ${blobs[position]}\t${file}\0`,
          ),
        ];
        await this.gitInRepository(["update-index", "-z", "--index-info"], {
          env: index,
          input: records.join(""),
        });
      }
      const tree = await this.gitInRepository(["write-tree"], {
        env: index,
      });
      const commit = await this.gitInRepository(
        ["commit-tree", tree, "-p", draft.head, "-m", message],
        {
          env: {
            GIT_AUTHOR_NAME: authorName,
            GIT_AUTHOR_EMAIL: authorEmail,
            GIT_COMMITTER_NAME: authorName,
            GIT_COMMITTER_EMAIL: authorEmail,
          },
        },
      );
      await this.gitInRepository([
        "update-ref",
        `refs/heads/${draft.branch}`,
        commit,
        draft.head,
      ]);
      draft.head = commit;
      draft.pending.clear();
      return commit;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  async showFile(revision: string, relativePath: string): Promise<string> {
    const normalized = this.locate(relativePath);
    try {
      await this.git(["cat-file", "-e", `${revision}:${normalized}`]);
    } catch (error) {
      if (isMissingGitPathError(error)) {
        throw new GitKnowledgeFileNotFoundError(revision, normalized);
      }
      throw error;
    }
    return this.git(["show", `${revision}:${normalized}`]);
  }

  /**
   * Tests the canonical Git tree rather than the current checkout.  Review
   * classification and rollback reconciliation must not infer existence from
   * a worktree, because a draft can be stale or already removed.
   */
  async hasFileAtRevision(
    revision: string,
    relativePath: string,
  ): Promise<boolean> {
    const normalized = this.locate(relativePath);
    try {
      await this.git(["cat-file", "-e", `${revision}:${normalized}`]);
      return true;
    } catch (error) {
      if (isMissingGitPathError(error)) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Files with a line that gives them this `id`. It is a first look: whoever
   * asks reads them to know whether the line is in their frontmatter.
   */
  async filesDeclaringId(revision: string, id: string): Promise<string[]> {
    const literal = id.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    let output: string;
    try {
      output = await this.gitRaw([
        "grep",
        "-l",
        "-z",
        "-E",
        "-e",
        `^id:[[:space:]]*["']?${literal}["']?[[:space:]]*(#.*)?$`,
        revision,
        ...(this.root ? ["--", `${this.root}/`] : this.rootPathspec()),
      ]);
    } catch (error) {
      // It ends with 1 when there is none.
      if ((error as { code?: unknown }).code === 1) return [];
      throw error;
    }
    return output
      .split("\0")
      .filter(Boolean)
      .map((entry) => entry.slice(revision.length + 1))
      .map((file) => (this.root ? file.slice(this.root.length + 1) : file));
  }

  /**
   * Files that differ between two commits, as create/update/delete. With a
   * null base, everything published after the repository's initial commit.
   */
  async changedPathsBetween(
    baseRevision: string | null,
    headRevision: string,
  ): Promise<
    Array<{ path: string; operation: "CREATE" | "UPDATE" | "DELETE" }>
  > {
    const base =
      baseRevision ??
      (await this.git(["rev-list", "--max-parents=0", headRevision]))
        .split(/\s+/)
        .at(-1)!;
    const output = await this.gitRaw([
      "-c",
      "core.quotepath=false",
      "diff",
      "--name-status",
      "--no-renames",
      "-z",
      ...(this.root ? [`--relative=${this.root}/`] : []),
      `${base}..${headRevision}`,
      ...this.rootPathspec(),
    ]);
    const fields = output.split("\0").filter(Boolean);
    const changes: Array<{
      path: string;
      operation: "CREATE" | "UPDATE" | "DELETE";
    }> = [];
    for (let index = 0; index + 1 < fields.length; index += 2) {
      const status = fields[index]!;
      const file = fields[index + 1]!;
      changes.push({
        path: file,
        operation: status.startsWith("A")
          ? "CREATE"
          : status.startsWith("D")
            ? "DELETE"
            : "UPDATE",
      });
    }
    return changes;
  }

  /** Whether `ancestor` is reachable from `descendant`. */
  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    try {
      await this.gitRaw(["merge-base", "--is-ancestor", ancestor, descendant]);
      return true;
    } catch (error) {
      if (error instanceof GitCommandTimeoutError) throw error;
      return false;
    }
  }

  diff(baseRevision: string, headRevision = "HEAD"): Promise<string> {
    return this.git([
      "diff",
      "--no-ext-diff",
      ...(this.root ? [`--relative=${this.root}/`] : []),
      `${baseRevision}..${headRevision}`,
      ...this.rootPathspec(),
    ]);
  }

  /**
   * Publish a draft only when both the main branch and the draft branch still
   * point at the revisions that were approved.  Cleanup is deliberately
   * separate so callers can retain the draft for recovery when publication or
   * downstream indexing fails.
   *
   * The five-argument overload is the secure form:
   *   mergeDraft(branch, expectedBase, expectedHead, authorName, authorEmail)
   *
   * The legacy four-argument form remains source-compatible for existing
   * callers while they migrate; it still resolves and merges the current
   * branch tip, but cannot protect against a branch move without an expected
   * head supplied by the caller.
   */
  async mergeDraft(
    branchName: string,
    expectedBase: string,
    expectedHead: string,
    authorName: string,
    authorEmail: string,
  ): Promise<string>;
  async mergeDraft(
    branchName: string,
    expectedBase: string,
    authorName: string,
    authorEmail: string,
  ): Promise<string>;
  async mergeDraft(
    branchName: string,
    expectedBase: string,
    expectedHeadOrAuthorName: string,
    authorNameOrEmail: string,
    authorEmailMaybe?: string,
  ): Promise<string> {
    this.assertDraftBranchName(branchName);
    const hasExpectedHead = authorEmailMaybe !== undefined;
    const expectedHead = hasExpectedHead ? expectedHeadOrAuthorName : null;
    const authorName = hasExpectedHead
      ? authorNameOrEmail
      : expectedHeadOrAuthorName;
    const authorEmail = hasExpectedHead ? authorEmailMaybe : authorNameOrEmail;

    const branchHead = await this.git([
      "rev-parse",
      "--verify",
      `${branchName}^{commit}`,
    ]);
    if (expectedHead !== null && branchHead !== expectedHead) {
      throw new Error(
        `DRAFT_HEAD_CONFLICT: expected ${expectedHead}, current ${branchHead}`,
      );
    }

    return this.changeMain(async () => {
      const current = await this.revision();
      if (current !== expectedBase) {
        // Main moved since the draft was cut, usually because another review
        // was published. Publishing is still safe when neither side touched a
        // path the other changed: the squash merge then applies exactly the
        // reviewed files. Any shared path is a real conflict to resolve in review.
        const reviewedHead = expectedHead ?? branchHead;
        const overlap = await this.pathsChangedOnBothSides(
          expectedBase,
          current,
          reviewedHead,
        );
        if (overlap.length > 0) {
          throw new Error(
            `OPTIMISTIC_BASE_CONFLICT: expected ${expectedBase}, current ${current}`,
          );
        }
      }
      await this.git([
        "-c",
        `user.name=${authorName}`,
        "-c",
        `user.email=${authorEmail}`,
        "merge",
        "--squash",
        expectedHead ?? branchHead,
      ]);
      await this.git([
        "-c",
        `user.name=${authorName}`,
        "-c",
        `user.email=${authorEmail}`,
        "commit",
        // A reviewed text can end up equal to what is published (a source read
        // again, say). It was approved all the same, and its own commit is what
        // recovery and rollback attribute the approval to.
        "--allow-empty",
        "-m",
        `review: publish ${branchName}`,
      ]);
      return this.revision();
    });
  }

  /** Paths changed both on main and on the draft since their common base. */
  private async pathsChangedOnBothSides(
    base: string,
    main: string,
    draft: string,
  ): Promise<string[]> {
    const changed = async (to: string) =>
      new Set(
        (await this.git(["diff", "--name-only", "--no-renames", base, to]))
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      );
    const onMain = await changed(main);
    return [...(await changed(draft))].filter((file) => onMain.has(file));
  }

  /**
   * Remove a draft's branch (and the linked worktree an earlier version of
   * AKP kept for it). This is intentionally explicit; mergeDraft leaves the
   * branch for recovery and audit until publication has completed.
   */
  async cleanupDraft(branchName: string): Promise<void> {
    await this.assertGitWorktreeRoot(this.repositoryPath);
    this.assertDraftBranchName(branchName);
    await this.removeLegacyDraftWorktree(branchName);
    const exists = await this.git([
      "for-each-ref",
      "--format=%(refname)",
      `refs/heads/${branchName}`,
    ]);
    if (exists)
      await this.git(["update-ref", "-d", `refs/heads/${branchName}`]);
    if (this.activeDraft?.branch === branchName) this.activeDraft = null;
  }

  /**
   * One-time migration of drafts made by earlier versions, which kept one
   * linked worktree per pending draft. A worktree is removed only when its
   * checked-out branch is exactly its HEAD and `git status` shows nothing
   * uncommitted or untracked; Git's own `worktree remove` (without --force)
   * checks again. Anything else is kept and reported. Branches stay.
   */
  async detachLegacyDraftWorktrees(input: {
    limit: number;
  }): Promise<LegacyDraftWorktreeResult> {
    if (!Number.isSafeInteger(input.limit) || input.limit < 0) {
      throw new Error("DRAFT_PRUNE_LIMIT_INVALID");
    }
    await this.assertGitWorktreeRoot(this.repositoryPath);
    const draftsRoot = path.resolve(`${this.repositoryPath}-drafts`);
    const listing = await this.git(["worktree", "list", "--porcelain"]);
    const entries = listing
      .split(/\r?\n\r?\n/u)
      .map((block) => {
        const field = (name: string) =>
          block
            .split(/\r?\n/u)
            .find((line) => line.startsWith(`${name} `))
            ?.slice(name.length + 1) ?? null;
        return {
          path: field("worktree"),
          head: field("HEAD"),
          branch: field("branch"),
        };
      })
      .filter(
        (
          entry,
        ): entry is {
          path: string;
          head: string | null;
          branch: string | null;
        } => {
          if (!entry.path) return false;
          const relative = path.relative(draftsRoot, path.resolve(entry.path));
          return (
            relative !== "" &&
            !relative.startsWith("..") &&
            !path.isAbsolute(relative)
          );
        },
      );
    const detached: string[] = [];
    const kept: LegacyDraftWorktreeResult["kept"] = [];
    let examined = 0;
    for (const entry of entries) {
      if (examined >= input.limit) break;
      examined += 1;
      const branch = entry.branch?.startsWith("refs/heads/")
        ? entry.branch.slice("refs/heads/".length)
        : null;
      if (!branch || !entry.head) {
        kept.push({ branch, reason: "DETACHED_HEAD" });
        continue;
      }
      let dirty: string;
      try {
        dirty = await this.git(
          ["status", "--porcelain", "--untracked-files=all"],
          path.resolve(entry.path),
        );
      } catch {
        kept.push({ branch, reason: "UNREADABLE" });
        continue;
      }
      if (dirty) {
        kept.push({ branch, reason: "UNCOMMITTED_CHANGES" });
        continue;
      }
      const branchHead = await this.git([
        "rev-parse",
        "--verify",
        `refs/heads/${branch}^{commit}`,
      ]).catch(() => null);
      if (branchHead !== entry.head) {
        kept.push({ branch, reason: "HEAD_NOT_ON_BRANCH" });
        continue;
      }
      try {
        await this.git(["worktree", "remove", path.resolve(entry.path)]);
        detached.push(branch);
      } catch {
        kept.push({ branch, reason: "REMOVE_REFUSED" });
      }
    }
    if (detached.length) await this.git(["worktree", "prune"]);
    return { detached, kept, remaining: entries.length - examined };
  }

  /** Every `draft/*` branch in the repository, sorted. */
  async listDraftBranches(): Promise<string[]> {
    const output = await this.git([
      "for-each-ref",
      "--format=%(refname:short)",
      "refs/heads/draft/",
    ]);
    return output
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("draft/"))
      .sort();
  }

  /**
   * Remove at most `limit` draft branches, with their linked worktrees, that
   * are not in `retain`. Callers pass the drafts a pending review or an
   * in-flight ingest job still needs; everything else is residue of a
   * published, rejected, superseded or abandoned draft.
   */
  async pruneDraftBranches(input: {
    retain: ReadonlySet<string>;
    limit: number;
  }): Promise<DraftPruneResult> {
    if (!Number.isSafeInteger(input.limit) || input.limit < 0) {
      throw new Error("DRAFT_PRUNE_LIMIT_INVALID");
    }
    const branches = await this.listDraftBranches();
    const removable = branches.filter((branch) => !input.retain.has(branch));
    const removed: string[] = [];
    for (const branch of removable.slice(0, input.limit)) {
      await this.cleanupDraft(branch);
      removed.push(branch);
    }
    return {
      removed,
      retained: branches.length - removable.length,
      remaining: removable.length - removed.length,
    };
  }

  /**
   * Explicit repository housekeeping: prune draft residue, then gc in the
   * foreground. Callers must hold the managed repository's maintenance lock
   * so no publication or draft operation runs meanwhile. The repository is
   * checked before and after; a gc that leaves it damaged is reported, not
   * hidden.
   */
  async runMaintenance(input: {
    retain: ReadonlySet<string>;
    pruneLimit: number;
    gcTimeoutMs?: number;
  }): Promise<MaintenanceResult> {
    await this.assertHealthy();
    await this.assertGitWorktreeRoot(this.repositoryPath);
    await this.configureHousekeeping();
    const legacyWorktrees = await this.detachLegacyDraftWorktrees({
      limit: input.pruneLimit,
    });
    // A legacy worktree kept for uncommitted content keeps its branch too.
    const retain = new Set(input.retain);
    for (const kept of legacyWorktrees.kept) {
      if (kept.branch) retain.add(kept.branch);
    }
    const draftsPruned = await this.pruneDraftBranches({
      retain,
      limit: input.pruneLimit,
    });
    await this.execGit(
      ["-C", this.repositoryPath, "-c", "gc.autoDetach=false", "gc", "--quiet"],
      { timeoutMs: input.gcTimeoutMs ?? DEFAULT_GIT_MAINTENANCE_TIMEOUT_MS },
    );
    const health = await this.assertHealthy();
    return { legacyWorktrees, draftsPruned, gc: "COMPLETED", health };
  }

  /**
   * Repair the damage an interrupted gc leaves: recreate empty refs
   * directories and remove a gc.pid whose process is gone. Any other problem
   * (missing HEAD or objects) is refused: it needs a restore from backup.
   * Packed refs are untouched, so every branch keeps its commit.
   */
  async repairInterruptedGc(): Promise<ManagedRepositoryHealth> {
    const health = await this.health();
    if (health.status === "ABSENT") return health;
    const repairable = new Set<ManagedRepositoryProblem>([
      "REFS_DIRECTORY_MISSING",
      "REFS_HEADS_DIRECTORY_MISSING",
      "REFS_TAGS_DIRECTORY_MISSING",
      "STALE_GC_PID",
    ]);
    const unrepairable = health.problems.filter(
      (problem) => !repairable.has(problem),
    );
    if (unrepairable.length || !health.gitDirectory) {
      throw new ManagedRepositoryUnavailableError(health);
    }
    const gitDirectory = health.gitDirectory;
    await mkdir(path.join(gitDirectory, "refs", "heads"), { recursive: true });
    await mkdir(path.join(gitDirectory, "refs", "tags"), { recursive: true });
    if (health.problems.includes("STALE_GC_PID")) {
      await rm(path.join(gitDirectory, "gc.pid"), { force: true });
    }
    const repaired = await this.assertHealthy();
    await this.git(["rev-parse", "--verify", "main^{commit}"]);
    await this.configureHousekeeping();
    return repaired;
  }

  async rollbackMain(
    commit: string,
    author: { name: string; email: string } = {
      name:
        process.env.AKP_GIT_AUTHOR_NAME ?? "Architecture Knowledge Platform",
      email: process.env.AKP_GIT_AUTHOR_EMAIL ?? "akp@localhost",
    },
  ): Promise<string> {
    // The folder may be one that AKP did not create, on a computer where
    // nobody told Git their name.
    const as = [
      "-c",
      `user.name=${author.name}`,
      "-c",
      `user.email=${author.email}`,
    ];
    return this.changeMain(async () => {
      const [tree, before] = await Promise.all(
        [`${commit}^{tree}`, `${commit}~1^{tree}`].map((revision) =>
          this.git(["rev-parse", "--verify", revision]),
        ),
      );
      // Git refuses to revert a commit that changed nothing.
      if (tree === before)
        await this.git([
          ...as,
          "commit",
          "--allow-empty",
          "-m",
          `Revert ${commit}`,
        ]);
      else {
        try {
          await this.git([...as, "revert", "--no-edit", commit]);
        } catch (error) {
          const unmerged = await this.git(["ls-files", "--unmerged"]);
          // Without a file in conflict it is still that nothing is left to
          // undo: a later publication already did.
          if (unmerged || /nothing to commit/iu.test(gitFailureText(error)))
            throw new RollbackConflictError(commit, error);
          throw error;
        }
      }
      return this.revision();
    });
  }

  /** Remove the linked worktree an earlier version kept for a draft. */
  private async removeLegacyDraftWorktree(branchName: string): Promise<void> {
    const { worktree } = this.draftLocation(branchName);
    try {
      await lstat(worktree);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    await this.removeExistingWorktreePath(worktree);
    await this.git(["worktree", "prune"]);
  }

  private async removeExistingWorktreePath(worktree: string): Promise<void> {
    const draftsRoot = path.resolve(`${this.repositoryPath}-drafts`);
    const relative = path.relative(draftsRoot, worktree);
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error("Unsafe draft worktree path");
    }
    try {
      const info = await lstat(worktree);
      // Unlink a symlink itself; never recurse through it into an external
      // directory.  Git will recreate the worktree directory safely below.
      await rm(worktree, {
        recursive: !info.isSymbolicLink(),
        force: true,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }

  private draftLocation(branchName: string): {
    draftsRoot: string;
    worktree: string;
  } {
    this.assertDraftBranchName(branchName);
    const reviewId = branchName.slice("draft/".length);
    const draftsRoot = path.resolve(`${this.repositoryPath}-drafts`);
    const worktree = path.resolve(draftsRoot, ...reviewId.split("/"));
    const relative = path.relative(draftsRoot, worktree);
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error("Unsafe draft worktree path");
    }
    return { draftsRoot, worktree };
  }

  private assertDraftBranchName(branchName: string): void {
    if (
      !branchName.startsWith("draft/") ||
      branchName.length <= "draft/".length ||
      branchName.includes("\\") ||
      branchName.includes("\0")
    ) {
      throw new Error("Unsafe draft branch name");
    }
    const reviewId = branchName.slice("draft/".length);
    const normalized = path.posix.normalize(reviewId);
    if (
      normalized === "." ||
      normalized.startsWith("../") ||
      path.posix.isAbsolute(normalized)
    ) {
      throw new Error("Unsafe draft branch name");
    }
  }

  /** Seen from the repository root, other bases' folders do not exist. */
  private rootPathspec(): string[] {
    return this.root === "" ? ["--", ".", `:(exclude)${BASES_FOLDER}/`] : [];
  }

  /** A path of this store's folder, as Git names it in the repository. */
  private locate(relativePath: string): string {
    const normalized = this.safePath(relativePath);
    if (this.root) return `${this.root}/${normalized}`;
    if (
      this.root === "" &&
      normalized.split("/")[0]!.toLowerCase() === BASES_FOLDER
    )
      throw new Error("Unsafe knowledge path");
    return normalized;
  }

  private safePath(relativePath: string): string {
    const normalized = path.posix.normalize(relativePath.replaceAll("\\", "/"));
    if (
      normalized.startsWith("../") ||
      path.posix.isAbsolute(normalized) ||
      path.win32.isAbsolute(normalized) ||
      /^[A-Za-z]:/.test(normalized) ||
      /[\u0000-\u001f]/u.test(normalized) ||
      normalized === "." ||
      normalized
        .split("/")
        .some((segment) => segment.toLowerCase() === ".git" || !segment)
    ) {
      throw new Error("Unsafe knowledge path");
    }
    return normalized;
  }
}

export interface LocalGitSourceConnectorOptions {
  connectorId?: string;
  includeExtensions?: string[];
  maxObjectBytes?: number;
}

/**
 * Implementation-local structural mirror of the public SourceConnectorPort.
 *
 * git-store is built with rootDir=src and intentionally cannot import another
 * workspace package's source file. Conformance to @akp/domain is checked at
 * apps/worker/src/source-connectors.ts, whose factory is explicitly typed as
 * SourceConnectorPort. Keep this mirror field-for-field with that public port.
 */
type SourceConnectorPermissionFidelity =
  | "SOURCE_ACL_EXACT"
  | "SOURCE_ACL_MAPPED"
  | "WORKSPACE_WIDE"
  | "NONE"
  | "UNKNOWN";

type SourceConnectorCheckpointModel =
  "REVISION" | "OPAQUE_CURSOR" | "SOURCE_SEQUENCE";

interface SourceConnectorDescriptor {
  schemaVersion: 1;
  connectorId: string;
  sourceSystem: string;
  objectTypes: string[];
  incremental: { cursor: boolean; webhook: boolean };
  permissionFidelity: SourceConnectorPermissionFidelity;
  replication: "FULL_MIRROR" | "METADATA_ONLY" | "REFERENCE";
  dataResidency: "LOCAL" | "ORG" | "EXTERNAL";
  attachments: { supported: boolean; maxBytes?: number };
  rateLimit:
    | { kind: "NONE" }
    | { kind: "DECLARED"; requestsPerMinute: number; burst?: number };
  checkpointModel: SourceConnectorCheckpointModel;
  deletionPropagation: "TOMBSTONE" | "NONE";
  sourceVersioning: boolean;
  freshnessSlaSeconds?: number;
  contentTrust: "UNTRUSTED_EXTERNAL";
}

interface SourceConnectorScope {
  organizationId?: string;
  spaceId?: string;
  vaultId?: string;
}

interface SourceConnectorCheckpoint {
  kind: SourceConnectorCheckpointModel;
  value: string;
}

interface SourceConnectorObject {
  objectId: string;
  objectType: string;
  sourceSystem: string;
  sourceVersion: string;
  operation: "UPSERT" | "DELETE";
  path?: string;
  title?: string;
  content?: string;
  contentType?: string;
  contentTrust: "UNTRUSTED_EXTERNAL";
  permissions: {
    fidelity: SourceConnectorPermissionFidelity;
    uncertain: boolean;
    aclFingerprint?: string;
  };
  attachments: Array<{
    id: string;
    name: string;
    contentType?: string;
    sizeBytes?: number;
  }>;
  metadata: Record<string, unknown>;
}

interface SourceConnectorPullRequest {
  from?: SourceConnectorCheckpoint;
  target: SourceConnectorCheckpoint;
  pageCursor?: string;
  limit: number;
}

interface SourceConnectorPullPage {
  objects: SourceConnectorObject[];
  target: SourceConnectorCheckpoint;
  nextPageCursor: string | null;
  completed: boolean;
}

interface SourceConnectorPullInput {
  scope: SourceConnectorScope;
  from?: SourceConnectorCheckpoint;
  target: SourceConnectorCheckpoint;
  pageSize?: number;
}

interface SourceConnectorFetchInput {
  scope: SourceConnectorScope;
  objectId: string;
  checkpoint?: SourceConnectorCheckpoint;
}

interface SourceConnectorPort {
  describe(): SourceConnectorDescriptor;
  checkpoint(scope: SourceConnectorScope): Promise<SourceConnectorCheckpoint>;
  pull(input: SourceConnectorPullInput): AsyncIterable<SourceConnectorObject>;
  fetchById?(
    input: SourceConnectorFetchInput,
  ): Promise<SourceConnectorObject | null>;
}

type GitConnectorCursor = {
  from: string | null;
  target: string;
  offset: number;
};

function encodeGitConnectorCursor(cursor: GitConnectorCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeGitConnectorCursor(value: string): GitConnectorCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw new Error("SOURCE_CONNECTOR_CURSOR_INVALID");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("SOURCE_CONNECTOR_CURSOR_INVALID");
  }
  const candidate = parsed as Record<string, unknown>;
  if (
    (candidate.from !== null && typeof candidate.from !== "string") ||
    typeof candidate.target !== "string" ||
    !Number.isSafeInteger(candidate.offset) ||
    Number(candidate.offset) < 0
  ) {
    throw new Error("SOURCE_CONNECTOR_CURSOR_INVALID");
  }
  return {
    from: candidate.from as string | null,
    target: candidate.target,
    offset: Number(candidate.offset),
  };
}

export class LocalGitSourceConnector implements SourceConnectorPort {
  private readonly connectorId: string;
  private readonly includeExtensions: Set<string>;
  private readonly maxObjectBytes: number;

  constructor(
    private readonly store: GitKnowledgeStore,
    options: LocalGitSourceConnectorOptions = {},
  ) {
    this.connectorId = options.connectorId?.trim() || "local-git";
    this.includeExtensions = new Set(
      (options.includeExtensions ?? [".md", ".markdown"]).map((extension) =>
        extension.toLowerCase(),
      ),
    );
    this.maxObjectBytes = options.maxObjectBytes ?? 1_000_000;
    if (
      !Number.isSafeInteger(this.maxObjectBytes) ||
      this.maxObjectBytes < 1 ||
      this.maxObjectBytes > 10_000_000
    ) {
      throw new Error("SOURCE_CONNECTOR_MAX_OBJECT_BYTES_INVALID");
    }
  }

  describe(): SourceConnectorDescriptor {
    return {
      schemaVersion: 1,
      connectorId: this.connectorId,
      sourceSystem: "git-local",
      objectTypes: ["MARKDOWN_FILE"],
      incremental: { cursor: true, webhook: false },
      permissionFidelity: "WORKSPACE_WIDE",
      replication: "FULL_MIRROR",
      dataResidency: "LOCAL",
      attachments: { supported: false },
      rateLimit: { kind: "NONE" },
      checkpointModel: "REVISION",
      deletionPropagation: "TOMBSTONE",
      sourceVersioning: true,
      contentTrust: "UNTRUSTED_EXTERNAL",
    };
  }

  async checkpoint(
    _scope: SourceConnectorScope = {},
  ): Promise<SourceConnectorCheckpoint> {
    return { kind: "REVISION", value: await this.store.revision() };
  }

  private assertRevisionCheckpoint(
    checkpoint: SourceConnectorCheckpoint,
  ): string {
    if (
      checkpoint.kind !== "REVISION" ||
      !/^[a-f0-9]{40,64}$/iu.test(checkpoint.value)
    ) {
      throw new Error("SOURCE_CONNECTOR_CHECKPOINT_INVALID");
    }
    return checkpoint.value;
  }

  private includedPath(relativePath: string): boolean {
    return this.includeExtensions.has(
      path.posix.extname(relativePath).toLowerCase(),
    );
  }

  private async objectAt(
    revision: string,
    entry: { path: string; blob: string; mode: string },
  ): Promise<SourceConnectorObject | null> {
    // Git symlinks are blobs with mode 120000. Never turn their target text
    // into mirrored source content.
    if (
      !["100644", "100755"].includes(entry.mode) ||
      !this.includedPath(entry.path)
    ) {
      return null;
    }
    const content = await this.store.showFile(revision, entry.path);
    if (Buffer.byteLength(content, "utf8") > this.maxObjectBytes) {
      throw new Error("SOURCE_CONNECTOR_OBJECT_TOO_LARGE");
    }
    return {
      objectId: entry.path,
      objectType: "MARKDOWN_FILE",
      sourceSystem: "git-local",
      sourceVersion: entry.blob,
      operation: "UPSERT",
      path: entry.path,
      title: path.posix.basename(entry.path),
      content,
      contentType: "text/markdown",
      contentTrust: "UNTRUSTED_EXTERNAL",
      permissions: {
        fidelity: "WORKSPACE_WIDE",
        uncertain: false,
      },
      attachments: [],
      metadata: {
        gitRevision: revision,
        gitMode: entry.mode,
        blob: entry.blob,
      },
    };
  }

  async pullPage(
    request: SourceConnectorPullRequest,
  ): Promise<SourceConnectorPullPage> {
    if (
      !Number.isSafeInteger(request.limit) ||
      request.limit < 1 ||
      request.limit > 500
    ) {
      throw new Error("SOURCE_CONNECTOR_PULL_LIMIT_INVALID");
    }
    const target = this.assertRevisionCheckpoint(request.target);
    const from = request.from
      ? this.assertRevisionCheckpoint(request.from)
      : null;
    let offset = 0;
    if (request.pageCursor) {
      const cursor = decodeGitConnectorCursor(request.pageCursor);
      if (cursor.target !== target || cursor.from !== from) {
        throw new Error("SOURCE_CONNECTOR_CURSOR_SCOPE_MISMATCH");
      }
      offset = cursor.offset;
    }

    const targetEntries = new Map(
      (await this.store.listTreeEntries(target)).map((entry) => [
        entry.path,
        entry,
      ]),
    );
    const fromEntries = from
      ? new Map(
          (await this.store.listTreeEntries(from)).map((entry) => [
            entry.path,
            entry,
          ]),
        )
      : new Map<string, { path: string; blob: string; mode: string }>();

    const changedPaths = [
      ...new Set([...targetEntries.keys(), ...fromEntries.keys()]),
    ]
      .filter((relativePath) => {
        const current = targetEntries.get(relativePath);
        const previous = fromEntries.get(relativePath);
        if (!this.includedPath(relativePath)) return false;
        return (
          current?.blob !== previous?.blob || current?.mode !== previous?.mode
        );
      })
      .sort();

    const pagePaths = changedPaths.slice(offset, offset + request.limit);
    const objects: SourceConnectorObject[] = [];
    for (const relativePath of pagePaths) {
      const current = targetEntries.get(relativePath);
      if (!current || !["100644", "100755"].includes(current.mode)) {
        if (fromEntries.has(relativePath)) {
          objects.push({
            objectId: relativePath,
            objectType: "MARKDOWN_FILE",
            sourceSystem: "git-local",
            sourceVersion: target,
            operation: "DELETE",
            path: relativePath,
            contentTrust: "UNTRUSTED_EXTERNAL",
            permissions: {
              fidelity: "WORKSPACE_WIDE",
              uncertain: false,
            },
            attachments: [],
            metadata: {
              gitRevision: target,
              tombstone: true,
            },
          });
        }
        continue;
      }
      const object = await this.objectAt(target, current);
      if (object) objects.push(object);
    }

    const nextOffset = offset + pagePaths.length;
    const completed = nextOffset >= changedPaths.length;
    return {
      objects,
      target: request.target,
      nextPageCursor: completed
        ? null
        : encodeGitConnectorCursor({ from, target, offset: nextOffset }),
      completed,
    };
  }

  async *pull(
    input: SourceConnectorPullInput,
  ): AsyncIterable<SourceConnectorObject> {
    const limit = input.pageSize ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new Error("SOURCE_CONNECTOR_PULL_LIMIT_INVALID");
    }
    let pageCursor: string | undefined;
    do {
      const page = await this.pullPage({
        ...(input.from ? { from: input.from } : {}),
        target: input.target,
        ...(pageCursor ? { pageCursor } : {}),
        limit,
      });
      for (const object of page.objects) {
        yield object;
      }
      pageCursor = page.nextPageCursor ?? undefined;
    } while (pageCursor);
  }

  async fetchById(
    input: SourceConnectorFetchInput,
  ): Promise<SourceConnectorObject | null>;
  async fetchById(
    objectId: string,
    checkpoint?: SourceConnectorCheckpoint,
  ): Promise<SourceConnectorObject | null>;
  async fetchById(
    inputOrObjectId: SourceConnectorFetchInput | string,
    checkpoint?: SourceConnectorCheckpoint,
  ): Promise<SourceConnectorObject | null> {
    const objectId =
      typeof inputOrObjectId === "string"
        ? inputOrObjectId
        : inputOrObjectId.objectId;
    const resolvedCheckpoint =
      typeof inputOrObjectId === "string"
        ? checkpoint
        : inputOrObjectId.checkpoint;
    const scope =
      typeof inputOrObjectId === "string" ? {} : inputOrObjectId.scope;
    const revision = resolvedCheckpoint
      ? this.assertRevisionCheckpoint(resolvedCheckpoint)
      : (await this.checkpoint(scope)).value;
    const entry = (await this.store.listTreeEntries(revision)).find(
      (candidate) => candidate.path === objectId,
    );
    if (!entry) return null;
    return this.objectAt(revision, entry);
  }
}
