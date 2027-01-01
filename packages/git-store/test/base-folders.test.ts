import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GitKnowledgeStore } from "../src/index.js";

const execFileAsync = promisify(execFile);

describe("bases in one managed repository", { timeout: 60_000 }, () => {
  const first = randomUUID();
  const second = randomUUID();
  const file = "10-sources/ingested/source-0123456789abcdef.md";
  let directory: string;
  let root: GitKnowledgeStore;
  let initial: string;

  const git = async (args: string[]) =>
    (
      await execFileAsync("git", [
        "-C",
        path.join(directory, "managed"),
        ...args,
      ])
    ).stdout.trim();

  const publish = async (store: GitKnowledgeStore, content: string) => {
    const base = await store.revision();
    const branch = await store.createDraftBranch(randomUUID(), base);
    await store.writeDraftFile(file, content);
    const head = await store.commitAll("draft", "Test", "test@localhost");
    return store.mergeDraft(branch, base, head, "Test", "test@localhost");
  };

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "akp-bases-"));
    root = new GitKnowledgeStore(path.join(directory, "managed"), { root: "" });
    initial = await root.ensureRepository("Test", "test@localhost");
  });
  afterAll(() => rm(directory, { recursive: true, force: true }));

  it("keeps the same path of three bases apart", async () => {
    const a = root.scoped(`bases/${first}`);
    const b = root.scoped(`bases/${second}`);
    await publish(root, "root text");
    await publish(a, "first text");
    const head = await publish(b, "second text");

    expect(await root.showFile(head, file)).toBe("root text");
    expect(await a.showFile(head, file)).toBe("first text");
    expect(await b.showFile(head, file)).toBe("second text");
    for (const store of [root, a, b])
      expect(await store.changedPathsBetween(initial, head)).toEqual([
        { path: file, operation: "CREATE" },
      ]);
    const difference = await a.diff(initial, head);
    expect(difference).toContain("first text");
    expect(difference).not.toMatch(/root text|second text|bases\//u);
    expect(await root.diff(initial, head)).not.toMatch(/first text|second/u);
    expect((await a.listTreeEntries(head)).map((entry) => entry.path)).toEqual([
      file,
    ]);
  });

  it("lets no base name another one's file", async () => {
    const head = await root.revision();
    await expect(root.showFile(head, `bases/${first}/${file}`)).rejects.toThrow(
      "Unsafe knowledge path",
    );
    await expect(
      root.scoped(`bases/${second}`).showFile(head, `../${first}/${file}`),
    ).rejects.toThrow("Unsafe knowledge path");
    expect(
      await root
        .scoped(`bases/${second}`)
        .hasFileAtRevision(head, `bases/${first}/${file}`),
    ).toBe(false);
    expect(() => root.scoped("bases/../other")).toThrow("MANAGED_ROOT_INVALID");
  });

  it("reads any repository whole when it is not the managed one", async () => {
    const whole = new GitKnowledgeStore(path.join(directory, "managed"));
    const head = await whole.revision();
    expect(await whole.showFile(head, `bases/${first}/${file}`)).toBe(
      "first text",
    );
  });

  it("publishes only the reviewed files after a publication was cut short", async () => {
    const store = root.scoped(`bases/${first}`);
    const base = await store.revision();
    const abandoned = await store.createDraftBranch(randomUUID(), base);
    await store.writeDraftFile("rules/abandoned.md", "never committed");
    await store.commitAll("draft", "Test", "test@localhost");
    // The process stopped between applying the draft and committing it.
    await git(["merge", "--squash", abandoned]);

    const other = root.scoped(`bases/${second}`);
    const branch = await other.createDraftBranch(randomUUID(), base);
    await other.writeDraftFile("rules/next.md", "next text");
    const head = await other.commitAll("draft", "Test", "test@localhost");
    const published = await other.mergeDraft(
      branch,
      base,
      head,
      "Test",
      "test@localhost",
    );

    expect(await git(["show", "--name-only", "--format=", published])).toBe(
      `bases/${second}/rules/next.md`,
    );
    expect(await git(["status", "--porcelain"])).toBe("");
  });

  it("keeps publishing after a rollback that later changes make impossible", async () => {
    const store = root.scoped(`bases/${first}`);
    const overtaken = await publish(store, "one\n");
    const latest = await publish(store, "two\n");

    await expect(store.rollbackMain(overtaken)).rejects.toMatchObject({
      code: "ROLLBACK_CONFLICT",
    });
    await expect(store.rollbackMain("0".repeat(40))).rejects.not.toHaveProperty(
      "code",
      "ROLLBACK_CONFLICT",
    );
    expect(await store.revision()).toBe(latest);
    expect(await git(["status", "--porcelain"])).toBe("");

    const next = await publish(store, "three\n");
    expect(await store.showFile(next, file)).toBe("three");
  });

  it("reads what Git says in English wherever it runs", () => {
    const environment = root["gitEnvironment"]();
    expect(environment.LC_ALL).toBe("C");
    expect(environment.LANGUAGE).toBe("");
  });

  it("opens the repository while a publication holds its index", async () => {
    const lock = path.join(directory, "managed", ".git", "index.lock");
    await writeFile(lock, "");
    try {
      expect(await root.ensureRepository("Test", "test@localhost")).toBe(
        await root.revision(),
      );
    } finally {
      await rm(lock);
    }
  });

  it("finds which files of a base have an id", async () => {
    const store = root.scoped(`bases/${first}`);
    const document = (id: string) => `---\nid: ${id}\n---\ntext\n`;
    const base = await store.revision();
    const branch = await store.createDraftBranch(randomUUID(), base);
    await store.writeDraftFile("ids/plain.md", document("RULE-1.0 (a+b)"));
    await store.writeDraftFile("ids/quoted.md", document('"RULE-1.0 (a+b)"'));
    await store.writeDraftFile("ids/longer.md", document("RULE-1.0 (a+b)c"));
    const head = await store.commitAll("draft", "Test", "test@localhost");
    const published = await store.mergeDraft(
      branch,
      base,
      head,
      "Test",
      "test@localhost",
    );
    expect(await store.filesDeclaringId(published, "RULE-1.0 (a+b)")).toEqual([
      "ids/plain.md",
      "ids/quoted.md",
    ]);
    expect(await store.filesDeclaringId(published, "NONE")).toEqual([]);
    expect(await root.filesDeclaringId(published, "RULE-1.0 (a+b)")).toEqual(
      [],
    );
  });
});
