import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Command } from "commander";
import { parse } from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RECOMMEND_COMMANDS } from "../src/akp/commands/recommend.js";
import { scaffoldText } from "../src/akp/scaffold.js";
import {
  versionsAmong,
  readFacts,
  recommend,
  recommendationText,
  type Facts,
} from "../src/akp/recommend.js";
import { addGlobalOptions, register } from "../src/akp/spec.js";

const facts = (changed: Partial<Facts> = {}): Facts => ({
  textDocuments: 40,
  tokens: 60_000,
  codeTokens: 0,
  otherDocuments: 0,
  instructionWords: 300,
  organized: false,
  indexTokens: null,
  versions: 0,
  documents: 40,
  state: false,
  people: 1,
  changes: 12,
  ...changed,
});

describe("the method recommended", () => {
  it("is the simplest one until something asks for more", () => {
    const result = recommend(facts(), {});
    expect(result.method).toBe("DIRECT");
    expect(
      result.wouldChange.map(({ question, method }) => [question, method]),
    ).toEqual([
      ["restricted", "PLATFORM"],
      ["approval", "PLATFORM"],
      ["shared", "PLATFORM"],
      ["repeated", "FOLDER"],
    ]);
  });

  it("does not move up for size or people alone", () => {
    const large = facts({ tokens: 5_000_000, people: 30, otherDocuments: 900 });
    expect(recommend(large, {}).method).toBe("DIRECT");
    const many = facts({ documents: 601 });
    expect(recommend(many, {}).method).toBe("DIRECT");
    // Organizing that many is what costs too much, and only for who needs it.
    const search = recommend(many, { repeated: true });
    expect(search.method).toBe("PLATFORM");
    expect(search.next.join(" ")).toContain("organize only those");
    expect(
      recommend(facts({ documents: 600 }), { repeated: true }).method,
    ).toBe("FOLDER");
  });

  it("asks for the platform for a large program with documents, and for neither alone", () => {
    const program = facts({ codeTokens: 400_000 });
    expect(recommend(program, { repeated: true }).method).toBe("PLATFORM");
    expect(recommend(program, { repeated: true }).why.join(" ")).toContain(
      "map of who uses each part of the code",
    );
    const alone = recommend(program, {});
    expect(alone.method).toBe("DIRECT");
    expect(alone.why.join(" ")).toContain("what the code does not say");
    const fits = facts({ codeTokens: 150_000 });
    expect(recommend(fits, { repeated: true }).method).toBe("FOLDER");
    const notes = facts({ codeTokens: 400_000, tokens: 2_000, documents: 3 });
    expect(recommend(notes, { repeated: true }).method).toBe("DIRECT");
  });

  it("does not organize what is read whole for the same", () => {
    const few = facts({ tokens: 6_000 });
    expect(recommend(few, { repeated: true }).method).toBe("DIRECT");
    // It would say yes to the question and still not change: it is not asked.
    expect(
      recommend(few, {}).wouldChange.map(({ question }) => question),
    ).not.toContain("repeated");
    expect(
      recommend(facts({ tokens: 6_000, otherDocuments: 3 }), {
        repeated: true,
      }).method,
    ).toBe("FOLDER");
  });

  it.each(["restricted", "approval", "shared"] as const)(
    "is the platform when the answer to %s is yes, however small",
    (question) => {
      const result = recommend(facts({ tokens: 500 }), { [question]: true });
      expect(result.method).toBe("PLATFORM");
      expect(result.why).toHaveLength(1);
      expect(result.wouldChange).toEqual([]);
    },
  );

  it("keeps who has an organized folder in it", () => {
    const result = recommend(facts({ organized: true }), { repeated: false });
    expect(result.method).toBe("FOLDER");
    expect(result.next.join(" ")).not.toContain("akp init");
    const long = facts({ organized: true, indexTokens: 12_000 });
    expect(recommend(long, {}).next.join()).toContain("Divide the index");
  });

  it("does not prepare what an assistant already reads whole", () => {
    const next = (changed: Partial<Facts>) =>
      recommend(facts({ instructionWords: null, ...changed }), {}).next[0];
    expect(next({ tokens: 2_000 })).toContain(
      "Nothing to prepare for a single conversation",
    );
    expect(next({ tokens: 60_000 })).toContain("Prepare it: akp init");
  });

  it("says when the instructions are too long", () => {
    const text = recommendationText(
      recommend(facts({ instructionWords: 4_000 }), {}),
    );
    expect(text).toContain("Shorten AGENTS.md: it has 4,000 words");
    expect(text).not.toContain("Go on as you are");
  });
});

it("tells the versions kept by hand from names that only look alike", () => {
  expect(
    versionsAmong([
      ...["round_20260101_v1/a.md", "round_20260102_v2/a.md", "round_v3/b.md"],
      ...["plan.docx", "plan (1).docx", "plan final.docx", "plan_v2.docx"],
      ...["adr/0001-one.md", "adr/0002-two.md", "adr/0003-three.md"],
      ...["api/v1/x.ts", "api/v2/x.ts", "api/v3/x.ts"],
      ...["log/2026-01-01-a.md", "log/2026-01-02-b.md", "log/2026-01-03-c.md"],
    ]),
  ).toBe(7);
});

// Git is started many times, which takes long on a busy computer.
describe("what is read of a folder", { timeout: 60_000 }, () => {
  let folder: string;
  const write = (file: string, content: string) => {
    mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    writeFileSync(path.join(folder, file), content);
  };
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", folder, ...args], { stdio: "pipe" });
  const commit = (email: string) => {
    git("add", "-A");
    git(
      ...["-c", "user.name=Someone", "-c", `user.email=${email}`],
      ...["-c", "commit.gpgsign=false", "commit", "-qm", "change"],
    );
  };

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "akp-recommend-"));
    write("AGENTS.md", "Run the tests first");
    write("docs/one.md", "a".repeat(4_000));
    write("docs/contract.PDF", "%PDF");
    write("src/main.ts", "b".repeat(9_000));
    write("node_modules/thing/README.md", "c".repeat(9_000));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it("counts documents apart from code, without Git", () => {
    expect(readFacts(folder)).toEqual({
      textDocuments: 2,
      codeTokens: 2_250,
      tokens: 1_005,
      otherDocuments: 1,
      instructionWords: 4,
      organized: false,
      indexTokens: null,
      versions: 0,
      documents: 3,
      state: false,
      people: null,
      changes: null,
    });
  });

  it("counts who changes the documents, and leaves out what Git ignores", () => {
    git("init", "-q");
    write(".gitignore", "drafts/\nnode_modules/\n");
    write("drafts/idea.md", "d".repeat(9_000));
    commit("ana@example.test");
    write("docs/one.md", "a".repeat(4_000) + "\n");
    commit("Ana@example.test");
    write("docs/two.md", "two");
    commit("beto@example.test");
    write("docs/two.md", "2");
    commit("49+helper[bot]@example.test");
    write("src/main.ts", "only code");
    commit("eva@example.test");
    expect(readFacts(folder)).toMatchObject({
      textDocuments: 3,
      people: 2,
      changes: 3,
    });
  });

  it("knows a repository without commits, and an organized folder", () => {
    git("init", "-q");
    // An example or a dependency inside is not the folder of the project.
    write("examples/other/knowledge/index.md", "# Index");
    write("examples/other/knowledge/log.md", "# Log");
    expect(readFacts(folder).organized).toBe(false);
    write("knowledge/index.md", "# Index");
    write("knowledge/log.md", "# Log");
    expect(readFacts(folder)).toMatchObject({ organized: true, people: null });
  });

  it("counts once a document kept in several versions", () => {
    for (const round of [1, 2, 3]) write(`rounds/draft_v${round}/a.md`, "a");
    expect(readFacts(folder)).toMatchObject({
      textDocuments: 5,
      documents: 4,
      versions: 3,
    });
  });

  const run = async (...args: string[]) => {
    const out: string[] = [];
    const program = new Command().name("akp").exitOverride();
    addGlobalOptions(program);
    register(program, [], RECOMMEND_COMMANDS, {
      terminal: {
        interactive: false,
        width: 100,
        out: (text) => out.push(text),
        err: (text) => out.push(text),
        exit: () => undefined,
      },
    });
    await program.parseAsync(args, { from: "user" });
    return JSON.parse(out.join("\n"));
  };

  it("answers without a server, an account or a question", async () => {
    expect(await run("recommend", folder)).toMatchObject({
      method: "DIRECT",
      answers: {},
    });
    expect(
      await run("recommend", folder, "--approval", "--no-shared"),
    ).toMatchObject({
      method: "PLATFORM",
      answers: { approval: true, shared: false },
    });
    expect(await run("recommend", path.join(folder, "nothing"))).toMatchObject({
      error: { code: "FOLDER_NOT_FOUND" },
    });
  });

  it("prepares a project and never changes what it had", async () => {
    const planned = await run("init", folder, "--dry-run");
    expect(planned).toMatchObject({ dryRun: true, method: "DIRECT" });
    expect(existsSync(path.join(folder, "STATE.md"))).toBe(false);

    const made = await run("init", folder);
    expect(made.created).toEqual(planned.created);
    expect(made.kept).toEqual(["AGENTS.md"]);
    expect(made.next.join(" ")).toContain("Your AGENTS.md was not changed");
    expect(readFileSync(path.join(folder, "AGENTS.md"), "utf8")).toBe(
      "Run the tests first",
    );
    expect(existsSync(path.join(folder, "knowledge/WIKI.md"))).toBe(false);
    // The drafts of anyone stay out of Git.
    git("init", "-q");
    write("work/draft.md", "x");
    expect(git("status", "--porcelain", "-uall").toString()).not.toContain(
      "draft",
    );

    // Moving up adds the wiki, and moves nothing.
    write("STATE.md", "mine");
    const up = await run("init", folder, "--method", "folder");
    expect(up.created).toEqual([
      ".agents/skills/add/SKILL.md",
      ".agents/skills/ask/SKILL.md",
      "knowledge/WIKI.md",
      "knowledge/index.md",
      "knowledge/wiki/.gitkeep",
    ]);
    expect(readFileSync(path.join(folder, "STATE.md"), "utf8")).toBe("mine");
    expect(readFacts(folder).organized).toBe(true);
    expect((await run("init", folder)).created).toEqual([]);
    expect(scaffoldText(up)).toContain("  .agents/skills/\n");
  });

  it("keeps earlier versions where nobody empties them and Git sees them", async () => {
    const made = await run("init", folder, "--method", "folder");
    git("init", "-q");
    write("archive/plan-v1.md", "one");
    write("work/plan-v1.md", "one");
    const seen = git("status", "--porcelain", "-uall").toString();
    expect(seen).toContain("archive/plan-v1.md");
    expect(seen).not.toContain("work/plan-v1.md");

    const read = (file: string) =>
      readFileSync(path.join(folder, file), "utf8");
    const reshape = read(".agents/skills/reshape/SKILL.md");
    expect(reshape).toContain("Earlier versions go to `archive/`");
    expect(reshape).toContain("checksum");
    // No command sends something to keep to the place that can be emptied.
    for (const file of made.created as string[])
      if (file.endsWith(".md")) expect(read(file)).not.toMatch(/work\/\w/u);

    // What is put away in its place is no longer disorder.
    for (const version of [1, 2, 3]) write(`archive/plan_v${version}.md`, "x");
    expect(readFacts(folder).versions).toBe(0);
    for (const version of [1, 2, 3]) write(`plan_v${version}.md`, "x");
    expect(readFacts(folder).versions).toBe(3);

    // The method says what each place it creates is for.
    const method = read("knowledge/METHOD.md");
    for (const place of made.created as string[])
      if (place.endsWith("/.gitkeep") && !place.includes("wiki"))
        expect(method).toContain(`\`${place.replace(".gitkeep", "")}\``);
  });

  it("also prepares it for assistants that look elsewhere", async () => {
    const made = await run(
      ...["init", folder, "--method", "direct"],
      ...["--skills-in", ".helper", "--rules-in", "HELPER.md"],
    );
    expect(made.created).toContain(".helper/skills/sync/SKILL.md");
    expect(readFileSync(path.join(folder, "HELPER.md"), "utf8")).toContain(
      "AGENTS.md",
    );
    for (const wrong of ["../out", ".a/../../b", "/tmp", ".git"])
      expect(
        await run("init", folder, "--method", "direct", "--skills-in", wrong),
      ).toHaveProperty("error");
  });

  it("creates nothing when a folder is not enough", async () => {
    expect(await run("init", folder, "--approval")).toMatchObject({
      error: { code: "PLATFORM_RECOMMENDED" },
    });
    expect(existsSync(path.join(folder, "STATE.md"))).toBe(false);
  });

  it("gives commands that follow the format assistants read", async () => {
    await run("init", folder, "--method", "folder");
    const skills = path.join(folder, ".agents/skills");
    expect(readdirSync(skills)).toHaveLength(8);
    for (const name of readdirSync(skills)) {
      const [, head = "", body = ""] = readFileSync(
        path.join(skills, name, "SKILL.md"),
        "utf8",
      ).split(/^---$/mu);
      const { name: said, description } = parse(head);
      expect(said).toBe(name);
      expect(description.length).toBeLessThan(1024);
      expect(body.trim()).toMatch(/^# /u);
    }
  });
});
