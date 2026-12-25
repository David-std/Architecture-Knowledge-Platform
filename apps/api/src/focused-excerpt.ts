/**
 * A query-focused part of an excerpt: the sentence that shares the most query
 * terms, widened with its neighbours up to `maxChars`. Terms are compared by
 * their first five letters, as the lexical channel does, and come from the
 * query and its authorized variants (for example translations), so the focus
 * also works across languages. With no shared term the excerpt's start is
 * kept.
 */
export const FOCUSED_EXCERPT_CHARS = 480;

const termKey = (word: string) => word.toLowerCase().slice(0, 5);

function queryTerms(queries: readonly string[]): Set<string> {
  const terms = new Set<string>();
  for (const query of queries)
    for (const word of query.match(/[\p{L}\p{N}_]{3,}/gu) ?? [])
      terms.add(termKey(word));
  return terms;
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?;:])\s+|\n+/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

function sharedTerms(sentence: string, terms: Set<string>): number {
  const seen = new Set<string>();
  for (const word of sentence.match(/[\p{L}\p{N}_]{3,}/gu) ?? []) {
    const key = termKey(word);
    if (terms.has(key)) seen.add(key);
  }
  return seen.size;
}

export function focusedExcerpt(
  excerpt: string,
  queries: readonly string[],
  maxChars: number = FOCUSED_EXCERPT_CHARS,
): string {
  const text = excerpt.replace(/\s+/gu, " ").trim();
  if (text.length <= maxChars) return text;
  const parts = sentences(text);
  const terms = queryTerms(queries);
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
