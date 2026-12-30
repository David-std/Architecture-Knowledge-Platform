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
