/**
 * Coordinates of a passage in its original file. Structurally identical to
 * the SourceCoordinates contract, with exact optional fields for internal use.
 */
export interface SourceCoordinates {
  page?: number;
  slide?: number;
  sheet?: string;
  table?: number;
  row?: number;
  column?: number;
}

const LOCATOR_COMMENT = /<!--\s*akp-locator:\s*([\s\S]*?)\s*-->/gu;
const MAX_SHEET_NAME = 256;

/**
 * Parses one `<!-- akp-locator: page=3; table=1 -->` provenance comment.
 * Unknown or malformed fields are ignored; the comment is a hint written by
 * the source renderer, never an assertion about the text that follows.
 */
export function parseAkpLocatorComment(
  comment: string,
): SourceCoordinates | null {
  const match = /^<!--\s*akp-locator:\s*([\s\S]*?)\s*-->$/u.exec(comment);
  return match ? locationFromFields(match[1] ?? "") : null;
}

function locationFromFields(raw: string): SourceCoordinates {
  const fields = new Map(
    raw
      .split(";")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .flatMap((entry) => {
        const separator = entry.indexOf("=");
        if (separator <= 0) return [];
        return [
          [
            entry.slice(0, separator).trim().toLowerCase(),
            entry.slice(separator + 1).trim(),
          ] as const,
        ];
      }),
  );
  const positiveInteger = (key: string): number | undefined => {
    const value = fields.get(key);
    if (!value || !/^\d+$/u.test(value)) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
  };
  const sheet = fields.get("sheet");
  const location: SourceCoordinates = {};
  for (const key of ["page", "slide", "table", "row", "column"] as const) {
    const value = positiveInteger(key);
    if (value !== undefined) location[key] = value;
  }
  if (sheet && sheet.length <= MAX_SHEET_NAME) location.sheet = sheet;
  return location;
}

function nonEmpty(location: SourceCoordinates): SourceCoordinates | undefined {
  return Object.keys(location).length ? location : undefined;
}

/**
 * The location of a stored knowledge unit, read from its persisted locator.
 * Character offsets and line frames are internal and are not exposed.
 */
export function sourceLocationFromUnitLocator(
  locator: unknown,
): SourceCoordinates | undefined {
  if (!locator || typeof locator !== "object") return undefined;
  const record = locator as Record<string, unknown>;
  const location: SourceCoordinates = {};
  for (const key of ["page", "slide", "table", "row", "column"] as const) {
    const value = record[key];
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0)
      location[key] = value;
  }
  const sheet = record.sheet;
  if (typeof sheet === "string" && sheet && sheet.length <= MAX_SHEET_NAME)
    location.sheet = sheet;
  return nonEmpty(location);
}

const PLACE_KEYS = ["page", "slide", "sheet"] as const;
const placeOf = (location: SourceCoordinates) =>
  PLACE_KEYS.map((key) => location[key] ?? "").join("\u0000");

/**
 * Offsets of the locator comments where a rendered source document moves to
 * another page, slide or sheet. A passage that does not cross one of them
 * comes from a single place in the original file.
 */
export function sourcePlaceBoundaries(body: string): number[] {
  const boundaries: number[] = [];
  let previous: string | undefined;
  for (const match of body.matchAll(LOCATOR_COMMENT)) {
    const location = locationFromFields(match[1] ?? "");
    if (!PLACE_KEYS.some((key) => location[key] !== undefined)) continue;
    const place = placeOf(location);
    if (previous !== undefined && place !== previous)
      boundaries.push(match.index ?? 0);
    previous = place;
  }
  return boundaries;
}

/**
 * The coordinates shared by the whole span `[start, end)` of a rendered
 * source document: the location in effect at `start` and every locator inside
 * the span, reduced to the fields on which they all agree. A span that covers
 * pages 2 and 3 therefore has no page, rather than the page it starts on.
 */
export function sourceLocationOfSpan(
  body: string,
  start: number,
  end: number,
): SourceCoordinates | undefined {
  const locations: SourceCoordinates[] = [];
  let firstInside = end;
  for (const match of body.matchAll(LOCATOR_COMMENT)) {
    const index = match.index ?? 0;
    if (index < start) continue;
    if (index >= end) break;
    firstInside = Math.min(firstInside, index);
    const location = nonEmpty(locationFromFields(match[1] ?? ""));
    if (location) locations.push(location);
  }
  // Text before the span's first locator belongs to the location in effect
  // at its start; a span that opens with a locator does not.
  if (body.slice(start, firstInside).trim()) {
    const atStart = sourceLocationAt(body, start);
    if (atStart) locations.unshift(atStart);
  }
  const [first, ...rest] = locations;
  if (!first) return undefined;
  const shared: SourceCoordinates = {};
  for (const key of Object.keys(first) as (keyof SourceCoordinates)[])
    if (rest.every((location) => location[key] === first[key]))
      Object.assign(shared, { [key]: first[key] });
  return nonEmpty(shared);
}

/**
 * The location in effect at `offset` of a rendered source document: the last
 * locator comment that ends at or before the offset. Each extracted block is
 * preceded by its own locator, so a passage that starts inside a block takes
 * that block's location.
 */
export function sourceLocationAt(
  body: string,
  offset: number,
): SourceCoordinates | undefined {
  let current: SourceCoordinates | undefined;
  for (const match of body.matchAll(LOCATOR_COMMENT)) {
    const end = (match.index ?? 0) + match[0].length;
    if (end > offset) break;
    const location = nonEmpty(locationFromFields(match[1] ?? ""));
    if (location) current = location;
  }
  return current;
}

/**
 * The page of a rendered source document on which `offset` falls: the page of
 * the last locator comment carrying a page that ends at or before the offset.
 * An offset inside a locator comment still belongs to the page before it.
 * Undefined when no page locator precedes the offset, for example in a
 * document whose renderer records no pages.
 */
export function sourcePageAt(body: string, offset: number): number | undefined {
  let page: number | undefined;
  for (const match of body.matchAll(LOCATOR_COMMENT)) {
    if ((match.index ?? 0) + match[0].length > offset) break;
    page = locationFromFields(match[1] ?? "").page ?? page;
  }
  return page;
}
