import type { SearchHit } from "@akp/contracts";
import { readReplacements, type Postgres } from "@akp/postgres";

/**
 * Notes on each hit that is no longer in force what replaced it, of what the
 * reader may read. It keeps its place, so that a question about that edition
 * can be answered, and whoever reads it goes on to the one that holds.
 */
export async function sayWhatReplaced(
  db: Postgres,
  hits: readonly SearchHit[],
  mayRead: (path: string, vaultId?: string) => boolean,
): Promise<void> {
  const before = hits.filter(({ lifecycle }) => lifecycle === "SUPERSEDED");
  if (!before.length) return;
  const replacements = await readReplacements(
    db,
    before.map(({ documentId }) => documentId),
  );
  for (const hit of before) {
    const now = replacements.filter(
      (one) =>
        one.replaced === hit.documentId && mayRead(one.path, one.vaultId),
    );
    if (now.length)
      hit.supersededBy = now
        .slice(0, 5)
        .map(({ documentId, title }) => ({ documentId, title }));
  }
}

/**
 * A document that is no longer in force goes after the one that replaced it,
 * when both were found: whoever reads only the first has to read what holds.
 * Nothing is left out, and each result says its new place.
 */
export function afterWhatReplacedThem<
  Hit extends Pick<SearchHit, "documentId" | "supersededBy" | "rank">,
>(found: {
  hits: Hit[];
  exploratoryHits: Hit[];
}): {
  hits: Hit[];
  exploratoryHits: Hit[];
} {
  const all = [...found.hits, ...found.exploratoryHits];
  if (!all.some(({ supersededBy }) => supersededBy?.length)) return found;
  const places = all.map(({ rank }, index) => rank ?? index + 1);
  const ordered = all
    .map((hit, index) => ({ hit, place: places[index]! }))
    .sort((one, two) => one.place - two.place)
    .map(({ hit }) => hit);
  // From the last one, so that each finds what replaced it in its last place.
  for (const hit of ordered
    .filter(({ supersededBy }) => supersededBy?.length)
    .reverse()) {
    const now = new Set(hit.supersededBy!.map(({ documentId }) => documentId));
    const at = ordered.indexOf(hit);
    const holds = ordered.findIndex(({ documentId }) => now.has(documentId));
    if (holds <= at) continue;
    ordered.splice(at, 1);
    // After it moved up by one, this is right behind.
    ordered.splice(holds, 0, hit);
  }
  const inOrder = [...places].sort((one, two) => one - two);
  const placeOf = new Map(
    ordered.map((hit, index) => [hit, inOrder[index]!] as const),
  );
  const placed = (hits: Hit[]) =>
    hits
      .map((hit) => ({ ...hit, rank: placeOf.get(hit)! }))
      .sort((one, two) => one.rank - two.rank);
  return {
    hits: placed(found.hits),
    exploratoryHits: placed(found.exploratoryHits),
  };
}
