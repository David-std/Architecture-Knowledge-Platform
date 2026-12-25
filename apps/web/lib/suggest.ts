import type { KnownReference } from "./known-references";

const plain = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The first matches for what is typed, accents and case aside. */
export function suggest(
  known: readonly KnownReference[],
  typed: string,
  chosen: readonly string[],
  limit = 7,
): KnownReference[] {
  const words = plain(typed).split(/\s+/u).filter(Boolean);
  return known
    .filter((item) => {
      if (chosen.includes(item.value)) return false;
      const text = plain(`${item.label} ${item.value} ${item.kind}`);
      return words.every((word) => text.includes(word));
    })
    .slice(0, limit);
}
