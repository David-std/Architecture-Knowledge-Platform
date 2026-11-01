/** Exact raw original custody for projected SOURCE passages; whitespace-only
 * transformation is allowed, never punctuation/case/content modification. */
export interface OriginalSourceSpan {
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly text: string;
  readonly matchingMode: "EXACT" | "WHITESPACE_EQUIVALENT" | "ORIGINAL_WINDOW";
}
const WHITESPACE = /\s/u;
function boundary(s: string, n: number): boolean {
  if (!Number.isSafeInteger(n) || n < 0 || n > s.length) return false;
  if (n === 0 || n === s.length) return true;
  const a = s.charCodeAt(n - 1),
    b = s.charCodeAt(n);
  return !(a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff);
}
function collapse(s: string): {
  content: string;
  starts: number[];
  ends: number[];
} {
  const parts: string[] = [],
    starts: number[] = [],
    ends: number[] = [];
  let i = 0;
  for (const cp of s) {
    const end = i + cp.length;
    if (WHITESPACE.test(cp)) {
      if (parts.length && parts[parts.length - 1] === " ") {
        ends[ends.length - 1] = end;
      } else {
        parts.push(" ");
        starts.push(i);
        ends.push(end);
      }
    } else {
      for (let n = 0; n < cp.length; n++) {
        parts.push(cp[n]!);
        starts.push(i);
        ends.push(end);
      }
    }
    i = end;
  }
  return { content: parts.join(""), starts, ends };
}
export function locateOriginalSourceSpan(
  original: string,
  projected: string,
): OriginalSourceSpan | null {
  if (
    !original ||
    projected.length < 12 ||
    projected.length > 64000 ||
    original.length > 2000000 ||
    projected.trim() !== projected
  )
    return null;
  const at = original.indexOf(projected);
  if (at >= 0) {
    const end = at + projected.length;
    return original.indexOf(projected, at + 1) < 0 &&
      boundary(original, at) &&
      boundary(original, end)
      ? {
          startUtf16: at,
          endUtf16: end,
          text: original.slice(at, end),
          matchingMode: "EXACT",
        }
      : null;
  }
  if (!WHITESPACE.test(projected)) return null;
  const raw = collapse(original),
    query = collapse(projected);
  if (
    !query.content ||
    query.content[0] === " " ||
    query.content[query.content.length - 1] === " "
  )
    return null;
  const start = raw.content.indexOf(query.content);
  if (start < 0 || raw.content.indexOf(query.content, start + 1) >= 0)
    return null;
  const a = raw.starts[start],
    b = raw.ends[start + query.content.length - 1];
  if (
    a === undefined ||
    b === undefined ||
    a >= b ||
    !boundary(original, a) ||
    !boundary(original, b)
  )
    return null;
  const text = original.slice(a, b);
  return collapse(text).content === query.content
    ? {
        startUtf16: a,
        endUtf16: b,
        text,
        matchingMode: "WHITESPACE_EQUIVALENT",
      }
    : null;
}

/**
 * Extend a previously VERIFIED literal anchor using the SAME immutable
 * original bytes, not a guessed/LLM-generated neighboring unit. Useful for
 * multi-unit questions when the answer straddles extraction boundaries.
 *
 * The extra context is evaluation-only and never promotes SOURCE trust.
 */
export function expandOriginalSourceWindow(
  original: string,
  anchor: OriginalSourceSpan,
  paddingUtf16 = 320,
): OriginalSourceSpan | null {
  if (
    !Number.isSafeInteger(paddingUtf16) ||
    paddingUtf16 < 1 ||
    paddingUtf16 > 512 ||
    !boundary(original, anchor.startUtf16) ||
    !boundary(original, anchor.endUtf16) ||
    anchor.startUtf16 >= anchor.endUtf16 ||
    original.slice(anchor.startUtf16, anchor.endUtf16) !== anchor.text
  )
    return null;
  let from = Math.max(0, anchor.startUtf16 - paddingUtf16);
  let to = Math.min(original.length, anchor.endUtf16 + paddingUtf16);
  while (from < anchor.startUtf16 && !boundary(original, from)) from++;
  while (to > anchor.endUtf16 && !boundary(original, to)) to--;
  if (from > anchor.startUtf16 || to < anchor.endUtf16) return null;
  return {
    startUtf16: from,
    endUtf16: to,
    text: original.slice(from, to),
    matchingMode: "ORIGINAL_WINDOW",
  };
}
