import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { usage } from "./errors.js";
import type { Method } from "./recommend.js";

declare const AKP_PACKAGED: boolean | undefined;

/** Beside the command in the package people install. */
const TEMPLATES = fileURLToPath(
  new URL(
    typeof AKP_PACKAGED === "undefined" ? "../../templates/" : "./templates/",
    import.meta.url,
  ),
);
const SKILLS = ".agents/skills/";

/** The organized folder is the direct one and a wiki: moving up only adds. */
const LAYERS: Readonly<Record<Exclude<Method, "PLATFORM">, string[]>> = {
  DIRECT: ["direct"],
  FOLDER: ["direct", "folder"],
};

function filesUnder(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(root, path.join(entry.parentPath, entry.name))
        .replaceAll("\\", "/"),
    )
    .sort();
}

export interface Scaffold {
  folder: string;
  method: Method;
  created: string[];
  /** They were there already, and are not touched. */
  kept: string[];
  next: string[];
}

export function scaffold(input: {
  folder: string;
  method: Exclude<Method, "PLATFORM">;
  /** Another folder where an assistant looks for its commands: ".name". */
  skillsIn?: string | undefined;
  /** Another file where an assistant looks for its rules: "NAME.md". */
  rulesIn?: string | undefined;
  dryRun?: boolean | undefined;
}): Scaffold {
  const { folder, method, skillsIn, rulesIn } = input;
  if (skillsIn && !/^\.(?!git$)[a-z][a-z0-9-]*$/u.test(skillsIn))
    throw usage(
      "--skills-in takes the name of a hidden folder, such as .name.",
    );
  if (rulesIn && !/^[\w.-]+\.md$/iu.test(rulesIn))
    throw usage("--rules-in takes the name of a Markdown file.");

  const plan = new Map<string, () => void>();
  const place = (file: string, write: (target: string) => void) =>
    plan.set(file, () => {
      const target = path.join(folder, file);
      mkdirSync(path.dirname(target), { recursive: true });
      write(target);
    });
  for (const layer of LAYERS[method])
    for (const file of filesUnder(path.join(TEMPLATES, layer))) {
      const source = path.join(TEMPLATES, layer, file);
      const copy = (target: string) => copyFileSync(source, target);
      place(file, copy);
      if (skillsIn && file.startsWith(SKILLS))
        place(`${skillsIn}/skills/${file.slice(SKILLS.length)}`, copy);
    }
  // Not a template: packages leave out the files with this name.
  place("work/.gitignore", (target) =>
    writeFileSync(target, "*\n!.gitignore\n"),
  );
  if (rulesIn)
    place(rulesIn, (target) =>
      writeFileSync(target, "Read AGENTS.md and follow it.\n\n@AGENTS.md\n"),
    );

  const created: string[] = [];
  const kept: string[] = [];
  for (const file of plan.keys())
    (existsSync(path.join(folder, file)) ? kept : created).push(file);
  if (!input.dryRun) for (const file of created) plan.get(file)!();

  const rules = kept.includes("AGENTS.md")
    ? readFileSync(path.join(folder, "AGENTS.md"), "utf8")
    : null;
  const next: string[] = [];
  if (rules !== null && !rules.includes("knowledge/METHOD.md"))
    next.push(
      'Your AGENTS.md was not changed. Add to it: "Before anything else, read STATE.md and follow knowledge/METHOD.md. Before you finish, update STATE.md and knowledge/log.md."',
    );
  if (rules === null)
    next.push(
      "Say in AGENTS.md what the project is and what is unusual in it.",
    );
  if (!existsSync(path.join(folder, ".git")))
    next.push(
      "Start Git here if nothing keeps the earlier versions: git init.",
    );
  next.push(
    "If there was work here already, ask your assistant for /reshape: it proposes where each thing goes, and moves nothing until you accept.",
    "Start each conversation with /sync and end it with /log. If your assistant does not show them, see --skills-in and --rules-in.",
  );
  return { folder, method, created, kept, next };
}

export function scaffoldText(result: Scaffold & { dryRun?: boolean }): string {
  // Whoever starts wants to see the places, not each file of each command.
  const places = (files: readonly string[]) =>
    [
      ...new Set(
        files.map((file) =>
          file.includes("/skills/")
            ? `${file.split("/skills/")[0]}/skills/`
            : file.replace(/\.git(?:keep|ignore)$/u, ""),
        ),
      ),
    ].map((file) => `  ${file}`);
  return [
    result.created.length
      ? `${result.dryRun ? "It would create" : "Created"} in ${result.folder}`
      : `Nothing to create in ${result.folder}`,
    ...places(result.created),
    ...(result.kept.length
      ? ["", "There already, and not changed", ...places(result.kept)]
      : []),
    "",
    "Next",
    ...result.next.map((line) => `  - ${line}`),
  ].join("\n");
}
