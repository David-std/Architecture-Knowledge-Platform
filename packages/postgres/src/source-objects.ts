import type { Postgres } from "./index.js";

/** The stored original of a source: its title, media type and object key. */
export interface SourceOriginalObjectRow {
  title: string | null;
  media_type: string | null;
  sha256: string;
  object_key: string;
}

/** The original object of a source within the given spaces and vaults. */
export async function readSourceOriginalObject(
  db: Postgres,
  input: {
    sourceId: string;
    spaceIds: readonly string[];
    vaultIds: readonly string[];
  },
): Promise<SourceOriginalObjectRow | undefined> {
  const source = await db.pool.query<SourceOriginalObjectRow>(
    `select title,media_type,sha256,object_key
       from sources
      where id=$1 and space_id=any($2::uuid[]) and vault_id=any($3::uuid[])`,
    [input.sourceId, input.spaceIds, input.vaultIds],
  );
  return source.rows[0];
}
