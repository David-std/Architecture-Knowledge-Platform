import { comparedAs, wordsOf } from "@akp/retrieval";

/**
 * A query-focused part of an excerpt: the sentence that shares the most query
 * terms, widened with its neighbours up to `maxChars`. Terms are compared by
 * their root and without accents, as search does, and come from the
 * query and its authorized variants (for example translations), so the focus
 * also works across languages. With no shared term the excerpt's start is
 * kept.
 */
export const FOCUSED_EXCERPT_CHARS = 480;

/** The roots of the words of a text, without the shortest ones. */
const termsOf = (text: string): Set<string> =>
  new Set(
    wordsOf(text).flatMap(({ word }) =>
      word.length > 2 ? [comparedAs(word)] : [],
    ),
  );

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?;:])\s+|\n+/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

const sharedTerms = (sentence: string, terms: Set<string>): number =>
  [...termsOf(sentence)].filter((term) => terms.has(term)).length;

export function focusedExcerpt(
  excerpt: string,
  queries: readonly string[],
  maxChars: number = FOCUSED_EXCERPT_CHARS,
): string {
  const text = excerpt.replace(/\s+/gu, " ").trim();
  if (text.length <= maxChars) return text;
  const parts = sentences(text);
  const terms = termsOf(queries.join(" "));
  let best = 0;
  let bestScore = -1;
  parts.forEach((part, index) => {
    const score = sharedTerms(part, terms);
    if (score > bestScore) {
      best = index;
      bestScore = score;
    }
  });
  if (bestScore <= 0) best = 0;
  let start = best;
  let end = best;
  let length = parts[best]!.length;
  // Widen to the following sentence first, then the preceding one.
  for (;;) {
    const next = end + 1 < parts.length ? parts[end + 1]!.length + 1 : Infinity;
    const previous = start > 0 ? parts[start - 1]!.length + 1 : Infinity;
    if (length + Math.min(next, previous) > maxChars) break;
    if (next <= previous || previous === Infinity) {
      if (next === Infinity) break;
      end += 1;
      length += next;
    } else {
      start -= 1;
      length += previous;
    }
  }
  let focused = parts.slice(start, end + 1).join(" ");
  if (focused.length > maxChars) focused = focused.slice(0, maxChars).trimEnd();
  return `${start > 0 ? "… " : ""}${focused}${end < parts.length - 1 || focused.length < parts.slice(start, end + 1).join(" ").length ? " …" : ""}`;
}
