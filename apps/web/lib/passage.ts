import { joinBrokenLines, readDocument, type TextBlock } from "./proposal-text";

/** One thing that is read at a glance: a paragraph, an item or a row. */
export type PassagePart =
  | { kind: "heading" | "text" | "quote" | "code"; text: string }
  | { kind: "item"; text: string; depth: number; mark: string }
  | { kind: "row"; cells: string[] };

export interface PassageView {
  /** Where it is inside the document, without the document's own name. */
  section: string[];
  /** Names of the columns of its rows, when the table gives them. */
  columns: string[];
  parts: PassagePart[];
  /** There is more of the passage before or after what is shown. */
  before: boolean;
  after: boolean;
}

/** Headings and lines that ingestion writes around the text it read. */
const FRAME = new Set([
  "machine extract",
  "what the picture shows",
  "provenance",
  "uncertainty",
]);
const PROVENANCE =
  /^(?:immutable raw object|stable source reference|canonical source artifact|extraction status)/iu;
const TABLE = /^Table columns:\s*/u;
const BULLET = /^\s*[•●▪◦‣∙·]\s*/u;
const DASH = /^\s*[–—]\s*(?=\S)/u;
const MOST_PARTS = 7;
const MOST_CHARACTERS = 620;

/** What the engine compares: whole short words, the start of long ones. */
export function searchTerms(query: string): string[] {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [
    ...new Set(
      words
        .filter((word) => word.length > 3 || /\d/u.test(word))
        .map((word) =>
          word.length > 5 && !/\d/u.test(word) ? word.slice(0, 5) : word,
        ),
    ),
  ];
}

const matches = (word: string, terms: readonly string[]) => {
  const lower = word.toLowerCase();
  return terms.some((term) =>
    term.length === 5 ? lower.startsWith(term) : lower === term,
  );
};

/** The text in pieces, those that match what was searched apart. */
export function lit(
  text: string,
  terms: readonly string[],
): Array<{ text: string; lit: boolean }> {
  const pieces: Array<{ text: string; lit: boolean }> = [];
  for (const [piece] of text.matchAll(/[\p{L}\p{N}]+|[^\p{L}\p{N}]+/gu)) {
    const on = matches(piece, terms);
    const last = pieces.at(-1);
    if (last && last.lit === on) last.text += piece;
    else pieces.push({ text: piece, lit: on });
  }
  return pieces;
}

/** Slides write their lists with glyphs, and the page breaks their lines. */
function withLists(text: string): string {
  if (!text.split("\n").some((line) => BULLET.test(line))) return text;
  const lines: string[] = [];
  let inside = false;
  for (const line of text.split("\n")) {
    if (BULLET.test(line)) lines.push(line.replace(BULLET, "- "));
    else if (inside && DASH.test(line)) lines.push(line.replace(DASH, "  - "));
    else if (inside && line.trim() && !/^\s*(?:[-*|#<]|\d+[.)])/u.test(line))
      lines[lines.length - 1] += ` ${line.trim()}`;
    else lines.push(line);
    inside = BULLET.test(line) || (inside && Boolean(line.trim()));
  }
  return lines.join("\n");
}

export const cellsOf = (row: string) =>
  row
    .replace(/^\||\|$/gu, "")
    .split("|")
    .map((cell) => cell.trim());
export const isRule = (cells: readonly string[]) =>
  cells.every((cell) => /^:?-{2,}:?$/u.test(cell));
/** Names the reader of spreadsheets made up say nothing. */
const named = (columns: readonly string[]) =>
  columns.some((column) => column && !/^Column \d+$/u.test(column))
    ? columns.map((column) => (/^Column \d+$/u.test(column) ? "" : column))
    : [];

function partsOf(
  blocks: readonly TextBlock[],
  columns: string[],
): PassagePart[] {
  const parts: PassagePart[] = [];
  for (const block of blocks) {
    if (block.kind === "heading") {
      if (!FRAME.has(block.text.toLowerCase()))
        parts.push({ kind: "heading", text: block.text });
    } else if (block.kind === "list") {
      block.items.forEach((item, index) => {
        if (!PROVENANCE.test(item.text))
          parts.push({
            kind: "item",
            text: item.text,
            depth: item.depth,
            mark: block.ordered ? `${(block.start ?? 1) + index}.` : "",
          });
      });
    } else if (block.kind === "table") {
      const rows = block.text.split("\n").map(cellsOf);
      const rule = rows.findIndex(isRule);
      if (rule === 1 && !columns.length) columns.push(...rows[0]!);
      const head = rule === 1 && named(columns).length ? 2 : 0;
      for (const cells of rows.slice(head))
        if (!isRule(cells) && cells.some(Boolean))
          parts.push({ kind: "row", cells });
    } else if (block.kind === "code" || block.kind === "quote")
      parts.push({ kind: block.kind, text: block.text });
    else if (block.kind === "paragraph") {
      const text = joinBrokenLines(block.text);
      const last = parts.at(-1);
      // A scan gives each printed line apart: a sentence goes on until it ends.
      if (last?.kind === "text" && !/[.:;!?…»”)]\s*$/u.test(last.text))
        last.text += ` ${text}`;
      else parts.push({ kind: "text", text });
    }
  }
  return parts;
}

const wordsOf = (part: PassagePart) =>
  part.kind === "row" ? part.cells.join(" ") : part.text;

/** A passage found, as it reads: around what matched, with its structure. */
export function readPassage(
  excerpt: string,
  {
    title,
    headingPath = [],
    query,
  }: { title: string; headingPath?: readonly string[]; query: string },
): PassageView {
  const terms = searchTerms(query);
  const cutBefore = /^\s*…/u.test(excerpt);
  const cutAfter = /…\s*$/u.test(excerpt);
  const text = withLists(excerpt.replace(/^\s*…|…\s*$/gu, ""));
  const table = headingPath.find((heading) => TABLE.test(heading));
  const columns = table ? cellsOf(table.replace(TABLE, "")) : [];
  const all = partsOf(readDocument(text).blocks, columns).filter(
    (part) => !(part.kind === "heading" && part.text === title),
  );
  const score = (part: PassagePart) =>
    new Set(
      (wordsOf(part).match(/[\p{L}\p{N}]+/gu) ?? [])
        .filter((word) => matches(word, terms))
        .map((word) => word.toLowerCase().slice(0, 5)),
    ).size;
  let best = 0;
  let bestScore = 0;
  all.forEach((part, index) => {
    if (score(part) > bestScore) {
      best = index;
      bestScore = score(part);
    }
  });
  let [from, to] = [best, best];
  let length = all[best] ? wordsOf(all[best]!).length : 0;
  while (to - from + 1 < MOST_PARTS) {
    // What follows explains more than what comes before.
    const next = to + 1 < all.length ? to + 1 : from - 1;
    if (next < 0) break;
    length += wordsOf(all[next]!).length;
    if (length > MOST_CHARACTERS) break;
    if (next > to) to = next;
    else from = next;
  }
  return {
    section: headingPath
      .filter(
        (heading) =>
          heading !== title &&
          !FRAME.has(heading.toLowerCase()) &&
          !TABLE.test(heading) &&
          !/^Column: /u.test(heading),
      )
      .slice(-2),
    columns: named(columns),
    parts: all.slice(from, to + 1),
    before: from > 0 || cutBefore,
    after: to + 1 < all.length || cutAfter,
  };
}
