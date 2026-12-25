import type { Postgres } from "./index.js";

export interface CoverImage {
  image: Buffer;
  mediaType: "image/png" | "image/jpeg" | "image/webp";
}

/** Puts a drawing of the console or an image as the cover; null, its own. */
export async function saveVaultCover(
  db: Postgres,
  input: {
    vaultId: string;
    cover: { design: string } | CoverImage | null;
    changedBy: string;
  },
): Promise<void> {
  const { vaultId, cover } = input;
  if (!cover) {
    await db.pool.query("delete from vault_covers where vault_id=$1", [
      vaultId,
    ]);
    return;
  }
  const drawn = "design" in cover;
  await db.pool.query(
    `insert into vault_covers(vault_id,design,image,media_type,changed_by)
     values($1,$2,$3,$4,$5)
     on conflict(vault_id) do update set
       design=excluded.design,image=excluded.image,
       media_type=excluded.media_type,changed_by=excluded.changed_by,
       updated_at=now()`,
    [
      vaultId,
      drawn ? cover.design : null,
      drawn ? null : cover.image,
      drawn ? null : cover.mediaType,
      input.changedBy,
    ],
  );
}

/** The uploaded cover of a base; null when it has a drawing. */
export async function readVaultCoverImage(
  db: Postgres,
  vaultId: string,
): Promise<CoverImage | null> {
  const found = await db.pool.query<{
    image: Buffer;
    media_type: CoverImage["mediaType"];
  }>(
    `select image,media_type from vault_covers
      where vault_id=$1 and image is not null`,
    [vaultId],
  );
  const row = found.rows[0];
  return row ? { image: row.image, mediaType: row.media_type } : null;
}
