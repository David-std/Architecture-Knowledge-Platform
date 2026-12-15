/**
 * Where an extracted unit sits on a page of its original, as the extractor
 * recorded it: rectangles in fractions of the page from its top-left corner
 * (`locator.page_boxes`). The viewer draws them on any rendering of the page.
 */
export interface PageBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A passage the viewer can highlight: a cited unit or a label's evidence. */
export interface HighlightPassage {
  key: string;
  /** Why it is highlighted, for example "Evidencia citada". */
  label: string;
  text: string;
  page: number;
  boxes: PageBox[];
}

const MAX_BOXES = 200;

function fraction(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** The valid page boxes of a locator field; anything malformed is dropped. */
export function pageBoxes(value: unknown): PageBox[] {
  if (!Array.isArray(value)) return [];
  const boxes: PageBox[] = [];
  for (const entry of value.slice(0, MAX_BOXES)) {
    if (!entry || typeof entry !== "object") continue;
    const { x, y, width, height } = entry as Record<string, unknown>;
    if (!fraction(x) || !fraction(y) || !fraction(width) || !fraction(height))
      continue;
    if (width <= 0 || height <= 0) continue;
    if (x + width > 1 + 1e-6 || y + height > 1 + 1e-6) continue;
    boxes.push({ x, y, width, height });
  }
  return boxes;
}

const percent = (value: number) => `${Number((value * 100).toFixed(4))}%`;

/** Absolute position of a box over the page image, in percentages. */
export function boxStyle(box: PageBox): {
  left: string;
  top: string;
  width: string;
  height: string;
} {
  return {
    left: percent(box.x),
    top: percent(box.y),
    width: percent(box.width),
    height: percent(box.height),
  };
}

/** A highlight from a locator, when it names a page and carries geometry. */
export function locatorHighlight(
  key: string,
  label: string,
  text: string,
  locator: Record<string, unknown> | undefined,
): HighlightPassage | null {
  const page = locator?.page;
  if (typeof page !== "number" || !Number.isInteger(page) || page < 1)
    return null;
  const boxes = pageBoxes(locator?.page_boxes);
  return boxes.length ? { key, label, text, page, boxes } : null;
}
