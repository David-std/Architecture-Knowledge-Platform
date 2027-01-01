import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conversationsOf, saidIn, titleOf } from "../src/akp/conversations.js";

const place = mkdtempSync(path.join(tmpdir(), "akp-talks-"));
const home = path.join(place, "home");
const repository = path.join(place, "work", "shop");
const worktree = path.join(place, "work", "shop-fix");
const other = path.join(place, "work", "other");
const git = (folder: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { stdio: "ignore" },
  );
const log = (name: string, minutesAgo: number, ...lines: object[]) => {
  const file = path.join(home, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n"));
  const at = new Date(Date.now() - minutesAgo * 60_000);
  utimesSync(file, at, at);
  return file;
};

let first: string;
let second: string;

beforeAll(() => {
  for (const folder of [repository, other]) {
    mkdirSync(folder, { recursive: true });
    git(folder, "init", "-q");
    git(folder, "commit", "-q", "--allow-empty", "-m", "one");
  }
  git(repository, "worktree", "add", "-q", worktree);
  first = log(".one/projects/shop/a.jsonl", 5, {
    type: "user",
    sessionId: "s-1",
    cwd: worktree,
    message: { role: "user", content: "\nFix the queue\nplease" },
  });
  second = log(
    ".two/sessions/2026/01/02/b.jsonl",
    1,
    { type: "session_meta", payload: { cwd: repository } },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "Done" }],
      },
    },
  );
  log(".one/projects/other/c.jsonl", 0, { type: "user", cwd: other });
  log(".one/cache/d.jsonl", 0, { type: "user", cwd: repository });
  log("visible/sessions/e.jsonl", 0, { type: "user", cwd: repository });
});
afterAll(() => rmSync(place, { recursive: true, force: true }));

describe("the conversations an assistant keeps", () => {
  it("are found by the repository they worked in, whoever keeps them", async () => {
    const found = await conversationsOf(worktree, home);
    expect(found.map(({ file }) => file)).toEqual([second, first]);
    expect(await conversationsOf(place, home)).toEqual([]);
  });

  it("are read as what was said, with what was asked as their title", async () => {
    const { messages, session } = await saidIn(first);
    expect(session).toBe("s-1");
    expect(messages).toEqual([
      { by: "PERSON", at: null, text: "Fix the queue\nplease" },
    ]);
    expect(titleOf(messages)).toBe("Fix the queue");
    expect((await saidIn(second)).messages).toHaveLength(1);
  });
});
