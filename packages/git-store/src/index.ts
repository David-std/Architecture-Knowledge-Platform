import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

const exec = promisify(execFile);
export class GitKnowledgeFileNotFoundError extends Error {
  constructor(revision: string, relativePath: string) {
    super(
      `Knowledge file is absent from revision ${revision}: ${relativePath}`,
    );
    this.name = "GitKnowledgeFileNotFoundError";
  }
}

function isMissingGitPathError(error: unknown): boolean {
  const failure = error as Error & { stderr?: string };
  const detail = `${failure?.message ?? ""}\n${failure?.stderr ?? ""}`;
  return /path .* does not exist|exists on disk, but not in|path .* not in .* tree/i.test(
    detail,
  );
}

export class GitKnowledgeStore {
  private activeWorktree: string | null = null;

  private repositoryPath: string;

  constructor(repositoryPath: string) {
    this.repositoryPath = path.resolve(repositoryPath);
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
    return environment;
  }

  private execGit(args: string[]) {
    return exec("git", args, {
      env: this.gitEnvironment(),
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
    });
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
      if (hasMetadata) throw new Error("GIT_REPOSITORY_ROOT_INVALID");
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
  ): Promise<string> {
    await this.assertGitWorktreeRoot(workingTree);
    const result = await this.execGit(["-C", workingTree, ...args]);
    return result.stdout;
  }

  private async git(
    args: string[],
    workingTree = this.repositoryPath,
  ): Promise<string> {
    return (await this.gitRaw(args, workingTree)).trim();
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
        return [{ path: normalized, blob, mode }];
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

  async ensureRepository(
    authorName: string,
    authorEmail: string,
  ): Promise<string> {
    const before = await this.inspectGitPath(this.repositoryPath);
    if (before.kind === "repository") {
      this.repositoryPath = before.root;
      // An existing repository is never reinitialized after a checkout or
      // revision failure. In particular, this preserves linked worktrees,
      // whose main branch may be checked out elsewhere.
      await this.git(["checkout", "main"]);
      return await this.revision();
    }

    await mkdir(this.repositoryPath, { recursive: true });

    // Recheck after creating a previously absent directory in case another
    // process initialized it concurrently. An ancestor repository is still a
    // scope violation and must be rejected before any Git mutation.
    const after = await this.inspectGitPath(this.repositoryPath);
    if (after.kind === "repository") {
      this.repositoryPath = after.root;
      await this.git(["checkout", "main"]);
      return await this.revision();
    }

    await this.execGit(["init", "-b", "main", this.repositoryPath]);
    await this.assertGitWorktreeRoot(this.repositoryPath);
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

  async createDraftBranch(
    reviewId: string,
    baseRevision: string,
  ): Promise<string> {
    await this.assertGitWorktreeRoot(this.repositoryPath);
    const branch = `draft/${reviewId}`;
    const { draftsRoot, worktree } = this.draftLocation(branch);
    await mkdir(draftsRoot, { recursive: true });
    await this.removeExistingWorktreePath(worktree);
    await this.git(["worktree", "prune"]);
    // The branch name belongs to this review alone. A branch left by an
    // earlier attempt that failed before its draft was recorded is discarded,
    // so a retry does not fail forever on "branch already exists".
    if ((await this.git(["branch", "--list", branch])).trim())
      await this.git(["branch", "-D", branch]);
    await this.git(["worktree", "add", "-b", branch, worktree, baseRevision]);
    this.activeWorktree = worktree;
    return branch;
  }

  async writeDraftFile(relativePath: string, content: string): Promise<void> {
    const normalized = this.safePath(relativePath);
    if (!this.activeWorktree)
      throw new Error("No isolated draft worktree is active.");
    await this.assertGitWorktreeRoot(this.activeWorktree);
    const destination = await this.safeDraftPath(
      this.activeWorktree,
      normalized,
      true,
    );
    await writeFile(destination, content, "utf8");
  }

  async commitAll(
    message: string,
    authorName: string,
    authorEmail: string,
  ): Promise<string> {
    if (!this.activeWorktree)
      throw new Error("No isolated draft worktree is active.");
    await this.git(["add", "--all"], this.activeWorktree);
    await this.git(
      [
        "-c",
        `user.name=${authorName}`,
        "-c",
        `user.email=${authorEmail}`,
        "commit",
        "--allow-empty",
        "-m",
        message,
      ],
      this.activeWorktree,
    );
    return this.git(["rev-parse", "HEAD"], this.activeWorktree);
  }

  async showFile(revision: string, relativePath: string): Promise<string> {
    const normalized = this.safePath(relativePath);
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
    const normalized = this.safePath(relativePath);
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

  async readWorkingFile(relativePath: string): Promise<string> {
    const normalized = this.safePath(relativePath);
    const root = this.activeWorktree ?? this.repositoryPath;
    await this.assertGitWorktreeRoot(root);
    const destination = await this.safeDraftPath(root, normalized, false);
    return readFile(destination, "utf8");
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
      `${base}..${headRevision}`,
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
    } catch {
      return false;
    }
  }

  diff(baseRevision: string, headRevision = "HEAD"): Promise<string> {
    return this.git([
      "diff",
      "--no-ext-diff",
      `${baseRevision}..${headRevision}`,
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

    await this.git(["checkout", "main"]);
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
      "-m",
      `review: publish ${branchName}`,
    ]);
    return this.revision();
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
   * Remove a draft worktree and its branch.  This is intentionally explicit;
   * mergeDraft leaves both resources available to callers for recovery and
   * audit until publication has completed successfully.
   */
  async cleanupDraft(branchName: string): Promise<void> {
    await this.assertGitWorktreeRoot(this.repositoryPath);
    const { worktree } = this.draftLocation(branchName);
    await this.removeExistingWorktreePath(worktree);
    await this.git(["worktree", "prune"]);
    const branch = await this.git(["branch", "--list", branchName]);
    if (branch.trim()) {
      await this.git(["branch", "-D", branchName]);
    }
    if (this.activeWorktree === worktree) {
      this.activeWorktree = null;
    }
  }

  async cleanupDraftBranch(branchName: string): Promise<void> {
    return this.cleanupDraft(branchName);
  }

  async rollbackMain(commit: string): Promise<string> {
    await this.git(["checkout", "main"]);
    await this.git(["revert", "--no-edit", commit]);
    return this.revision();
  }

  private async safeDraftPath(
    root: string,
    normalized: string,
    createParent: boolean,
  ): Promise<string> {
    const rootPath = path.resolve(root);
    await this.assertDirectory(rootPath);
    const destination = path.resolve(rootPath, ...normalized.split("/"));
    const relative = path.relative(rootPath, destination);
    if (
      relative === "" ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error("Unsafe knowledge path");
    }

    const parent = path.dirname(destination);
    if (createParent) {
      await this.ensureDirectoryChain(rootPath, parent);
    } else {
      await this.assertNoSymlinkChain(rootPath, parent);
    }
    await this.assertNoSymlinkChain(rootPath, destination);
    return destination;
  }

  private async assertDirectory(directory: string): Promise<void> {
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error("Unsafe draft worktree path");
    }
  }

  private async ensureDirectoryChain(
    root: string,
    directory: string,
  ): Promise<void> {
    const relative = path.relative(root, directory);
    if (
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error("Unsafe knowledge path");
    }
    let current = root;
    for (const segment of relative ? relative.split(path.sep) : []) {
      current = path.join(current, segment);
      try {
        const info = await lstat(current);
        if (info.isSymbolicLink() || !info.isDirectory()) {
          throw new Error("Unsafe draft path");
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
        await mkdir(current);
      }
    }
  }

  private async assertNoSymlinkChain(
    root: string,
    target: string,
  ): Promise<void> {
    const relative = path.relative(root, target);
    if (
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error("Unsafe knowledge path");
    }
    let current = root;
    for (const segment of relative ? relative.split(path.sep) : []) {
      current = path.join(current, segment);
      try {
        const info = await lstat(current);
        if (info.isSymbolicLink()) {
          throw new Error("Unsafe draft path: symbolic links are not allowed");
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          break;
        }
        throw error;
      }
    }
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

  private safePath(relativePath: string): string {
    const normalized = path.posix.normalize(relativePath.replaceAll("\\", "/"));
    if (
      normalized.startsWith("../") ||
      path.posix.isAbsolute(normalized) ||
      path.win32.isAbsolute(normalized) ||
      /^[A-Za-z]:/.test(normalized) ||
      normalized.includes("\0") ||
      normalized === "."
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
