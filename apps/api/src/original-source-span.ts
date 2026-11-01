/** Exact raw original custody for projected SOURCE passages; whitespace-only
 * transformation is allowed, never punctuation/case/content modification. */
export interface OriginalSourceSpan {
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly text: string;
  readonly matchingMode:
    | "EXACT"
    | "WHITESPACE_EQUIVALENT"
    | "ORIGINAL_WINDOW"
    | "ORIGINAL_ANCHOR_BRIDGE";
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

/**
 * Conservative rescue for transformed Markdown/RST/HTML projections.
 *
 * A projection is NOT considered a literal source unit. Instead, two distinct,
 * long, unique verbatim anchors identify a bounded excerpt in the SAME
 * verified original. Only that original excerpt is supplied to Reader/Writer.
 * A single anchor, reordered anchors, distant text or inconsistent spacing
 * cannot establish custody. This does not upgrade SOURCE trust.
 */
export function locateOriginalSourceSpanFromAnchors(
  original: string,
  projected: string,
): OriginalSourceSpan | null {
  if (
    !original ||
    projected.length < 144 ||
    projected.length > 64000 ||
    original.length > 2000000 ||
    projected.trim() !== projected
  )
    return null;

  for (const size of [72, 56, 40]) {
    const last = projected.length - size;
    if (last < 0) continue;
    const stride = Math.max(12, Math.ceil((last + 1) / 96));
    const hits: { atProjected: number; atOriginal: number }[] = [];
    for (let i = 0; i <= last; i += stride) {
      const anchor = projected.slice(i, i + size);
      if (anchor.trim() !== anchor || /[\r\n]/u.test(anchor)) continue;
      const at = original.indexOf(anchor);
      if (
        at >= 0 &&
        original.indexOf(anchor, at + 1) === -1 &&
        boundary(original, at) &&
        boundary(original, at + size)
      )
        hits.push({ atProjected: i, atOriginal: at });
    }
    if (hits.length < 2) continue;

    let chosen: { a: number; b: number; coverage: number } | null = null;
    for (let i = 0; i < hits.length; i++) {
      for (let j = i + 1; j < hits.length; j++) {
        const first = hits[i]!,
          second = hits[j]!;
        const projectedDistance = second.atProjected - first.atProjected;
        const originalDistance = second.atOriginal - first.atOriginal;
        if (
          projectedDistance < Math.max(96, size + 16) ||
          originalDistance < size ||
          originalDistance > 2048 ||
          Math.abs(originalDistance - projectedDistance) >
            Math.max(64, projectedDistance * 0.3)
        )
          continue;
        const from = first.atOriginal;
        const to = second.atOriginal + size;
        if (!boundary(original, from) || !boundary(original, to)) continue;
        if (!chosen || projectedDistance > chosen.coverage) {
          chosen = { a: from, b: to, coverage: projectedDistance };
        }
      }
    }
    if (chosen) {
      return {
        startUtf16: chosen.a,
        endUtf16: chosen.b,
        text: original.slice(chosen.a, chosen.b),
        matchingMode: "ORIGINAL_ANCHOR_BRIDGE",
      };
    }
  }
  return null;
}
