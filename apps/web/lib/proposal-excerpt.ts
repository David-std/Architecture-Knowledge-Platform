import { newDocumentText, parseDiff, readDocument } from "./proposal-text";
import type { TextBlock } from "./proposal-text";

/** Heading the ingestion writes before the text it read from a document. */
const EXTRACT_HEADING = "Machine extract";
/** Heading of the standing note ingestion adds after that text. */
const CLOSING_HEADING = "Uncertainty";

export interface Excerpt {
  blocks: TextBlock[];
  /** There is more text in the proposal than the excerpt shows. */
  more: boolean;
}

/**
 * The first readable part of a proposal: the document's own words, without
 * its front matter, its repeated title or the provenance block ingestion
 * adds. Edits to existing documents have no excerpt; they need the diff.
 */
export function proposalExcerpt(diff: string, limit = 6): Excerpt | null {
  const file = parseDiff(diff)[0];
  if (!file || file.change !== "NEW") return null;
  const { blocks } = readDocument(newDocumentText(file));
  const extract = blocks.findIndex(
    (block) => block.kind === "heading" && block.text === EXTRACT_HEADING,
  );
  const closing = blocks
    .map((block) => block.kind === "heading" && block.text === CLOSING_HEADING)
    .lastIndexOf(true);
  const body = (
    extract === -1
      ? blocks
      : blocks.slice(extract + 1, closing > extract ? closing : undefined)
  ).filter(
    (block, index) =>
      (block.kind === "list" || block.kind === "heading"
        ? true
        : ["paragraph", "quote", "table", "code"].includes(block.kind)) &&
      !(extract === -1 && index === 0 && block.kind === "heading"),
  );
  return body.length
    ? { blocks: body.slice(0, limit), more: body.length > limit }
    : null;
}
