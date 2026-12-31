import { fromMarkdown } from "mdast-util-from-markdown";
import { comparedAs } from "./words.js";

// SOURCE-visible lexical and calendar safeguards are re-exported together.
export { explicitFullCalendarDateBindingsMatch } from "./explicit-calendar-date.js";

export interface MarkdownCommentSpan {
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
}

/**
 * Mask HTML comments identified inside Markdown HTML nodes. Code examples
 * remain literal source. Spaces retain every UTF-16 position and line ending,
 * including astral characters, so a source quote cannot shift after masking.
 */
export function markdownVisibleSource(source: string): {
  text: string;
  comments: MarkdownCommentSpan[];
} {
  const comments: MarkdownCommentSpan[] = [];
  if (!source.includes("<!--")) return { text: source, comments };
  const tree = fromMarkdown(source);
  type Node = {
    type: string;
    value?: string | undefined;
    children?: readonly Node[] | undefined;
    position?:
      | {
          start: { offset?: number | undefined; line: number };
          end: { offset?: number | undefined; line: number };
        }
      | undefined;
  };
  const lineOffsets = [0];
  for (const ending of source.matchAll(/\r\n|\r|\n/g))
    lineOffsets.push(ending.index + ending[0].length);
  const lineAt = (offset: number): number => {
    let low = 0;
    let high = lineOffsets.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (lineOffsets[middle]! <= offset) low = middle;
      else high = middle;
    }
    return low + 1;
  };
  const visit = (node: Node): void => {
    const base = node.position?.start.offset;
    if (node.type === "html" && node.value && base !== undefined) {
      for (const match of node.value.matchAll(/<!--[\s\S]*?(?:-->|$)/g)) {
        const startOffset = base + match.index;
        const endOffset = startOffset + match[0].length;
        comments.push({
          startOffset,
          endOffset,
          startLine: lineAt(startOffset),
          endLine: lineAt(endOffset - 1),
        });
      }
    }
    node.children?.forEach(visit);
  };
  visit(tree);
  let cursor = 0;
  let text = "";
  for (const comment of comments.sort(
    (a, b) => a.startOffset - b.startOffset,
  )) {
    text += source.slice(cursor, comment.startOffset);
    text += source
      .slice(comment.startOffset, comment.endOffset)
      .replace(/[^\r\n]/g, " ");
    cursor = comment.endOffset;
  }
  text += source.slice(cursor);
  return { text, comments };
}

/**
 * Exact alphanumeric/hyphen source identity selectors, not semantic aliases.
 * A quoted passage cannot answer for a different numbered asset merely
 * because its quantity, period, and other query lexemes match. The original
 * SOURCE text (rather than parent/sibling metadata) must contain every such
 * explicit query identity. Absence of identifiers is not evidence of support.
 */
const SOURCE_ENTITY_IDENTIFIER =
  /(?<![\p{L}\p{N}])[\p{L}][\p{L}\p{N}]*-\d[\p{L}\p{N}-]*(?![\p{L}\p{N}])/gu;

export function explicitSourceEntityIdentifiers(value: string): string[] {
  return [
    ...new Set(
      (value.match(SOURCE_ENTITY_IDENTIFIER) ?? []).map((id) =>
        id.toLocaleLowerCase("en-US"),
      ),
    ),
  ];
}

export function explicitSourceEntityIdentifiersMatch(
  question: string,
  visiblePassage: string,
): boolean {
  const requested = explicitSourceEntityIdentifiers(question);
  if (requested.length === 0) return true;
  const available = new Set(explicitSourceEntityIdentifiers(visiblePassage));
  return requested.every((id) => available.has(id));
}

/**
 * A numbered entity mentioned in one clause cannot inherit a predicate
 * belonging to a different entity in another clause. This is a
 * conservative lexical alignment guard, NOT semantic entailment.
 *
 * No corpus- or asset-specific exceptions, inferred aliases or values.
 * Linked multi-sentence propositions without literal clause evidence
 * must pass through a separately verified semantic/structured pathway.
 */
const NON_PREDICATE_QUERY_TOKENS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "by",
  "did",
  "do",
  "does",
  "for",
  "from",
  "had",
  "has",
  "have",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "the",
  "to",
  "was",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "with",
  "would",
  "be",
  "been",
  "being",
  "se",
  "su",
  "la",
  "las",
  "el",
  "los",
  "de",
  "del",
  "en",
  "es",
  "esta",
  "este",
  "una",
  "un",
  "y",
  "que",
  "cual",
  "cuales",
  "fue",
  "fueron",
  "como",
  "para",
  "por",
  "cuanto",
  "cuantos",
  "cuanta",
  "cuantas",
]);

function letterNumberWords(value: string): string[] {
  return (
    value
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLocaleLowerCase("en-US")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

function clauseParts(passage: string): string[] {
  const semicolon = String.fromCharCode(59);
  return [
    ...new Intl.Segmenter("en", { granularity: "sentence" }).segment(passage),
  ]
    .flatMap((entry) => entry.segment.split(semicolon))
    .flatMap((part) => part.split(String.fromCharCode(10)))
    .map((part) => part.trim())
    .filter(Boolean);
}

export function exactSourceEntityPredicateClauseMatches(
  query: string,
  passage: string,
  predicateAnchors: readonly string[],
): boolean {
  const requested = explicitSourceEntityIdentifiers(query);
  if (requested.length === 0) return true;
  const available = new Set(explicitSourceEntityIdentifiers(passage));
  if (!requested.every((id) => available.has(id))) return false;

  // No competing identity inside the same passage: the earlier precise
  // identity check is sufficient for this narrow cross-entity veto.
  if ([...available].every((id) => requested.includes(id))) return true;

  const identifierWords = new Set(letterNumberWords(requested.join(" ")));
  // The anchors come as roots, so the words of the passage are compared so.
  const anchors = [...new Set(predicateAnchors)].filter(
    (token) =>
      token.length >= 3 &&
      !identifierWords.has(token) &&
      !NON_PREDICATE_QUERY_TOKENS.has(token) &&
      !Number.isFinite(Number(token)),
  );
  // No provable predicate anchor: do not invent semantic relations or use
  // this new guard as an answer authority. Other gates remain effective.
  if (anchors.length === 0) return true;

  return clauseParts(passage).some((clause) => {
    const clauseEntities = new Set(explicitSourceEntityIdentifiers(clause));
    if (!requested.every((id) => clauseEntities.has(id))) return false;
    const clauseWords = new Set(letterNumberWords(clause).map(comparedAs));
    return anchors.some((token) => clauseWords.has(token));
  });
}
