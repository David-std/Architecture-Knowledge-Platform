import { statSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { CliError, EXIT, usage } from "../errors.js";
import {
  QUESTIONS,
  readFacts,
  recommend,
  recommendationText,
  type Answers,
  type Method,
  type Question,
  type Recommendation,
} from "../recommend.js";
import { scaffold, scaffoldText } from "../scaffold.js";
import {
  option,
  type CommandSpec,
  type Context,
  type OptionSpec,
} from "../spec.js";

const NAMES = Object.keys(QUESTIONS) as Question[];

/** Asks only what still can change the answer, and stops when nothing can. */
async function complete(
  given: Answers,
  open: (answers: Answers) => Question | undefined,
): Promise<Answers> {
  const answers = { ...given };
  const lines = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    for (let next = open(answers); next; next = open(answers)) {
      const said = await lines.question(`${QUESTIONS[next].ask} [y/N] `);
      answers[next] = /^\s*(?:y|yes|s|si|sí)\s*$/iu.test(said);
    }
  } finally {
    lines.close();
  }
  return answers;
}

const folderOf = (context: Context) =>
  path.resolve(String(context.args[0] ?? "."));

async function assess(context: Context): Promise<Recommendation> {
  const folder = folderOf(context);
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
    throw new CliError({
      code: "FOLDER_NOT_FOUND",
      message: `There is no folder at ${folder}.`,
      exitCode: EXIT.NOT_FOUND,
    });
  const facts = readFacts(folder);
  const given: Answers = {};
  for (const name of NAMES)
    if (typeof context.options[name] === "boolean")
      given[name] = context.options[name];
  const person =
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    !context.global.format &&
    !context.global.quiet;
  return recommend(
    facts,
    person
      ? await complete(
          given,
          (answers) => recommend(facts, answers).wouldChange[0]?.question,
        )
      : given,
  );
}

async function init(context: Context): Promise<unknown> {
  const folder = folderOf(context);
  const said = option(context, "method");
  let method: Method = said === "folder" ? "FOLDER" : "DIRECT";
  if (!said) {
    const result = await assess(context);
    method = result.method;
    if (method === "PLATFORM")
      throw new CliError({
        code: "PLATFORM_RECOMMENDED",
        message: `Nothing was created: a folder is not enough. ${result.why.join(" ")}`,
        hint: "Bring it to AKP, or choose with --method direct or --method folder.",
        exitCode: EXIT.USAGE,
      });
  }
  if (statSync(folder, { throwIfNoEntry: false })?.isDirectory() === false)
    throw usage(`${folder} is a file.`);
  return {
    ...(context.global.dryRun ? { dryRun: true } : {}),
    ...scaffold({
      folder,
      method: method === "FOLDER" ? "FOLDER" : "DIRECT",
      skillsIn: option(context, "skillsIn"),
      rulesIn: option(context, "rulesIn"),
      dryRun: context.global.dryRun,
    }),
  };
}

const FOLDER = {
  name: "folder",
  description: "The project; this folder by default",
  required: false,
} as const;
const ANSWERS: readonly OptionSpec[] = NAMES.flatMap((name) => [
  { flags: `--${name}`, description: `Yes: ${QUESTIONS[name].when}` },
  { flags: `--no-${name}`, description: "No to that" },
]);

export const RECOMMEND_COMMANDS: readonly CommandSpec[] = [
  {
    path: ["recommend"],
    summary:
      "The simplest method that is enough for a project, which may not be AKP",
    audience: "ANYONE",
    arguments: [FOLDER],
    options: ANSWERS,
    examples: [
      "akp recommend",
      "akp recommend ../shop --repeated --no-shared",
      "akp recommend --format json",
    ],
    output: { text: recommendationText },
    run: assess,
  },
  {
    path: ["init"],
    summary:
      "Prepare a project for its assistants, without a server: rules, state, decisions and commands",
    audience: "ANYONE",
    arguments: [FOLDER],
    options: [
      {
        flags: "--method <method>",
        description:
          "direct, or folder, which adds a wiki; what 'akp recommend' says by default",
        choices: ["direct", "folder"],
      },
      {
        flags: "--skills-in <folder>",
        description:
          "Also put the commands in this hidden folder, for an assistant that does not read .agents",
      },
      {
        flags: "--rules-in <file>",
        description:
          "Also make this file point to AGENTS.md, for an assistant that reads another",
      },
      ...ANSWERS,
    ],
    examples: [
      "akp init --method direct thesis",
      "akp init --method folder --dry-run",
      "akp init --skills-in .name --rules-in NAME.md",
    ],
    output: { text: scaffoldText },
    run: init,
  },
];
