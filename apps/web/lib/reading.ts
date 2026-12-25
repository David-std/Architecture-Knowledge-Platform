/** One piece of a document as it was read, in its place. */
export interface ReadBlock {
  id: string;
  kind: string;
  text?: string;
  headers?: string[];
  rows?: string[][];
  locator?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

/** A slide, a sheet or a page, or the whole of a document without them. */
export interface ReadPart {
  key: string;
  kind: "slide" | "sheet" | "page" | "whole";
  name: string;
  blocks: ReadBlock[];
}

/** Rows of a table that are drawn; a sheet may have thousands. */
export const ROWS_SHOWN = 200;

const placeOf = ({
  locator = {},
}: ReadBlock): Pick<ReadPart, "kind" | "name"> => {
  for (const kind of ["slide", "sheet", "page"] as const) {
    const value = locator[kind];
    if (typeof value === "string" || typeof value === "number")
      return { kind, name: String(value) };
  }
  return { kind: "whole", name: "" };
};

/**
 * What was read of a document in its own order, a part for each slide, sheet
 * or page. Empty pieces are left out.
 */
export function readingParts(document: { blocks?: ReadBlock[] }): ReadPart[] {
  const parts: ReadPart[] = [];
  for (const block of document.blocks ?? []) {
    if (!block.text?.trim() && !block.rows?.length) continue;
    const place = placeOf(block);
    const last = parts.at(-1);
    if (last?.kind === place.kind && last.name === place.name)
      last.blocks.push(block);
    else
      parts.push({
        ...place,
        key: `${place.kind}-${place.name}-${parts.length}`,
        blocks: [block],
      });
  }
  return parts;
}

/** The level a title is drawn at: under the name of its page. */
export const titleLevel = ({ metadata }: ReadBlock): 3 | 4 | 5 => {
  const level = metadata?.level;
  return typeof level === "number" && level > 2 ? 5 : level === 2 ? 4 : 3;
};
