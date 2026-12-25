import type { CodeMapIndex } from "./query.js";
import type { Purpose } from "./text.js";

/** Where the team says what each part of a repository is for. */
export const purposesPath = (project: string): string =>
  `projects/${project}/responsibilities.md`;

/**
 * Reads "## `apps/api`" and the words under it. A heading may name a module,
 * a folder, a file or a symbol; the first paragraph is what it is for.
 */
export function readPurposes(
  body: string,
  approved: boolean,
): Map<string, Purpose> {
  const found = new Map<string, Purpose>();
  const parts = body.split(/^#{2,4}\s+`([^`\n]+)`[^\n]*$/mu);
  for (let position = 1; position < parts.length; position += 2) {
    const text = parts[position + 1]!.split(/^#{1,6}\s/mu)[0]!
      .trim()
      .split(/\n\s*\n/u)[0]!
      .replace(/\s+/gu, " ")
      .trim();
    if (text) found.set(parts[position]!.trim(), { text, approved });
  }
  return found;
}

/**
 * What an assistant needs to write what each part is for: the facts of those
 * still without words, and the document to propose.
 */
export function purposesRequest(
  index: CodeMapIndex,
  project: string,
  known: ReadonlyMap<string, Purpose>,
): string {
  const { map } = index;
  const missing = map.modules.filter(
    ({ id, files }) => id !== "." && files > 0 && !known.has(id),
  );
  if (!missing.length)
    return "Every module already says what it is for. Propose a change to that document only when one is wrong.";
  return [
    `${missing.length} modules of ${map.repository} do not say what they are for yet.`,
    `Read enough of each one to be sure (its README, its entry file), then propose ONE document at ${purposesPath(project)}; a person approves it before anybody relies on it. If it exists already, keep what it says and add to it.`,
    "Under each heading, one or two sentences: what it is responsible for, what it must not do, and where to start reading. Name decisions or rules that limit it. Do not repeat what the map already says, such as sizes or dependencies.",
    "",
    "## `path/of/module`",
    "",
    "What it is responsible for.",
    "",
    "Modules:",
    ...missing.map((module) => {
      const main = index
        .important(module.id, 6)
        .map(
          ({ name, file, doc }) => `${name} (${file}${doc ? `: ${doc}` : ""})`,
        );
      return `- ${module.id}: ${module.files} files, ${module.languages.join(", ")}${
        module.dependsOn.length
          ? `; uses ${module.dependsOn
              .slice(0, 5)
              .map(({ id }) => id)
              .join(", ")}`
          : ""
      }${main.length ? `; main: ${main.join(", ")}` : ""}`;
    }),
  ].join("\n");
}
