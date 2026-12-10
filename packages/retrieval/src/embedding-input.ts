import { createHash } from "node:crypto";

/** Versioned, bounded passage context; never an assertion or query expansion. */
export const TITLE_HEADING_INPUT_SUFFIX = "+title-heading-v1";
/**
 * Title, document lead, source place and section of each passage. The lead and
 * place come from the persisted document, so a passage extracted from page 7
 * still names the party, product or site the first page introduces.
 */
export const DOCUMENT_CONTEXT_INPUT_SUFFIX = "+document-context-v1";
export type EmbeddingPassageContext =
  "body-v1" | "title-heading-v1" | "document-context-v1";

export const EMBEDDING_PASSAGE_CONTEXTS: readonly EmbeddingPassageContext[] = [
  "body-v1",
  "title-heading-v1",
  "document-context-v1",
];

const CONTEXT_SUFFIXES: Readonly<
  Record<Exclude<EmbeddingPassageContext, "body-v1">, string>
> = {
  "title-heading-v1": TITLE_HEADING_INPUT_SUFFIX,
  "document-context-v1": DOCUMENT_CONTEXT_INPUT_SUFFIX,
};

export interface EmbeddingPassageInput {
  body: string;
  title: string;
  headingPath: readonly string[];
  /**
   * Persisted unit locator (page, slide, sheet, table, row). Used only by
   * `document-context-v1`.
   */
  locator?: unknown;
  /**
   * Opening text of the unit's document, as `akp_embedding_document_lead`
   * selects and bounds it; empty for the unit that supplies it. Used only by
   * `document-context-v1`.
   */
  documentLead?: string;
}

export function embeddingPassageContextSuffix(
  context: Exclude<EmbeddingPassageContext, "body-v1">,
): string {
  return CONTEXT_SUFFIXES[context];
}

export function embeddingPassageContext(
  inputStrategy: string,
): EmbeddingPassageContext {
  for (const [context, suffix] of Object.entries(CONTEXT_SUFFIXES))
    if (inputStrategy.endsWith(suffix))
      return context as EmbeddingPassageContext;
  return "body-v1";
}

export function baseEmbeddingInputStrategy(inputStrategy: string): string {
  const context = embeddingPassageContext(inputStrategy);
  return context === "body-v1"
    ? inputStrategy
    : inputStrategy.slice(0, -CONTEXT_SUFFIXES[context].length);
}

const codePoints = (value: string) => Array.from(value);
const firstCodePoints = (value: string, count: number) =>
  codePoints(value).slice(0, count).join("");
const lastCodePoints = (value: string, count: number) =>
  codePoints(value).slice(-count).join("");

function locatorNumber(record: Record<string, unknown>, key: string) {
  const value = record[key];
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? String(value)
    : null;
}

/**
 * "page 3", "slide 2" or "sheet Rates, table 1, row 4". Mirrors
 * `akp_embedding_locator_text`; the stored locator is renderer provenance,
 * never an assertion about the passage.
 */
export function embeddingLocatorText(locator: unknown): string {
  if (!locator || typeof locator !== "object" || Array.isArray(locator))
    return "";
  const record = locator as Record<string, unknown>;
  const parts: string[] = [];
  const page = locatorNumber(record, "page");
  if (page) parts.push(`page ${page}`);
  const slide = locatorNumber(record, "slide");
  if (slide) parts.push(`slide ${slide}`);
  if (typeof record.sheet === "string" && record.sheet !== "")
    parts.push(`sheet ${firstCodePoints(record.sheet, 64)}`);
  const table = locatorNumber(record, "table");
  if (table) parts.push(`table ${table}`);
  const row = locatorNumber(record, "row");
  if (row) parts.push(`row ${row}`);
  return parts.join(", ");
}

/** Keep the original body and its offsets intact. Caps count Unicode code points. */
export function embeddingPassageText(
  input: EmbeddingPassageInput,
  inputStrategy: string,
): string {
  const context = embeddingPassageContext(inputStrategy);
  if (context === "body-v1") return input.body;
  const title = firstCodePoints(input.title, 160);
  if (context === "title-heading-v1") {
    const heading = lastCodePoints(input.headingPath.join(" > "), 320);
    return `Document: ${title}\nSection: ${heading}\n\n${input.body}`;
  }
  // The renderer repeats the title as the first heading; do not spend the
  // model's token budget on it twice.
  const headings =
    input.headingPath[0] === input.title
      ? input.headingPath.slice(1)
      : input.headingPath;
  const lines = [`Document: ${title}`];
  const lead = input.documentLead ?? "";
  if (lead) lines.push(`About: ${lead}`);
  const place = embeddingLocatorText(input.locator);
  if (place) lines.push(`Location: ${place}`);
  const section = lastCodePoints(headings.join(" > "), 240);
  if (section) lines.push(`Section: ${section}`);
  return `${lines.join("\n")}\n\n${input.body}`;
}

/** Hash the exact pre-provider text, independently of the canonical unit body hash. */
export function embeddingPassageInputHash(
  input: EmbeddingPassageInput,
  inputStrategy: string,
): string {
  return createHash("sha256")
    .update(embeddingPassageText(input, inputStrategy), "utf8")
    .digest("hex");
}
