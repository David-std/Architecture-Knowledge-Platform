/**
 * A bounded window of a document around one of its units, so an agent can
 * read the passage a search hit points to without loading the whole document.
 */
export const DOCUMENT_WINDOW_DEFAULT = 2_000;
export const DOCUMENT_WINDOW_MIN = 200;
export const DOCUMENT_WINDOW_MAX = 8_000;

export interface DocumentWindow {
  startUtf16: number;
  endUtf16: number;
  text: string;
  documentLength: number;
  truncatedBefore: boolean;
  truncatedAfter: boolean;
}

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** Moves an offset off the second half of a surrogate pair. */
const safe = (body: string, offset: number) =>
  offset > 0 && offset < body.length && isLowSurrogate(body.charCodeAt(offset))
    ? offset - 1
    : offset;

/**
 * The span [unitStart, unitEnd) widened to `window` characters, centred on
 * the unit and snapped outwards to line starts and ends when that stays within
 * the window. A unit longer than the window yields its first `window`
 * characters.
 */
export function documentUnitWindow(
  body: string,
  unitStart: number,
  unitEnd: number,
  window: number,
): DocumentWindow {
  const length = body.length;
  const size = Math.min(
    DOCUMENT_WINDOW_MAX,
    Math.max(DOCUMENT_WINDOW_MIN, Math.trunc(window)),
  );
  let start = Math.min(Math.max(0, Math.trunc(unitStart)), length);
  let end = Math.min(Math.max(start, Math.trunc(unitEnd)), length);
  if (end - start >= size) {
    end = start + size;
  } else {
    const spare = size - (end - start);
    let before = Math.floor(spare / 2);
    let after = spare - before;
    // Give the unused share of one side to the other.
    if (start - before < 0) {
      after += before - start;
      before = start;
    }
    if (end + after > length) {
      before = Math.min(start, before + (end + after - length));
      after = length - end;
    }
    start -= before;
    end += after;
    // Snap inwards to whole lines when a line break is inside the margin.
    if (start > 0) {
      const lineStart = body.indexOf("\n", start - 1);
      if (lineStart >= 0 && lineStart + 1 <= unitStart) start = lineStart + 1;
    }
    if (end < length) {
      const lineEnd = body.lastIndexOf("\n", end);
      if (lineEnd >= unitEnd) end = lineEnd;
    }
  }
  start = safe(body, start);
  end = safe(body, end);
  return {
    startUtf16: start,
    endUtf16: end,
    text: body.slice(start, end),
    documentLength: length,
    truncatedBefore: start > 0,
    truncatedAfter: end < length,
  };
}

/**
 * UTF-16 offsets of [startLine, endLine] (1-based, inclusive) in body, or
 * undefined when the lines are outside it.
 */
export function lineSpan(
  body: string,
  startLine: number,
  endLine: number,
): { start: number; end: number } | undefined {
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine))
    return undefined;
  if (startLine < 1 || endLine < startLine) return undefined;
  let line = 1;
  let offset = 0;
  while (line < startLine) {
    const next = body.indexOf("\n", offset);
    if (next < 0) return undefined;
    offset = next + 1;
    line += 1;
  }
  const start = offset;
  while (line < endLine) {
    const next = body.indexOf("\n", offset);
    if (next < 0) return { start, end: body.length };
    offset = next + 1;
    line += 1;
  }
  const lineEnd = body.indexOf("\n", offset);
  return { start, end: lineEnd < 0 ? body.length : lineEnd };
}

/** 1-based line of a UTF-16 offset. */
export function lineAt(body: string, offset: number): number {
  let line = 1;
  for (
    let index = body.indexOf("\n");
    index >= 0 && index < offset;
    index = body.indexOf("\n", index + 1)
  )
    line += 1;
  return line;
}

/**
 * Drops the ingestion locator comments, on their own lines or inline, which
 * carry no content. Other comments are kept.
 */
export function withoutLocatorComments(text: string): string {
  return text.replace(/<!--\s*akp-locator:[^>]*?-->[ \t]*\n?/gu, "");
}
