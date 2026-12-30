import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CODE_COMMANDS } from "../src/akp/commands/code.js";
import type { Context } from "../src/akp/spec.js";

const command = CODE_COMMANDS.find(
  ({ path: name }) => name.join(" ") === "project auto",
)!;
let folder: string;
const git = (...args: string[]) =>
  execFileSync(
    "git",
    ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
const run = (options: Record<string, unknown> = {}) =>
  command.run({
    args: [],
    options,
    global: {},
    say: () => undefined,
    client: { base: async () => ({ id: "base-1", name: "Notes" }) },
  } as unknown as Context);
const hook = (name = "post-commit") => path.join(folder, ".git/hooks", name);

beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "akp-auto-")));
  git("init", "-q", "-b", "main");
  vi.spyOn(process, "cwd").mockReturnValue(folder);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

describe("a map that follows the commits", () => {
  it("keeps what a hook already did, and takes away only its own", async () => {
    writeFileSync(hook(), "#!/bin/sh\necho theirs\n");
    await run();
    const text = readFileSync(hook(), "utf8");
    expect(text).toMatch(/^#!\/bin\/sh\necho theirs\n# >>> akp\n/u);
    expect(text).toContain("project push --base base-1 --quiet");
    expect(text).not.toContain("history import");
    expect(git("config", "akp.mapBranch")).toBe("main");
    // Again, with another choice: it takes its own place.
    await run({ conversation: true });
    const again = readFileSync(hook(), "utf8");
    expect(again.match(/>>> akp/gu)).toHaveLength(1);
    expect(again).toContain("history import --base base-1 --quiet");
    await run({ off: true });
    expect(readFileSync(hook(), "utf8")).toBe("#!/bin/sh\necho theirs\n");
    expect(existsSync(hook("post-merge"))).toBe(false);
  });

  it("runs only in the branch it follows, and no commit waits for it", async () => {
    const said = path.join(folder, "said.txt");
    const fake = path.join(folder, "it's akp.js");
    writeFileSync(
      fake,
      `require("node:fs").appendFileSync(${JSON.stringify(said)},process.argv.slice(2).join(" ")+"\\n")`,
    );
    const argv = process.argv;
    process.argv = [argv[0]!, fake];
    await run();
    process.argv = argv;
    git("commit", "-q", "--allow-empty", "-m", "one");
    await vi.waitFor(
      () =>
        expect(readFileSync(said, "utf8")).toBe(
          "project push --base base-1 --quiet\n",
        ),
      { timeout: 10_000 },
    );
    git("checkout", "-q", "-b", "other");
    git("commit", "-q", "--allow-empty", "-m", "two");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(readFileSync(said, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("does not touch hooks that the team shares", async () => {
    git("config", "core.hooksPath", "hooks");
    await expect(run()).rejects.toThrow(/shared with the team/u);
  });
});
