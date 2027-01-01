import { localized, t } from "./i18n";
/**
 * Reads a proposal's Git diff and its Markdown so a reviewer sees text, not
 * markup. Nothing is dropped: a comment that would be invisible once
 * published is returned as its own block, because a reviewer must see it.
 */
export interface DiffLine {
  kind: "added" | "removed" | "same" | "skip";
  text: string;
}

export interface DiffFile {
  path: string;
  previousPath: string | null;
  change: "NEW" | "DELETED" | "EDITED";
  lines: DiffLine[];
}

/** Git writes paths with other alphabets as quoted octal bytes. */
function diffPath(raw: string): string | null {
  let value = raw.replace(/\t.*$/u, "");
  if (value === "/dev/null") return null;
  if (value.startsWith('"') && value.endsWith('"')) {
    const bytes: number[] = [];
    const inner = value.slice(1, -1);
    for (let index = 0; index < inner.length; index += 1) {
      const octal = /^\\([0-7]{3})/u.exec(inner.slice(index));
      if (octal) {
        bytes.push(Number.parseInt(octal[1]!, 8));
        index += 3;
      } else {
        if (inner[index] === "\\") index += 1;
        bytes.push(...new TextEncoder().encode(inner[index] ?? ""));
      }
    }
    value = new TextDecoder().decode(new Uint8Array(bytes));
  }
  return value.replace(/^[ab]\//u, "");
}

export function parseDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let inHunk = false;
  for (const line of diff.split(/\r?\n/u)) {
    if (line.startsWith("diff --git ")) {
      const named = / b\/(.+)$/u.exec(line);
      file = {
        path: named?.[1] ?? "",
        previousPath: null,
        change: "EDITED",
        lines: [],
      };
      files.push(file);
      inHunk = false;
      continue;
    }
    if (!file) continue;
    if (line.startsWith("@@")) {
      if (file.lines.length) file.lines.push({ kind: "skip", text: "" });
      inHunk = true;
      continue;
    }
    if (!inHunk) {
      if (line.startsWith("new file")) file.change = "NEW";
      else if (line.startsWith("deleted file")) file.change = "DELETED";
      else if (line.startsWith("rename from "))
        file.previousPath = line.slice("rename from ".length);
      else if (line.startsWith("--- ")) {
        const previous = diffPath(line.slice(4));
        if (previous && file.change === "DELETED") file.path = previous;
      } else if (line.startsWith("+++ "))
        file.path = diffPath(line.slice(4)) ?? file.path;
      continue;
    }
    if (line.startsWith("+"))
      file.lines.push({ kind: "added", text: line.slice(1) });
    else if (line.startsWith("-"))
      file.lines.push({ kind: "removed", text: line.slice(1) });
    else if (line.startsWith(" "))
      file.lines.push({ kind: "same", text: line.slice(1) });
  }
  return files;
}

export function changeCounts(file: DiffFile): {
  added: number;
  removed: number;
} {
  return {
    added: file.lines.filter((line) => line.kind === "added").length,
    removed: file.lines.filter((line) => line.kind === "removed").length,
  };
}

/** The whole text of a new document. */
export function newDocumentText(file: DiffFile): string {
  return file.lines
    .filter((line) => line.kind === "added")
    .map((line) => line.text)
    .join("\n");
}

export type TextBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph" | "quote" | "code" | "table"; text: string }
  | {
      kind: "list";
      ordered: boolean;
      /** The number an ordered list starts at, when it is not one. */
      start?: number;
      items: Array<{ depth: number; text: string }>;
    }
  | { kind: "page"; text: string }
  | { kind: "hidden"; text: string };

export interface ProposalDocument {
  /** Front matter as written, one entry per line. */
  fields: Array<[name: string, value: string]>;
  blocks: TextBlock[];
}

function unquoted(value: string): string {
  const quoted = /^(['"])(.*)\1$/u.exec(value.trim());
  return quoted ? quoted[2]!.replaceAll("''", "'") : value.trim();
}

const LIST_ITEM = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/u;

export function readDocument(source: string): ProposalDocument {
  const fields: ProposalDocument["fields"] = [];
  let body = source;
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(source);
  if (front) {
    body = source.slice(front[0].length);
    for (const line of front[1]!.split(/\r?\n/u)) {
      const field = /^([\w.-]+):\s*(.*)$/u.exec(line);
      const last = fields.at(-1);
      if (field) fields.push([field[1]!, unquoted(field[2]!)]);
      else if (last && line.trim())
        last[1] = `${last[1]}${last[1] ? "\n" : ""}${line.trim()}`;
      else if (line.trim()) fields.push(["", line.trim()]);
    }
  }

  const blocks: TextBlock[] = [];
  const lines = body.split(/\r?\n/u);
  let paragraph: string[] = [];
  let page: string | null = null;
  const flush = () => {
    if (paragraph.length)
      blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };

  const headings = lines.flatMap((line) => {
    const text = /^#{1,6}\s+(.*?)\s*#*$/u.exec(line.trim())?.[1];
    return text ? [text] : [];
  });
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      continue;
    }

    if (trimmed.startsWith("<!--")) {
      flush();
      let comment = trimmed;
      while (!comment.includes("-->") && index + 1 < lines.length) {
        index += 1;
        comment += `\n${lines[index]!}`;
      }
      const end = comment.indexOf("-->");
      const inner = (end < 0 ? comment.slice(4) : comment.slice(4, end)).trim();
      // A position is the extractor's mark when it says nothing that is not
      // in view: numbers, and headings of this same text. Anything else with
      // words, the name of a sheet included, stays in view.
      const said = POSITION.exec(inner);
      const position =
        said !== null && (said[1] === undefined || isMadeOf(said[1], headings));
      const at = position ? /page=(\d+)/u.exec(inner)?.[1] : undefined;
      if (!position) blocks.push({ kind: "hidden", text: inner });
      else if (at && at !== page) {
        page = at;
        blocks.push({ kind: "page", text: page });
      }
      const rest = end < 0 ? "" : comment.slice(end + 3).trim();
      if (rest) paragraph.push(rest);
      continue;
    }

    const fence = /^(`{3,}|~{3,})/u.exec(trimmed);
    if (fence) {
      flush();
      const code: string[] = [];
      while (
        index + 1 < lines.length &&
        !lines[index + 1]!.trim().startsWith(fence[1]!)
      ) {
        index += 1;
        code.push(lines[index]!);
      }
      index += 1;
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }

    const heading = /^(#{1,6})\s+(.*?)\s*#*$/u.exec(trimmed);
    if (heading) {
      flush();
      blocks.push({
        kind: "heading",
        level: heading[1]!.length,
        text: heading[2]!,
      });
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item) {
      flush();
      const ordered = Boolean(item[2]);
      const entry = {
        depth: Math.floor(item[1]!.replaceAll("\t", "  ").length / 2),
        text: item[3]!,
      };
      const last = blocks.at(-1);
      if (last?.kind === "list" && last.ordered === ordered)
        last.items.push(entry);
      else
        blocks.push({
          kind: "list",
          ordered,
          ...(Number(item[2] ?? 1) > 1 ? { start: Number(item[2]) } : {}),
          items: [entry],
        });
      continue;
    }

    if (trimmed.startsWith("|") || trimmed.startsWith(">")) {
      flush();
      const kind = trimmed.startsWith("|") ? "table" : "quote";
      const text = kind === "quote" ? trimmed.replace(/^>\s?/u, "") : trimmed;
      const last = blocks.at(-1);
      if (last?.kind === kind && lines[index - 1]?.trim())
        last.text += `\n${text}`;
      else blocks.push({ kind, text });
      continue;
    }

    paragraph.push(trimmed);
  }
  flush();
  return { fields, blocks };
}

/**
 * Rejoins a sentence the page's width broke in two: a line that does not end
 * a sentence, followed by one that starts in lower case. For display only.
 */
export function joinBrokenLines(text: string): string {
  return text.replace(/([^\s.:;!?])[ \t]*\n(?=\p{Ll})/gu, "$1 ");
}

export interface ExtractPage {
  /** Page of the original, when the extractor recorded it. */
  page: string | null;
  blocks: TextBlock[];
}

/** The text read from a document, one entry per page of the original. */
export function extractPages(blocks: readonly TextBlock[]): ExtractPage[] {
  const pages: ExtractPage[] = [];
  for (const block of blocks) {
    if (block.kind === "page") pages.push({ page: block.text, blocks: [] });
    else if (pages.length) pages.at(-1)!.blocks.push(block);
    else pages.push({ page: null, blocks: [block] });
  }
  return pages;
}

const POSITION =
  /^akp-locator: (?!$)(?:(?:page|slide|table|row|column|line)=\d+(?:; |$))*(?:heading=(.+))?$/u;

/** Whether a path of headings, "One / Two", has only headings of the text. */
function isMadeOf(path: string, headings: readonly string[]): boolean {
  return headings.some(
    (one) =>
      path === one ||
      (path.startsWith(`${one} / `) &&
        isMadeOf(path.slice(one.length + 3), headings)),
  );
}

const CLOSING_NOTE =
  "This draft preserves extracted material and provenance. It does not promote the text to a verified claim or architectural rule.";

const CLOSING_TEXT = new RegExp(
  `(?:^|\\n)\\s*(?:#+ Uncertainty\\s+)?${CLOSING_NOTE.replace(/[.]/gu, "\\.").replace(/ /gu, "\\s+")}`,
  "u",
);

/** A passage without that note, which AKP adds and the source does not say. */
export const withoutClosing = (passage: string): string =>
  passage.replace(CLOSING_TEXT, "").trimEnd() || passage;

/** The fixed note ingestion ends its drafts with, word for word, or -1. */
export function generatedClosing(blocks: readonly TextBlock[]): number {
  const at = blocks.length - 2;
  const heading = blocks[at];
  const note = blocks[at + 1];
  return heading?.kind === "heading" &&
    heading.text === "Uncertainty" &&
    note?.kind === "paragraph" &&
    note.text.replace(/\s+/gu, " ") === CLOSING_NOTE
    ? at
    : -1;
}

const PROVENANCE_LABELS: ReadonlyArray<readonly [string, string]> = localized(
  () => [
    ["Immutable raw object SHA-256: ", t("Huella del original")],
    ["Stable source reference: ", t("Referencia de la fuente")],
    ["Canonical source artifact ID: ", t("Lectura guardada")],
    ["Extraction status: ", t("Cómo se leyó")],
  ],
);
const READ_BY_MACHINE = "machine-generated; human review required";

/** The provenance block as label and value; other wording stays as written. */
export function provenanceFacts(block: TextBlock | undefined) {
  if (block?.kind !== "list") return [];
  return block.items.map(({ text }): [string, string] => {
    const known = PROVENANCE_LABELS.find(([start]) => text.startsWith(start));
    if (!known) return [t("Otro dato"), text];
    const value = text.slice(known[0].length).replace(/^`([^`]*)`$/u, "$1");
    return [
      known[1],
      value === READ_BY_MACHINE
        ? t("Lo leyó una máquina; tiene que revisarlo una persona")
        : value,
    ];
  });
}

/**
 * Where the provenance block that ingestion writes is, so a reader can start
 * at the document's own words. Only the exact generated block counts: with
 * one line that ingestion does not write, it is read as any other text.
 */
export function generatedProvenance(
  blocks: readonly TextBlock[],
): { from: number; to: number } | null {
  const from = blocks.findIndex(
    (block) => block.kind === "heading" && block.text === "Provenance",
  );
  const list = blocks[from + 1];
  if (from < 0 || list?.kind !== "list") return null;
  const after = blocks[from + 2];
  const generated =
    list.items.every((item) =>
      PROVENANCE_LABELS.some(([start]) => item.text.startsWith(start)),
    ) &&
    (!after || after.kind === "heading");
  return generated ? { from, to: from + 2 } : null;
}

export interface InlinePart {
  kind: "text" | "code" | "strong";
  text: string;
}

/** Bold and code inside a line; a link keeps its address visible. */
export function inlineParts(text: string): InlinePart[] {
  const parts: InlinePart[] = [];
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*/gu;
  const plain = (value: string) => {
    if (value)
      parts.push({
        kind: "text",
        text: value.replace(/\[([^\]]+)\]\(([^)\s]+)\)/gu, "$1 ($2)"),
      });
  };
  let from = 0;
  for (const match of text.matchAll(pattern)) {
    plain(text.slice(from, match.index));
    parts.push(
      match[1] !== undefined
        ? { kind: "code", text: match[1] }
        : { kind: "strong", text: match[2]! },
    );
    from = match.index + match[0].length;
  }
  plain(text.slice(from));
  return parts;
}
