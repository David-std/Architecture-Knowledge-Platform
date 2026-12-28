import { createHash } from "node:crypto";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import { markdownTableEvidence } from "./markdown-table-evidence.js";
import { markdownVisibleSource } from "./markdown-visible-source.js";
import {
  parseAkpLocatorComment,
  type SourceCoordinates,
} from "./source-location.js";

export const MAX_EMBEDDING_UNIT_CHARACTERS = 1_024;

const MARKDOWN_SOURCE_FRAME = "markdown-body-cache-raw-v1" as const;
const MARKDOWN_SOURCE_ENCODING = "utf-16-code-units" as const;
const MARKDOWN_SOURCE_PROJECTION = "visible-markdown-lf-trim-v1" as const;
const MARKDOWN_LINE_FRAME = "normalized-lf-trim-v1" as const;

export type KnowledgeUnitType =
  | "DOCUMENT"
  | "SECTION"
  | "PARAGRAPH"
  | "LIST"
  | "TABLE"
  | "TABLE_ROW"
  | "TABLE_CELL"
  | "FIGURE"
  | "EQUATION"
  | "PRECONDITION"
  | "RULE"
  | "WORKFLOW_STEP"
  | "EXAMPLE"
  | "COUNTEREXAMPLE"
  | "EVIDENCE"
  | "SOURCE_EXCERPT"
  | "CODE_EVIDENCE";

export interface ParsedKnowledgeUnit {
  unitKey: string;
  parentUnitKey: string | null;
  unitType: KnowledgeUnitType;
  headingPath: string[];
  body: string;
  contentHash: string;
  tokenEstimate: number;
  structuralOrder: number;
  locator: {
    kind: "markdown";
    startLine: number;
    endLine: number;
    /** Legacy line coordinates remain in the normalized, trimmed frame. */
    lineFrame: typeof MARKDOWN_LINE_FRAME;
    /** UTF-16 offsets into the original Markdown body_cache string. */
    startChar: number;
    endChar: number;
    contentHash: string;
    /** Frame and projection metadata keep source quotes distinct from unit text. */
    sourceFrame: typeof MARKDOWN_SOURCE_FRAME;
    sourceEncoding: typeof MARKDOWN_SOURCE_ENCODING;
    sourceBodyHash: string;
    sourceTextProjection: typeof MARKDOWN_SOURCE_PROJECTION;
    sourceTextMasked: boolean;
    /** Raw body_cache line coordinates for the same character span. */
    sourceStartLine: number;
    sourceEndLine: number;
    /** Source comment positions are provenance hints, never assertions. */
    sourceCommentSpans?: ReadonlyArray<{ startLine: number; endLine: number }>;
    /** Portable source coordinates inherited from an akp-locator provenance hint. */
    page?: number;
    slide?: number;
    sheet?: string;
    /** One-based structural table coordinates when this unit comes from a table. */
    table?: number;
    row?: number;
    column?: number;
    fragment?: number;
  };
  containerOnly: boolean;
  embeddingEligible: boolean;
}

interface Block {
  startLine: number;
  endLine: number;
  /** UTF-16 offsets into the normalized, visible Markdown source before mapping. */
  startOffset: number;
  endOffset: number;
  body: string;
  structuralType:
    "PARAGRAPH" | "LIST" | "TABLE" | "FIGURE" | "EQUATION" | "CODE";
}

interface MarkdownPosition {
  start: { line: number; offset?: number | undefined };
  end: { line: number; offset?: number | undefined };
}

interface MarkdownNode {
  type: string;
  depth?: number | undefined;
  value?: string | undefined;
  alt?: string | null | undefined;
  children?: readonly MarkdownNode[] | undefined;
  position?: MarkdownPosition | undefined;
}

interface MarkdownRoot {
  children: readonly MarkdownNode[];
}

interface HeadingEntry {
  depth: number;
  label: string;
}

function markdownTree(source: string): MarkdownRoot {
  return fromMarkdown(source, {
    extensions: [gfmTable()],
    mdastExtensions: [gfmTableFromMarkdown()],
  }) as unknown as MarkdownRoot;
}

function hash(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

interface MarkdownSourceFrame {
  rawBody: string;
  normalizedBody: string;
  /** Each entry maps a normalized UTF-16 boundary to a raw UTF-16 boundary. */
  normalizedBoundaryToRaw: readonly number[];
  rawLineStarts: readonly number[];
  sourceBodyHash: string;
}

/**
 * Preserve the existing LF-normalized and trimmed unit bodies while retaining
 * a boundary map into the exact body string supplied by the caller. A CRLF is
 * one normalized UTF-16 code unit backed by two raw UTF-16 code units.
 */
function markdownSourceFrame(rawBody: string): MarkdownSourceFrame {
  const normalizedParts: string[] = [];
  const boundaryToRaw = [0];
  const rawLineStarts = [0];
  for (const ending of rawBody.matchAll(/\r\n|\r|\n/gu))
    rawLineStarts.push(ending.index + ending[0].length);
  let rawOffset = 0;
  while (rawOffset < rawBody.length) {
    const current = rawBody[rawOffset];
    if (current === "\r") {
      const isCrLf = rawBody[rawOffset + 1] === "\n";
      normalizedParts.push("\n");
      rawOffset += isCrLf ? 2 : 1;
      boundaryToRaw.push(rawOffset);
      continue;
    }
    normalizedParts.push(current ?? "");
    rawOffset += 1;
    boundaryToRaw.push(rawOffset);
  }
  const beforeTrim = normalizedParts.join("");
  const leading = beforeTrim.length - beforeTrim.trimStart().length;
  const trailing = beforeTrim.length - beforeTrim.trimEnd().length;
  const end = beforeTrim.length - trailing;
  return {
    rawBody,
    normalizedBody: beforeTrim.slice(leading, end),
    normalizedBoundaryToRaw: boundaryToRaw.slice(leading, end + 1),
    rawLineStarts,
    sourceBodyHash: hash(rawBody),
  };
}

function rawSourceOffset(
  frame: MarkdownSourceFrame,
  normalizedOffset: number,
): number {
  const bounded = Math.max(
    0,
    Math.min(normalizedOffset, frame.normalizedBody.length),
  );
  return frame.normalizedBoundaryToRaw[bounded] ?? frame.rawBody.length;
}

function rawLineAt(frame: MarkdownSourceFrame, offset: number): number {
  const bounded = Math.max(0, Math.min(offset, frame.rawBody.length));
  let low = 0;
  let high = frame.rawLineStarts.length;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (frame.rawLineStarts[middle]! <= bounded) low = middle;
    else high = middle;
  }
  return low + 1;
}

function sourceLocatorFields(
  frame: MarkdownSourceFrame,
  comments: readonly { startOffset: number; endOffset: number }[],
  startOffset: number,
  endOffset: number,
): {
  lineFrame: typeof MARKDOWN_LINE_FRAME;
  startChar: number;
  endChar: number;
  sourceFrame: typeof MARKDOWN_SOURCE_FRAME;
  sourceEncoding: typeof MARKDOWN_SOURCE_ENCODING;
  sourceBodyHash: string;
  sourceTextProjection: typeof MARKDOWN_SOURCE_PROJECTION;
  sourceTextMasked: boolean;
  sourceStartLine: number;
  sourceEndLine: number;
} {
  const rawStart = rawSourceOffset(frame, startOffset);
  const rawEnd = rawSourceOffset(frame, endOffset);
  return {
    lineFrame: MARKDOWN_LINE_FRAME,
    startChar: rawStart,
    endChar: rawEnd,
    sourceFrame: MARKDOWN_SOURCE_FRAME,
    sourceEncoding: MARKDOWN_SOURCE_ENCODING,
    sourceBodyHash: frame.sourceBodyHash,
    sourceTextProjection: MARKDOWN_SOURCE_PROJECTION,
    sourceTextMasked: comments.some(
      (comment) =>
        comment.startOffset < endOffset && comment.endOffset > startOffset,
    ),
    sourceStartLine: rawLineAt(frame, rawStart),
    sourceEndLine: rawLineAt(frame, Math.max(rawStart, rawEnd - 1)),
  };
}

function semanticType(
  headingPath: readonly string[],
  body: string,
  fallback: KnowledgeUnitType,
): KnowledgeUnitType {
  const value = `${headingPath.join(" ")} ${body.slice(0, 240)}`.toLowerCase();
  if (
    /\b(?:counterexample|contraejemplo|anti-pattern|antipatr[oó]n)\b/.test(
      value,
    )
  )
    return "COUNTEREXAMPLE";
  if (/\b(?:precondition|precondici[oó]n|given|dado que)\b/.test(value))
    return "PRECONDITION";
  if (/\b(?:example|ejemplo)\b/.test(value)) return "EXAMPLE";
  if (
    /\b(?:evidence|evidencia|locator|localizador|citation|cita)\b/.test(value)
  )
    return "EVIDENCE";
  if (/\b(?:source excerpt|extracto de fuente|verbatim)\b/.test(value))
    return "SOURCE_EXCERPT";
  if (/\b(?:rule|regla|must|must not|debe|no debe)\b/.test(value))
    return "RULE";
  if (/\b(?:step|paso|workflow|flujo|then|cuando)\b/.test(value))
    return "WORKFLOW_STEP";
  return fallback;
}

function markdownBlocks(
  lines: readonly string[],
  offset: number,
  sourceOffset: number,
): Block[] {
  const blocks: Block[] = [];

  const source = lines.join("\n");
  const lineOffsets = [0];
  for (const ending of source.matchAll(/\n/gu)) {
    lineOffsets.push(ending.index + ending[0].length);
  }
  const tree = markdownTree(source);
  const tableBounds = new Map(
    markdownTableEvidence(source).map((table) => [
      table.startLine - 1,
      table.endLine - 1,
    ]),
  );
  const codeBounds = new Map<number, number>();
  for (const node of tree.children) {
    const position = node.position;
    if (node.type !== "code" || !position) continue;
    codeBounds.set(position.start.line - 1, position.end.line - 1);
  }
  let index = 0;
  const push = (
    start: number,
    end: number,
    structuralType: Block["structuralType"],
  ): void => {
    const rawBody = lines.slice(start, end + 1).join("\n");
    const body = rawBody.trim();
    if (!body) return;
    const leadingWhitespace = rawBody.length - rawBody.trimStart().length;
    const trailingWhitespace = rawBody.length - rawBody.trimEnd().length;
    const startOffset =
      sourceOffset + (lineOffsets[start] ?? source.length) + leadingWhitespace;
    const endOffset =
      sourceOffset +
      (lineOffsets[start] ?? source.length) +
      rawBody.length -
      trailingWhitespace;
    blocks.push({
      startLine: offset + start,
      endLine: offset + end,
      startOffset,
      endOffset,
      body,
      structuralType,
    });
  };

  while (index < lines.length) {
    if (!lines[index]?.trim()) {
      index += 1;
      continue;
    }
    const start = index;
    const codeEnd = codeBounds.get(index);
    if (codeEnd !== undefined) {
      push(start, codeEnd, "CODE");
      index = codeEnd + 1;
      continue;
    }
    const line = lines[index] ?? "";
    // An equation that closes on its own line ends there.
    if (/^\s*\$\$.*\S.*\$\$\s*$/.test(line)) {
      push(start, start, "EQUATION");
      index += 1;
      continue;
    }
    if (/^\s*\$\$/.test(line)) {
      index += 1;
      while (index < lines.length && !/^\s*\$\$\s*$/.test(lines[index] ?? ""))
        index += 1;
      if (index < lines.length) index += 1;
      push(start, index - 1, "EQUATION");
      continue;
    }
    if (/^\s*!\[[^\]]*\]\([^)]*\)/.test(line)) {
      push(start, start, "FIGURE");
      index += 1;
      continue;
    }
    const tableEnd = tableBounds.get(index);
    if (tableEnd !== undefined) {
      index = tableEnd + 1;
      push(start, tableEnd, "TABLE");
      continue;
    }
    if (/^\s*(?:[-*+] |\d+[.)] )/.test(line)) {
      index += 1;
      while (
        index < lines.length &&
        (/^\s*(?:[-*+] |\d+[.)] )/.test(lines[index] ?? "") ||
          /^\s{2,}\S/.test(lines[index] ?? ""))
      )
        index += 1;
      push(start, index - 1, "LIST");
      continue;
    }
    index += 1;
    while (
      index < lines.length &&
      Boolean(lines[index]?.trim()) &&
      !codeBounds.has(index) &&
      !tableBounds.has(index) &&
      !/^\s*\$\$|^\s*!\[|^\s*(?:[-*+] |\d+[.)] )/.test(lines[index] ?? "")
    )
      index += 1;
    push(start, index - 1, "PARAGRAPH");
  }
  return blocks;
}

/** Text shorter than this rarely says on its own what it is about. */
const SHORT_TEXT_CHARACTERS = 200;

/**
 * A reader of scans and slides gives one block per printed line, each with its
 * locator, so a sentence ends up in several. Consecutive ones of the same page
 * are one passage again while either is short and both fit the budget. Text
 * without locators was written as it is and keeps its paragraphs. The body is
 * still the exact visible source between its first and last character.
 */
function joinReadLines(
  blocks: readonly Block[],
  visible: string,
  placeOf: (block: Block) => string | undefined,
  maxCharacters: number,
): Block[] {
  const lengthOf = (body: string) => body.replace(/\s+/gu, " ").length;
  const joined: Block[] = [];
  let place: string | undefined;
  for (const block of blocks) {
    const here = ["PARAGRAPH", "LIST"].includes(block.structuralType)
      ? placeOf(block)
      : undefined;
    const last = joined.at(-1);
    if (
      last &&
      here !== undefined &&
      here === place &&
      block.endOffset - last.startOffset <= maxCharacters &&
      (lengthOf(last.body) < SHORT_TEXT_CHARACTERS ||
        lengthOf(block.body) < SHORT_TEXT_CHARACTERS)
    )
      joined[joined.length - 1] = {
        ...last,
        endLine: block.endLine,
        endOffset: block.endOffset,
        body: visible.slice(last.startOffset, block.endOffset),
        structuralType:
          last.structuralType === block.structuralType
            ? last.structuralType
            : "PARAGRAPH",
      };
    else joined.push(block);
    place = here;
  }
  return joined;
}

function headingLabel(node: MarkdownNode): string {
  const text = (child: MarkdownNode): string => {
    if (child.type === "text" || child.type === "inlineCode")
      return child.value ?? "";
    if (child.type === "break") return "\n";
    if (child.type === "html") return "";
    if (child.type === "image") return child.alt ?? "";
    return child.children?.map(text).join("") ?? "";
  };
  return node.children?.map(text).join("").trim() ?? "";
}

/** Return the first visible Markdown heading without depending on unitization. */
export function firstMarkdownHeadingLabel(body: string): string | null {
  const normalized = body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return null;
  const tree = markdownTree(markdownVisibleSource(normalized).text);
  const heading = tree.children.find((node) => node.type === "heading");
  if (!heading) return null;
  const label = headingLabel(heading);
  return label || null;
}

/** A readable title from a file name: `retry-budget.md` -> `Retry Budget`. */
export function fileNameTitle(relativePath: string): string {
  const name = relativePath.replace(/\\/g, "/").split("/").pop() ?? "";
  return name
    .replace(/\.[^.]+$/u, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

/**
 * The title of a Markdown document: its frontmatter `title`, else its first
 * heading, else its file name. Imported vaults and managed publications use
 * this one rule.
 */
export function markdownDocumentTitle(
  declaredTitle: unknown,
  body: string,
  relativePath: string,
): string {
  const declared =
    typeof declaredTitle === "string" ? declaredTitle.trim() : "";
  return (
    declared || firstMarkdownHeadingLabel(body) || fileNameTitle(relativePath)
  );
}

function atomicType(
  block: Block,
  headingPath: readonly string[],
): KnowledgeUnitType {
  const structural: KnowledgeUnitType =
    block.structuralType === "CODE" ? "CODE_EVIDENCE" : block.structuralType;
  return ["PARAGRAPH", "LIST"].includes(structural)
    ? semanticType(headingPath, block.body, structural)
    : structural;
}

type StructuredLocatorHint = SourceCoordinates;

/** How many lines come before an offset; the lines are looked for only once. */
function lineOffsets(value: string): (offset: number) => number {
  const starts: number[] = [];
  for (const ending of value.matchAll(/\n/gu)) starts.push(ending.index + 1);
  return (offset) => {
    let low = 0;
    let high = starts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (starts[middle]! <= offset) low = middle + 1;
      else high = middle;
    }
    return low;
  };
}

function trimmedSourceSpan(
  source: string,
  startOffset: number,
  endOffset: number,
): { startOffset: number; endOffset: number } {
  const raw = source.slice(startOffset, endOffset);
  const leadingWhitespace = raw.length - raw.trimStart().length;
  const trailingWhitespace = raw.length - raw.trimEnd().length;
  return {
    startOffset: startOffset + leadingWhitespace,
    endOffset: endOffset - trailingWhitespace,
  };
}

function inheritedLocatorCoordinates(
  hint: StructuredLocatorHint | undefined,
): StructuredLocatorHint {
  if (!hint) return {};
  return {
    ...(hint.page === undefined ? {} : { page: hint.page }),
    ...(hint.slide === undefined ? {} : { slide: hint.slide }),
    ...(hint.sheet === undefined ? {} : { sheet: hint.sheet }),
    ...(hint.table === undefined ? {} : { table: hint.table }),
  };
}

interface EmbeddingFragment {
  body: string;
  startOffset: number;
  endOffset: number;
}

function safeSplitBoundary(text: string, index: number): number {
  if (index <= 0 || index >= text.length) return index;
  const previous = text.charCodeAt(index - 1);
  const current = text.charCodeAt(index);
  return previous >= 0xd800 &&
    previous <= 0xdbff &&
    current >= 0xdc00 &&
    current <= 0xdfff
    ? index - 1
    : index;
}

function splitEmbeddingBody(
  body: string,
  maxCharacters = MAX_EMBEDDING_UNIT_CHARACTERS,
): EmbeddingFragment[] {
  if (!Number.isSafeInteger(maxCharacters) || maxCharacters < 128) {
    throw new Error("EMBEDDING_UNIT_CHARACTER_BUDGET_INVALID");
  }
  if (body.length <= maxCharacters) {
    return [{ body, startOffset: 0, endOffset: body.length }];
  }

  const fragments: EmbeddingFragment[] = [];
  let start = 0;
  while (start < body.length) {
    while (start < body.length && /\s/u.test(body[start]!)) start += 1;
    if (start >= body.length) break;

    let hardEnd = safeSplitBoundary(
      body,
      Math.min(body.length, start + maxCharacters),
    );
    let end = hardEnd;
    if (hardEnd < body.length) {
      const minimumBoundary = Math.min(
        hardEnd,
        start + Math.floor(maxCharacters * 0.6),
      );
      const window = body.slice(minimumBoundary, hardEnd);
      let preferred = -1;
      for (const match of window.matchAll(/(?:\n|[.!?;:]\s)/gu)) {
        preferred = match.index + match[0].length;
      }
      if (preferred > 0) {
        end = safeSplitBoundary(body, minimumBoundary + preferred);
      }
    }

    let trimmedEnd = end;
    while (trimmedEnd > start && /\s/u.test(body[trimmedEnd - 1]!)) {
      trimmedEnd -= 1;
    }
    if (trimmedEnd <= start) {
      trimmedEnd = hardEnd;
    }
    fragments.push({
      body: body.slice(start, trimmedEnd),
      startOffset: start,
      endOffset: trimmedEnd,
    });
    start = Math.max(end, trimmedEnd);
  }
  return fragments;
}

function hasIndependentText(body: string): boolean {
  const text = body.replace(/\[\[[^\]]*\]\]/gu, "");
  const tree = fromMarkdown(text);
  type Node = {
    type: string;
    value?: string | undefined;
    children?: readonly Node[];
  };
  const collect = (node: Node): string => {
    if (["link", "image", "html"].includes(node.type)) return "";
    return (
      (node.type === "text" || node.type === "inlineCode"
        ? (node.value ?? "")
        : "") + (node.children?.map(collect).join(" ") ?? "")
    );
  };
  return /[\p{L}\p{N}]/u.test(collect(tree));
}

/**
 * Parses Markdown into a document container, section containers and atomic
 * structural children. Containers are retained for parent rehydration but are
 * deliberately ineligible for vector embedding.
 */
export interface ParseKnowledgeUnitsOptions {
  /**
   * Evaluation seam for reproducing historical chunk budgets with the same
   * parser. Product callers should normally use the default exported budget.
   */
  maxEmbeddingUnitCharacters?: number;
  /**
   * Second-level sections a template added around the content (for example a
   * document artifact's provenance), in template order. Each leading name is
   * left out, with every unit under it, only as the next section from the
   * start, and each trailing name only as the next from the end, so content
   * headings with the same text stay.
   */
  generatedSections?: GeneratedSections | undefined;
}

export function parseKnowledgeUnits(
  title: string,
  body: string,
  options: ParseKnowledgeUnitsOptions = {},
): ParsedKnowledgeUnit[] {
  const sourceFrame = markdownSourceFrame(body);
  const normalized = sourceFrame.normalizedBody;
  const clean = markdownVisibleSource(normalized);
  const sourceSpan = (startOffset: number, endOffset: number) =>
    sourceLocatorFields(sourceFrame, clean.comments, startOffset, endOffset);
  const documentHash = hash(normalized);
  const units: ParsedKnowledgeUnit[] = [
    {
      unitKey: "document",
      parentUnitKey: null,
      unitType: "DOCUMENT",
      headingPath: [title],
      body: normalized,
      contentHash: documentHash,
      tokenEstimate: Math.ceil(normalized.length / 4),
      structuralOrder: 0,
      locator: {
        kind: "markdown",
        startLine: 1,
        endLine: Math.max(normalized.split("\n").length, 1),
        ...sourceSpan(0, normalized.length),
        contentHash: documentHash,
      },
      containerOnly: true,
      embeddingEligible: false,
    },
  ];
  const lines = normalized ? clean.text.split("\n") : [];
  const lineStartOffsets = [0];
  for (const ending of clean.text.matchAll(/\n/gu)) {
    lineStartOffsets.push(ending.index + ending[0].length);
  }
  const nextContentLine = new Array<number>(lines.length + 1).fill(
    lines.length + 1,
  );
  for (let index = lines.length - 1; index >= 0; index--) {
    nextContentLine[index] = lines[index]!.trim()
      ? index + 1
      : nextContentLine[index + 1]!;
  }
  const commentsByContentLine = new Map<
    number,
    Array<{ startLine: number; endLine: number }>
  >();
  const locatorHintsByContentLine = new Map<number, StructuredLocatorHint>();
  for (const comment of clean.comments) {
    const { startLine, endLine } = comment;
    const target = nextContentLine[endLine] ?? lines.length + 1;
    const existing = commentsByContentLine.get(target) ?? [];
    existing.push({ startLine, endLine });
    commentsByContentLine.set(target, existing);
    const hint = parseAkpLocatorComment(
      normalized.slice(comment.startOffset, comment.endOffset),
    );
    if (hint) locatorHintsByContentLine.set(target, hint);
  }
  const tree = markdownTree(clean.text);
  const headingNodes = tree.children.filter(
    (node) => node.type === "heading" && node.position,
  );
  const headings: HeadingEntry[] = [];
  // Every second-level heading, empty sections included, in order.
  const secondLevelSections: SecondLevelSection[] = [];
  let sectionStart = 0;
  let sectionIndex = 0;
  let tableIndex = 0;
  let order = 1;

  const flushSection = (endExclusive: number): void => {
    const sectionLines = lines.slice(sectionStart, endExclusive);
    const firstContent = sectionLines.findIndex(
      (line) => line.trim().length > 0,
    );
    if (firstContent < 0) return;
    const sectionBody = sectionLines.join("\n").trim();
    const hasHeading = headings.length > 0;
    const path = hasHeading ? headings.map(({ label }) => label) : [title];
    const sectionRawStart = lineStartOffsets[sectionStart] ?? clean.text.length;
    const sectionRawEnd =
      endExclusive < lines.length
        ? (lineStartOffsets[endExclusive] ?? clean.text.length)
        : clean.text.length;
    const sectionSpan = trimmedSourceSpan(
      clean.text,
      sectionRawStart,
      sectionRawEnd,
    );
    const blocks = joinReadLines(
      markdownBlocks(sectionLines, sectionStart + 1, sectionRawStart),
      clean.text,
      (block) => {
        const hint = locatorHintsByContentLine.get(block.startLine);
        return (
          hint &&
          JSON.stringify([hint.page, hint.slide, hint.sheet, hint.table])
        );
      },
      options.maxEmbeddingUnitCharacters ?? MAX_EMBEDDING_UNIT_CHARACTERS,
    );
    const keepSectionContainer = hasHeading && blocks.length > 1;
    const sectionKey = keepSectionContainer
      ? `section-${++sectionIndex}`
      : "document";
    if (keepSectionContainer) {
      const sectionHash = hash(sectionBody);
      units.push({
        unitKey: sectionKey,
        parentUnitKey: "document",
        unitType: "SECTION",
        headingPath: [...path],
        body: sectionBody,
        contentHash: sectionHash,
        tokenEstimate: Math.ceil(sectionBody.length / 4),
        structuralOrder: order++,
        locator: {
          kind: "markdown",
          startLine: sectionStart + firstContent + 1,
          endLine: Math.max(endExclusive, sectionStart + firstContent + 1),
          ...sourceSpan(sectionSpan.startOffset, sectionSpan.endOffset),
          contentHash: sectionHash,
        },
        containerOnly: true,
        embeddingEligible: false,
      });
    }
    for (const block of blocks) {
      const lineAt = lineOffsets(block.body);
      const contentHash = hash(block.body);
      const unitType = atomicType(block, path);
      const table =
        block.structuralType === "TABLE"
          ? markdownTableEvidence(block.body)[0]
          : undefined;
      const structuredTable =
        table && table.rows.length > 0 ? table : undefined;
      const locatorHint = locatorHintsByContentLine.get(block.startLine);
      const localTableOrdinal = structuredTable ? ++tableIndex : undefined;
      const tableOrdinal =
        structuredTable === undefined
          ? undefined
          : (locatorHint?.table ?? localTableOrdinal);
      const inheritedCoordinates = inheritedLocatorCoordinates(locatorHint);
      const baseEmbeddingEligible =
        structuredTable === undefined &&
        (!["PARAGRAPH", "LIST"].includes(block.structuralType) ||
          hasIndependentText(block.body));
      const embeddingFragments =
        baseEmbeddingEligible &&
        ["PARAGRAPH", "LIST", "CODE"].includes(block.structuralType)
          ? splitEmbeddingBody(
              block.body,
              options.maxEmbeddingUnitCharacters ??
                MAX_EMBEDDING_UNIT_CHARACTERS,
            )
          : [];
      const splitForEmbedding = embeddingFragments.length > 1;
      const unitKey = `${sectionKey}-${unitType.toLowerCase()}-${String(block.startLine).padStart(6, "0")}-${contentHash.slice(0, 10)}`;
      units.push({
        unitKey,
        parentUnitKey: sectionKey,
        unitType,
        headingPath: [...path],
        body: block.body,
        contentHash,
        tokenEstimate: Math.ceil(block.body.length / 4),
        structuralOrder: order++,
        locator: {
          kind: "markdown",
          startLine: block.startLine,
          endLine: block.endLine,
          ...sourceSpan(block.startOffset, block.endOffset),
          contentHash,
          ...inheritedCoordinates,
          ...(tableOrdinal !== undefined ? { table: tableOrdinal } : {}),
          ...(locatorHint?.row === undefined ? {} : { row: locatorHint.row }),
          ...(locatorHint?.column === undefined
            ? {}
            : { column: locatorHint.column }),
          ...(commentsByContentLine.has(block.startLine)
            ? {
                sourceCommentSpans: commentsByContentLine.get(block.startLine)!,
              }
            : {}),
        },
        containerOnly: structuredTable !== undefined || splitForEmbedding,
        embeddingEligible: baseEmbeddingEligible && !splitForEmbedding,
      });

      if (splitForEmbedding) {
        for (const [fragmentIndex, fragment] of embeddingFragments.entries()) {
          const fragmentHash = hash(fragment.body);
          const fragmentStartLine =
            block.startLine + lineAt(fragment.startOffset);
          const fragmentEndLine =
            block.startLine +
            lineAt(Math.max(fragment.startOffset, fragment.endOffset - 1));
          units.push({
            unitKey: `${unitKey}-fragment-${String(fragmentIndex + 1).padStart(4, "0")}-${fragmentHash.slice(0, 10)}`,
            parentUnitKey: unitKey,
            unitType,
            headingPath: [...path],
            body: fragment.body,
            contentHash: fragmentHash,
            tokenEstimate: Math.ceil(fragment.body.length / 4),
            structuralOrder: order++,
            locator: {
              kind: "markdown",
              startLine: fragmentStartLine,
              endLine: fragmentEndLine,
              ...sourceSpan(
                block.startOffset + fragment.startOffset,
                block.startOffset + fragment.endOffset,
              ),
              contentHash: fragmentHash,
              ...inheritedCoordinates,
              fragment: fragmentIndex + 1,
              ...(commentsByContentLine.has(block.startLine)
                ? {
                    sourceCommentSpans: commentsByContentLine.get(
                      block.startLine,
                    )!,
                  }
                : {}),
            },
            containerOnly: false,
            embeddingEligible: true,
          });
        }
      }

      if (!structuredTable || tableOrdinal === undefined) continue;
      const tableHeader = structuredTable.header.cells
        .map((cell) => cell.source.trim())
        .filter(Boolean)
        .join(" | ");
      const rowHeadingPath = tableHeader
        ? [...path, `Table columns: ${tableHeader}`]
        : [...path];

      for (const [rowIndex, row] of structuredTable.rows.entries()) {
        const rowNumber = rowIndex + 1;
        const rowHash = hash(row.source);
        const rowKey = `${unitKey}-row-${String(rowNumber).padStart(4, "0")}-${rowHash.slice(0, 10)}`;
        const rowStartLine = block.startLine + lineAt(row.span.startOffset);
        const rowEndLine =
          block.startLine +
          lineAt(Math.max(row.span.startOffset, row.span.endOffset - 1));
        const rowHasContent = row.cells.some((cell) => cell.source.trim());
        units.push({
          unitKey: rowKey,
          parentUnitKey: unitKey,
          unitType: "TABLE_ROW",
          headingPath: rowHeadingPath,
          body: row.source,
          contentHash: rowHash,
          tokenEstimate: Math.ceil(row.source.length / 4),
          structuralOrder: order++,
          locator: {
            kind: "markdown",
            startLine: rowStartLine,
            endLine: rowEndLine,
            ...sourceSpan(
              block.startOffset + row.span.startOffset,
              block.startOffset + row.span.endOffset,
            ),
            contentHash: rowHash,
            ...inheritedCoordinates,
            table: tableOrdinal,
            row: rowNumber,
          },
          containerOnly: !rowHasContent,
          embeddingEligible: rowHasContent,
        });

        for (const cell of row.cells) {
          if (!cell.source.trim()) continue;
          const cellHash = hash(cell.source);
          const columnNumber = cell.columnIndex + 1;
          const header =
            structuredTable.header.cells[cell.columnIndex]?.source.trim();
          const cellStartLine = block.startLine + lineAt(cell.span.startOffset);
          const cellEndLine =
            block.startLine +
            lineAt(Math.max(cell.span.startOffset, cell.span.endOffset - 1));
          units.push({
            unitKey: `${rowKey}-cell-${String(columnNumber).padStart(3, "0")}-${cellHash.slice(0, 10)}`,
            parentUnitKey: rowKey,
            unitType: "TABLE_CELL",
            headingPath: header
              ? [...rowHeadingPath, `Column: ${header}`]
              : rowHeadingPath,
            body: cell.source,
            contentHash: cellHash,
            tokenEstimate: Math.ceil(cell.source.length / 4),
            structuralOrder: order++,
            locator: {
              kind: "markdown",
              startLine: cellStartLine,
              endLine: cellEndLine,
              ...sourceSpan(
                block.startOffset + cell.span.startOffset,
                block.startOffset + cell.span.endOffset,
              ),
              contentHash: cellHash,
              ...inheritedCoordinates,
              table: tableOrdinal,
              row: rowNumber,
              column: columnNumber,
            },
            // Cell units preserve exact source identity for evidence binding.
            // Row units own retrieval because a scalar cell lacks row context.
            containerOnly: true,
            embeddingEligible: false,
          });
        }
      }
    }
  };

  for (const node of headingNodes) {
    const position = node.position;
    if (!position) continue;
    const index = position.start.line - 1;
    flushSection(index);
    const depth = Math.max(node.depth ?? 1, 1);
    while (headings.length > 0 && headings[headings.length - 1]!.depth >= depth)
      headings.pop();
    headings.push({ depth, label: headingLabel(node) });
    if (headings.length === 2)
      secondLevelSections.push({
        startLine: position.start.line,
        label: headings[1]!.label,
      });
    sectionStart = position.end.line;
  }
  flushSection(lines.length);
  return withoutGeneratedSections(
    units,
    options.generatedSections,
    secondLevelSections,
  );
}

export interface GeneratedSections {
  leading: readonly string[];
  trailing: readonly string[];
}

export interface SecondLevelSection {
  /** 1-based line of the section's heading. */
  startLine: number;
  label: string;
}

/**
 * Drops the template's leading and trailing second-level sections, with their
 * descendants. `sections` lists every second-level heading in order, empty
 * sections included, so only a section that is really first (or last) is
 * matched. The document unit and content sections stay.
 */
export function withoutGeneratedSections<
  T extends { headingPath: readonly string[]; locator: { startLine?: number } },
>(
  units: readonly T[],
  generated: GeneratedSections | undefined,
  sections: readonly SecondLevelSection[],
): T[] {
  if (!generated || sections.length === 0) return [...units];
  const droppedRanges: Array<{ from: number; to: number; label: string }> = [];
  const range = (index: number) => ({
    from: sections[index]!.startLine,
    to: sections[index + 1]?.startLine ?? Number.POSITIVE_INFINITY,
    label: sections[index]!.label,
  });
  let first = 0;
  for (const name of generated.leading) {
    if (sections[first]?.label !== name) break;
    droppedRanges.push(range(first));
    first += 1;
  }
  let last = sections.length - 1;
  for (const name of [...generated.trailing].reverse()) {
    if (last < first || sections[last]?.label !== name) break;
    droppedRanges.push(range(last));
    last -= 1;
  }
  return units.filter((unit) => {
    const line = unit.locator.startLine;
    if (unit.headingPath.length < 2 || line === undefined) return true;
    return !droppedRanges.some(
      (dropped) =>
        unit.headingPath[1] === dropped.label &&
        line >= dropped.from &&
        line < dropped.to,
    );
  });
}
