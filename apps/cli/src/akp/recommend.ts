import { execFileSync } from "node:child_process";
import { existsSync, opendirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** From the simplest to the one that costs most to keep. */
export type Method = "DIRECT" | "FOLDER" | "PLATFORM";

/** What a folder cannot say about itself. */
export type Question = "restricted" | "approval" | "shared" | "repeated";
export type Answers = Partial<Record<Question, boolean>>;

/** In the order they are asked: the first yes settles it. */
export const QUESTIONS: Readonly<
  Record<Question, { ask: string; when: string; leadsTo: Method }>
> = {
  restricted: {
    ask: "Must some people of the project not see part of it?",
    when: "some people must not see part of it, and a separate repository does not solve it",
    leadsTo: "PLATFORM",
  },
  approval: {
    ask: "Must each approval be kept with its evidence, beyond a pull request?",
    when: "each approval must be kept with its evidence, and a pull request is not enough",
    leadsTo: "PLATFORM",
  },
  shared: {
    ask: "Do several people, with their assistants, change the same knowledge at once, for months or across repositories?",
    when: "several people, with their assistants, change the same knowledge at once, for months or across repositories",
    leadsTo: "PLATFORM",
  },
  repeated: {
    ask: "Do the tasks go back to the same documents again and again, or cross many of them?",
    when: "the tasks go back to the same documents again and again, or cross many of them",
    leadsTo: "FOLDER",
  },
};
const ORDER = Object.keys(QUESTIONS) as Question[];

export interface Facts {
  /** Documents that are text: Markdown and the like. Code is not counted. */
  textDocuments: number;
  /** Their size, at four bytes a token: an estimate. */
  tokens: number;
  /** Size of the program, if there is one, in tokens: it is no document. */
  codeTokens: number;
  /** PDF, Office and books, which an assistant has to convert to read. */
  otherDocuments: number;
  /** Words of AGENTS.md, or null when there is none. */
  instructionWords: number | null;
  /** An index and a log side by side, here or one folder down. */
  organized: boolean;
  /** Size of that index, which is read again for each source added. */
  indexTokens: number | null;
  /** Files and folders that look like versions of another beside them. */
  versions: number;
  /** Documents of any kind, with the versions of each counted once. */
  documents: number;
  /** There is a page with the state of the work. */
  state: boolean;
  /** Of the documents, in the last 90 days; null without a Git history. */
  people: number | null;
  changes: number | null;
}

/**
 * One answer from an organized folder took 13,055 tokens on average in the
 * only small comparison published. Reading less than that whole costs no more.
 */
export const WORTH_ORGANIZING_TOKENS = 13_000;
/** Below it, a model provider advises giving the documents whole. */
export const ONE_READING_TOKENS = 200_000;
/** The longest file of instructions in the study of 138 tasks. */
export const LONG_INSTRUCTIONS_WORDS = 2_000;
/**
 * The largest set organized in a published measurement: it took 17 hours and
 * 200 million tokens, ten times those of a set four times smaller.
 */
export const MOST_ORGANIZED_DOCUMENTS = 600;
/** About a hundred lines of it, where its author stops vouching for one. */
export const LONG_INDEX_TOKENS = 10_000;
const DAYS = 90;

const TEXT = new Set(["md", "mdx", "markdown", "txt", "rst", "adoc", "org"]);
const OTHER = new Set(
  "pdf doc docx odt ppt pptx odp xls xlsx ods epub".split(" "),
);
/** What people write in them by hand; data and generated files are left out. */
const CODE = new Set(
  "ts tsx js jsx mjs cjs vue svelte py java kt kts scala go rs rb php cs fs c h cc cpp hpp m mm swift dart lua r jl ex exs erl clj hs ml sql sh ps1 html css scss".split(
    " ",
  ),
);
const SKIPPED = new Set(["node_modules", "vendor", "dist", "build", "target"]);

const extension = (file: string) =>
  path.extname(file).slice(1).toLocaleLowerCase("en");

function git(folder: string, ...args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", folder, ...args], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
  } catch {
    return null;
  }
}

/** Hidden folders, links and what a build leaves are not looked at. */
function walk(root: string, inside = ""): string[] {
  const found: string[] = [];
  const directory = opendirSync(path.join(root, inside));
  try {
    for (
      let entry = directory.readSync();
      entry;
      entry = directory.readSync()
    ) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const file = inside ? `${inside}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        // Another repository inside is another project.
        if (
          !SKIPPED.has(entry.name) &&
          !existsSync(path.join(root, file, ".git"))
        )
          found.push(...walk(root, file));
      } else if (entry.isFile()) found.push(file);
    }
  } finally {
    directory.closeSync();
  }
  return found;
}

const sizeOf = (file: string): number => {
  try {
    const entry = statSync(file);
    return entry.isFile() ? entry.size : 0;
  } catch {
    return 0; // Deleted, and not yet committed.
  }
};

/** The name without what people add to keep an earlier version by hand. */
const unversioned = (name: string) =>
  name
    .toLocaleLowerCase("en")
    .replace(/[ _.-]*\(\d+\)|[ _.-]+(?:copy|copia|final|old|backup)\b/gu, "")
    .replace(/[ _.-]+(?:v\d+(?:\.\d+)*|20\d{6})(?![a-z0-9])/gu, "");

/** In the same folder and with the same name but for its version: 3 or more. */
export function versionsAmong(files: readonly string[]): number {
  const seen = new Map<string, Set<string>>();
  for (const file of files) {
    const parts = file.split("/");
    for (const [depth, name] of parts.entries()) {
      const plain = unversioned(name);
      if (plain === name.toLocaleLowerCase("en") && depth < parts.length - 1)
        continue;
      const place = [...parts.slice(0, depth), plain].join("/");
      seen.set(place, (seen.get(place) ?? new Set()).add(name));
      break; // What is inside a version is part of it.
    }
  }
  return [...seen.values()]
    .filter((names) => names.size >= 3)
    .reduce((sum, names) => sum + names.size, 0);
}

/** Counts; it keeps no name and no content, and writes nothing. */
export function readFacts(folder: string): Facts {
  // With Git, what the project ignores is not part of it.
  const listed = git(
    folder,
    ...["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  );
  const all =
    listed === null
      ? walk(folder)
      : [...new Set(listed.split("\0").filter(Boolean))].filter(
          (file) => !file.split("/").some((part) => SKIPPED.has(part)),
        );
  // Where the method keeps drafts and earlier versions is in order already.
  const files = all.includes("knowledge/METHOD.md")
    ? all.filter((file) => !/^(?:archive|work)\//u.test(file))
    : all;
  const texts = files
    .filter((file) => TEXT.has(extension(file)))
    .map((file) => ({ file, size: sizeOf(path.join(folder, file)) }))
    .filter(({ size }) => size > 0);
  const names = new Set(texts.map(({ file }) => file.toLowerCase()));

  const authors =
    listed === null || git(folder, "rev-parse", "HEAD") === null
      ? null
      : git(
          folder,
          "log",
          `--since=${DAYS} days ago`,
          "--no-merges",
          "--format=%aE",
          "--",
          ...[...TEXT, ...OTHER].map((kind) => `*.${kind}`),
        );
  const changes = authors
    ?.split("\n")
    .map((author) => author.trim().toLowerCase())
    .filter((author) => author && !author.includes("[bot]"));

  const index = texts.find(
    ({ file }) =>
      /^(?:[^/]+\/)?index\.md$/iu.test(file) &&
      names.has(
        path.posix.join(path.posix.dirname(file), "log.md").toLowerCase(),
      ),
  );
  const instructions = texts.find(({ file }) => file === "AGENTS.md");
  return {
    textDocuments: texts.length,
    tokens: Math.round(texts.reduce((sum, { size }) => sum + size, 0) / 4),
    codeTokens: Math.round(
      files
        .filter((file) => CODE.has(extension(file)))
        .reduce((sum, file) => sum + sizeOf(path.join(folder, file)), 0) / 4,
    ),
    otherDocuments: files.filter((file) => OTHER.has(extension(file))).length,
    instructionWords: instructions
      ? readFileSync(path.join(folder, instructions.file), "utf8")
          .split(/\s+/u)
          .filter(Boolean).length
      : null,
    organized: index !== undefined,
    indexTokens: index ? Math.round(index.size / 4) : null,
    versions: versionsAmong(files),
    documents: new Set(
      files
        .filter(
          (file) => TEXT.has(extension(file)) || OTHER.has(extension(file)),
        )
        .map((file) => file.split("/").map(unversioned).join("/")),
    ).size,
    state: names.has("state.md"),
    people: changes ? new Set(changes).size : null,
    changes: changes ? changes.length : null,
  };
}

const small = (facts: Facts) =>
  facts.otherDocuments === 0 && facts.tokens < WORTH_ORGANIZING_TOKENS;

const tooMany = (facts: Facts) => facts.documents > MOST_ORGANIZED_DOCUMENTS;

/** A program that does not fit in one reading, whatever is written beside it. */
const largeProgram = (facts: Facts) => facts.codeTokens > ONE_READING_TOKENS;

function methodFor(facts: Facts, answers: Answers): Method {
  if (answers.restricted || answers.approval || answers.shared)
    return "PLATFORM";
  if (facts.organized) return "FOLDER";
  if (!answers.repeated || small(facts)) return "DIRECT";
  // Code alone is no reason, and documents alone neither: both together are.
  return tooMany(facts) || largeProgram(facts) ? "PLATFORM" : "FOLDER";
}

export interface Recommendation {
  method: Method;
  why: string[];
  /** Questions without an answer that would lead to another method. */
  wouldChange: Array<{ question: Question; when: string; method: Method }>;
  next: string[];
  facts: Facts;
  answers: Answers;
}

const number = (value: number) => value.toLocaleString("en-US");

/** Fixed rules: the same folder and answers always get the same method. */
export function recommend(facts: Facts, answers: Answers): Recommendation {
  const method = methodFor(facts, answers);
  const why = ORDER.filter(
    (question) =>
      answers[question] &&
      (QUESTIONS[question].leadsTo === method || method === "PLATFORM"),
  ).map((question) => `You said that ${QUESTIONS[question].when}.`);
  const next: string[] = [];

  const forSize =
    method === "PLATFORM" &&
    !answers.restricted &&
    !answers.approval &&
    !answers.shared;
  if (forSize && largeProgram(facts))
    why.push(
      `There are about ${number(facts.codeTokens)} tokens of code, more than fit in one reading, and documents that the tasks go back to. AKP searches the documents, has a map of who uses each part of the code, and gives the assistant only what it needs of both.`,
    );
  if (forSize && tooMany(facts))
    why.push(
      `There are ${number(facts.documents)} different documents. Having an assistant organize 600 took 17 hours and 200 million tokens in the only measurement published, and it grows faster than they do. A search does not need them organized.`,
    );
  if (method === "FOLDER" && facts.organized)
    why.push("There is an index and a log already: someone keeps this folder.");
  if (method === "DIRECT") {
    why.push(
      answers.repeated
        ? `The documents add up to about ${number(facts.tokens)} tokens: reading them whole costs no more than an answer from an organized folder.`
        : "Nothing seen in the folder asks for more, and the simplest method that is enough is the best one.",
    );
  }
  if (method !== "PLATFORM" && facts.tokens > ONE_READING_TOKENS)
    why.push(
      `About ${number(facts.tokens)} tokens of documents do not fit in one reading. That alone is no reason to move up: an assistant searches the files.`,
    );

  if (method !== "PLATFORM" && facts.codeTokens > facts.tokens)
    why.push(
      "Most of this is code, and this is not for the code: an assistant reads it where it is. It is for what the code does not say, as rules, decisions and research.",
    );

  if (method === "DIRECT") {
    if (facts.instructionWords === null)
      next.push(
        small(facts)
          ? "Nothing to prepare for a single conversation: an assistant reads all of this. If the work goes on over several, use akp init: a conversation forgets when it ends or fills up, and the state, the decisions and the log are there for the next one."
          : "Prepare it: akp init. It adds the rules for the assistant, a page with the state of the work, decisions and a log.",
      );
    else if (facts.instructionWords <= LONG_INSTRUCTIONS_WORDS)
      next.push(
        facts.state
          ? "Go on as you are: there is nothing to add."
          : "Go on as you are. If each conversation starts from nothing, akp init adds a page with the state of the work, decisions and a log.",
      );
  }
  if (method === "FOLDER")
    next.push(
      facts.organized
        ? "Ask the assistant to check the folder from time to time: contradictions, statements without a source, pages nothing links to."
        : "Prepare it: akp init --method folder. Then add the sources that are used, not all there are.",
    );
  if (facts.organized && (facts.indexTokens ?? 0) > LONG_INDEX_TOKENS)
    next.push(
      `Divide the index by subjects and give the assistant a search over the files: it has about ${number(facts.indexTokens ?? 0)} tokens, read again for each source added.`,
    );
  if (method === "PLATFORM")
    next.push(
      "Try AKP with a copy of these documents, and ask it and the folder the same questions before you move.",
    );
  if (forSize && tooMany(facts))
    next.push(
      "If the tasks use only some of those documents, organize only those: a folder is enough, with akp init --method folder.",
    );
  if (facts.versions)
    next.push(
      `Keep one valid version of each thing: ${number(facts.versions)} files or folders look like versions of another. Git keeps the earlier ones, and /reshape, one of the commands akp init adds, puts them in order.`,
    );
  if (
    facts.instructionWords !== null &&
    facts.instructionWords > LONG_INSTRUCTIONS_WORDS
  )
    next.push(
      `Shorten AGENTS.md: it has ${number(facts.instructionWords)} words, and every task pays for them. Leave what is unusual in this project.`,
    );
  if (method !== "PLATFORM" && facts.otherDocuments)
    next.push(
      "Keep a text version beside the PDF, Office or book files that are used often, so that they are converted once.",
    );

  return {
    method,
    why,
    wouldChange: ORDER.filter((question) => answers[question] === undefined)
      .map((question) => ({
        question,
        when: QUESTIONS[question].when,
        method: methodFor(facts, { ...answers, [question]: true }),
      }))
      .filter((change) => change.method !== method),
    next,
    facts,
    answers,
  };
}

const NAMES: Readonly<Record<Method, string>> = {
  DIRECT: "Direct: AGENTS.md and a folder with reference documents",
  FOLDER:
    "Organized folder: sources, short pages that cite them, index and log",
  PLATFORM: "Platform: AKP",
};

/** What a person reads. */
export function recommendationText(result: Recommendation): string {
  const { facts } = result;
  const list = (title: string, lines: readonly string[]) =>
    lines.length ? ["", title, ...lines.map((line) => `  - ${line}`)] : [];
  return [
    NAMES[result.method],
    ...list("Why", result.why),
    ...list("Next", result.next),
    ...list(
      "What the folder does not say, and would change it",
      result.wouldChange.map(
        ({ question, when, method }) =>
          `${when}: ${NAMES[method].split(":")[0]!.toLowerCase()} (--${question})`,
      ),
    ),
    ...list("Seen in the folder", [
      `Text documents: ${number(facts.textDocuments)}, about ${number(facts.tokens)} tokens`,
      `PDF, Office or book files: ${number(facts.otherDocuments)}`,
      `Code: about ${number(facts.codeTokens)} tokens`,
      facts.instructionWords === null
        ? "No AGENTS.md"
        : `AGENTS.md with ${number(facts.instructionWords)} words`,
      facts.people === null
        ? "No Git history, so nothing on who changes them"
        : `Changes to documents in ${DAYS} days: ${number(facts.changes ?? 0)}, by ${number(facts.people)} addresses in Git`,
    ]),
  ].join("\n");
}
