import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { CliError, EXIT, usage } from "../errors.js";
import {
  change,
  option,
  text,
  type CommandSpec,
  type Context,
  type OptionSpec,
} from "../spec.js";

declare const AKP_PACKAGED: boolean | undefined;

const slug = (name: string): string =>
  name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\.git$/u, "")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 80);

function git(folder: string, ...args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", folder, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    }).trim();
  } catch {
    return null;
  }
}

/** Read as a setting: `git remote` misses one kept in an included file. */
const remoteOf = (root: string) =>
  git(root, "config", "--get", "remote.origin.url");

/** What people call the repository: its remote's name, or its folder's. */
function projectName(root: string): string {
  const remote = remoteOf(root);
  return slug(remote?.split(/[/:]/u).at(-1) ?? path.basename(root));
}

/**
 * Where people open the repository: its remote as a web address, whatever way
 * Git reaches it, and without a user or token someone may have left in it.
 */
export function repositoryAddress(remote: string | null): string | null {
  const parts =
    /^(?:https?:\/\/|ssh:\/\/|git:\/\/)?(?:[^@/]*@)?([a-z0-9.-]+\.[a-z]{2,})(?::\d+(?=\/))?[:/](.+?)(?:\.git)?\/*$/iu.exec(
      remote ?? "",
    );
  if (!parts || !/^[\w.~/-]+$/u.test(parts[2]!)) return null;
  return `https://${parts[1]!.toLowerCase()}/${parts[2]!.replace(/^\/+/u, "")}`;
}

async function push(context: Context): Promise<unknown> {
  const folder = path.resolve(String(context.args[0] ?? "."));
  const root = git(folder, "rev-parse", "--show-toplevel");
  if (!root || !git(folder, "rev-parse", "HEAD"))
    throw usage(
      `${folder} is not a Git repository with a commit.`,
      "Run it inside the repository, or say its folder.",
    );
  const name = option(context, "name") ?? projectName(root);
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/u.test(name))
    throw usage("The name has only lowercase letters, numbers and hyphens.");
  // Loaded here so that no other command waits for the language readers.
  const { allReaders, buildCodeMap } = await import("@akp/code-map");
  const packed = path.join(path.dirname(fileURLToPath(import.meta.url)), "lib");
  const map = await buildCodeMap({
    root,
    repository: name,
    say: context.say,
    extractors: allReaders(
      typeof AKP_PACKAGED !== "undefined" && existsSync(packed)
        ? { libraryFolder: packed.replaceAll("\\", "/") }
        : {},
    ),
  });
  if (!map.files.length)
    throw new CliError({
      code: "NOTHING_TO_MAP",
      message: "No file of this repository is in a language AKP reads.",
      hint: map.gaps.join(" "),
      exitCode: EXIT.USAGE,
    });
  map.gaps.forEach((gap) => context.say(gap));
  const output = option(context, "output");
  if (output) {
    writeFileSync(output, JSON.stringify(map));
    return {
      file: output,
      files: map.files.length,
      symbols: map.symbols.length,
    };
  }
  const content = gzipSync(JSON.stringify(map));
  context.say(
    `${map.files.length} files and ${map.symbols.length} symbols; sending ${(content.length / 1e6).toFixed(1)} MB, without the source`,
  );
  const repositoryUrl = repositoryAddress(remoteOf(root));
  const base = await context.client.base(context.global.base);
  return change(
    context,
    "POST",
    "/v1/projects/maps",
    {
      spaceId: base.spaceId,
      vaultId: base.id,
      slug: name,
      ...(repositoryUrl ? { repositoryUrl } : {}),
      map: context.global.dryRun ? "(the map)" : content.toString("base64"),
    },
    { baseId: base.id },
  );
}

const PROJECT: OptionSpec = {
  flags: "--project <project>",
  description: "Its name; not needed when there is only one",
};

/**
 * Says at which commit this folder is, so that the map tells when it is
 * behind. Only from the branch the map follows, and never in the way.
 */
async function sayWhereItIs(
  context: Context,
  baseId: string | undefined,
): Promise<void> {
  const root = git(process.cwd(), "rev-parse", "--show-toplevel");
  const head = root && git(root, "rev-parse", "HEAD");
  if (!root || !head || !followsMap(root)) return;
  const name = option(context, "project") ?? projectName(root);
  if (name !== projectName(root)) return;
  await context.client
    .call(`/v1/projects/${encodeURIComponent(name)}/map/state`, {
      method: "POST",
      body: { head },
      ...(baseId ? { baseId } : {}),
    })
    .catch(() => undefined);
}

/** The branch whose commits the map follows: the chosen one, or the main. */
function followsMap(root: string): boolean {
  const branch = git(root, "branch", "--show-current");
  const chosen =
    git(root, "config", "--get", "akp.mapBranch") ||
    git(root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")?.replace(
      /^origin\//u,
      "",
    );
  return (
    !!branch && (chosen ? branch === chosen : /^ma(?:in|ster)$/u.test(branch))
  );
}

const HOOKS = ["post-commit", "post-merge", "post-rewrite"] as const;
const FROM = "# >>> akp";
const TO = "# <<< akp";

/** The part of AKP in a hook that may have others. */
function withoutOurs(hook: string): string {
  const from = hook.indexOf(FROM);
  const to = hook.indexOf(TO);
  return from < 0 || to < from
    ? hook
    : hook.slice(0, from) + hook.slice(to + TO.length).replace(/^\n/u, "");
}

const quoted = (value: string) =>
  `'${value.replaceAll("\\", "/").replaceAll("'", "'\\''")}'`;

/**
 * Brings the map up to date by itself after each commit, and the
 * conversation in use when it is asked for. Git runs it on this computer,
 * apart, so a commit never waits nor fails for it.
 */
async function auto(context: Context): Promise<unknown> {
  const root = git(process.cwd(), "rev-parse", "--show-toplevel");
  if (!root)
    throw usage(
      "This is not a Git repository.",
      "Run it inside the repository.",
    );
  const folder = path.resolve(
    root,
    git(root, "rev-parse", "--git-path", "hooks")!,
  );
  const inside = !path.relative(root, folder).startsWith(".git");
  if (git(root, "config", "--get", "core.hooksPath") && inside)
    throw usage(
      `The hooks of this repository are shared with the team, in ${folder}.`,
      "Add 'akp project push --quiet' to them yourselves, or run it in your continuous integration.",
    );
  const off = Boolean(context.options.off);
  const talks = Boolean(context.options.conversation);
  const branch =
    option(context, "branch") ?? git(root, "branch", "--show-current") ?? "";
  if (!off && !branch)
    throw usage("This folder is on no branch.", "Say which one with --branch.");
  if (context.global.dryRun)
    return { folder, hooks: off ? [] : HOOKS, branch, conversation: talks };
  const base = off ? null : await context.client.base(context.global.base);
  const akp = [process.execPath, path.resolve(process.argv[1]!)]
    .map(quoted)
    .join(" ");
  const settings = `--base ${base?.id ?? ""} --quiet`;
  mkdirSync(folder, { recursive: true });
  for (const name of HOOKS) {
    const file = path.join(folder, name);
    const before = existsSync(file) ? readFileSync(file, "utf8") : "";
    const others = withoutOurs(before);
    if (off) {
      if (!before) continue;
      if (others.replace(/^#!.*$/mu, "").trim()) writeFileSync(file, others);
      else rmSync(file);
      continue;
    }
    writeFileSync(
      file,
      `${others.trim() ? others.replace(/\n*$/u, "\n") : "#!/bin/sh\n"}${[
        FROM,
        "(",
        `  [ "$(git branch --show-current)" = ${quoted(branch)} ] && ${akp} project push ${settings}`,
        ...(talks ? [`  ${akp} history import ${settings}`] : []),
        ") >/dev/null 2>&1 &",
        TO,
      ].join("\n")}\n`,
      { mode: 0o755 },
    );
    chmodSync(file, 0o755);
  }
  if (off) git(root, "config", "--unset", "akp.mapBranch");
  else git(root, "config", "akp.mapBranch", branch);
  return off
    ? { automatic: false }
    : { automatic: true, branch, base: base!.name, conversation: talks };
}

/** These answers are written to be read, by a person or by an assistant. */
async function ask(
  context: Context,
  question: string,
  input: Record<string, string | readonly string[] | undefined>,
): Promise<unknown> {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(input))
    for (const one of value === undefined ? [] : [value].flat())
      query.append(name, one);
  const agent = context.client.signedInAs === "AGENT";
  const base =
    agent || context.global.base
      ? await context.client.base(context.global.base)
      : null;
  await sayWhereItIs(context, base?.id);
  const said = await context.client.call<{ text: string }>(
    `/v1/projects/${encodeURIComponent(option(context, "project") ?? "-")}/map/${question}?${query}`,
    base ? { baseId: base.id } : {},
  );
  return context.global.format ? said : said.text;
}

const ALL: OptionSpec = {
  flags: "--all",
  description: "Every item of the long lists",
};
const WITH_ALL = ["symbol", "file", "impact", "classes", "changes"];

const question = (
  name: string,
  summary: string,
  argument: { name: string; description: string } | null,
  examples: readonly string[],
  input: (context: Context) => Record<string, string | string[] | undefined>,
  more: {
    several?: boolean;
    options?: readonly OptionSpec[];
    route?: string;
  } = {},
): CommandSpec => ({
  path: ["code", name],
  summary,
  audience: "AGENT",
  ...(argument
    ? {
        arguments: [
          { ...argument, ...(more.several ? { variadic: true } : {}) },
        ],
      }
    : {}),
  options: [
    PROJECT,
    ...(WITH_ALL.includes(name) ? [ALL] : []),
    ...(more.options ?? []),
  ],
  examples,
  run: (context) =>
    ask(context, more.route ?? name, {
      ...input(context),
      ...(context.options.all ? { all: "true" } : {}),
    }),
});

const REFERENCE = {
  name: "symbol",
  description: "Name, Class.method, file#name or file:line",
} as const;

export const CODE_COMMANDS: readonly CommandSpec[] = [
  {
    path: ["project", "push"],
    summary: "Map a repository on this computer and send the map, not the code",
    audience: "AGENT",
    writes: true,
    arguments: [
      {
        name: "folder",
        description: "The repository; this one by default",
        required: false,
      },
    ],
    options: [
      {
        flags: "--name <name>",
        description: "What the team calls it; the repository's by default",
      },
      {
        flags: "--output <file>",
        description: "Keep the map in a file instead of sending it",
      },
    ],
    examples: ["akp project push", "akp project push ../api --name api"],
    run: push,
  },
  {
    path: ["project", "auto"],
    summary: "Keep the map up to date by itself, after each commit",
    audience: "AGENT",
    writes: true,
    options: [
      {
        flags: "--branch <branch>",
        description: "The one the map follows; this one by default",
      },
      {
        flags: "--conversation",
        description: "Also keep the conversation in use; only you see it",
      },
      { flags: "--off", description: "Stop doing it" },
    ],
    examples: [
      "akp project auto",
      "akp project auto --conversation",
      "akp project auto --off",
    ],
    run: auto,
  },
  question(
    "overview",
    "The whole repository in one page",
    null,
    ["akp code overview", "akp code overview --tokens 800"],
    (context) => ({ tokens: option(context, "tokens") }),
    {
      options: [
        { flags: "--tokens <tokens>", description: "How long the page may be" },
      ],
    },
  ),
  question(
    "find",
    "Functions and classes by what they are about",
    { name: "words", description: "Words, or part of a name" },
    ['akp code find "retry payment"'],
    (context) => ({ q: text(context, 0) }),
    { route: "search" },
  ),
  question(
    "symbol",
    "What a function or class is, who uses it and where",
    REFERENCE,
    ["akp code symbol takeModelTask", "akp code symbol src/auth.ts:42"],
    (context) => ({ ref: text(context, 0) }),
  ),
  question(
    "file",
    "What a file holds and who uses it",
    { name: "file", description: "Its path, or how it ends" },
    ["akp code file src/auth.ts"],
    (context) => ({ path: text(context, 0) }),
  ),
  question(
    "impact",
    "Everything to review when these change, tests included",
    { name: "symbols", description: "Symbols or files" },
    ["akp code impact src/auth.ts", "akp code impact login logout"],
    (context) => ({ ref: [context.args[0] ?? []].flat() }),
    { several: true },
  ),
  {
    ...question(
      "path",
      "How one function reaches another",
      null,
      [],
      () => ({}),
    ),
    arguments: [
      { name: "from", description: REFERENCE.description },
      { name: "to", description: REFERENCE.description },
    ],
    examples: ["akp code path main saveOrder"],
    run: (context) =>
      ask(context, "path", { from: text(context, 0), to: text(context, 1) }),
  },
  question(
    "classes",
    "Class diagram of a place, as text to draw",
    { name: "place", description: "A module, folder or file" },
    ["akp code classes src/billing"],
    (context) => ({ at: text(context, 0) }),
  ),
  question(
    "changes",
    "What changed since an earlier map",
    null,
    ["akp code changes", "akp code changes --since 1a2b3c4"],
    (context) => ({ since: option(context, "since") }),
    {
      options: [
        { flags: "--since <commit>", description: "The one before by default" },
      ],
    },
  ),
  question(
    "purposes",
    "Which modules nobody has explained, and how to propose it",
    null,
    ["akp code purposes"],
    () => ({}),
  ),
];
