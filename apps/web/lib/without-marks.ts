/** What parts the heading of a table from its rows. */
const RULE_OF_A_TABLE = /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/u;

/**
 * A stretch of Markdown to be read in one line: without the marks of emphasis,
 * headings, code and links, and with the cells of a table one after another.
 */
export function withoutMarks(text: string): string {
  return text
    .split("\n")
    .filter((line) => !RULE_OF_A_TABLE.test(line))
    .map((line) =>
      (/^\s*\|.*\|\s*$/u.test(line)
        ? line
            .trim()
            .slice(1, -1)
            .split("|")
            .map((cell) => cell.trim())
            .filter(Boolean)
            .join(" · ")
        : line
      )
        .replace(/^\s{0,3}#{1,6}\s+/u, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
        .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/gu, "$2")
        .replace(/`([^`]+)`/gu, "$1"),
    )
    .join("\n");
}
