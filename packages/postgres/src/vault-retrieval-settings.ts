import type { Postgres } from "./index.js";
import type { PostgresQueryable } from "./transactions.js";

/** The stored retrieval settings of a vault, unparsed. */
export async function readVaultRetrievalSettings(
  db: Postgres,
  vaultId: string,
): Promise<unknown> {
  const result = await db.pool.query<{ settings: unknown }>(
    "select retrieval_config->'settings' settings from vaults where id=$1",
    [vaultId],
  );
  return result.rows[0]?.settings;
}

/** The space of an enabled vault, or null. */
export async function readEnabledVaultSpaceId(
  db: Postgres,
  vaultId: string,
): Promise<string | null> {
  const result = await db.pool.query<{ space_id: string }>(
    "select space_id from vaults where id=$1 and enabled",
    [vaultId],
  );
  return result.rows[0]?.space_id ?? null;
}

/** Replaces the retrieval settings of a vault. */
export async function writeVaultRetrievalSettings(
  client: PostgresQueryable,
  input: { vaultId: string; settingsJson: string },
): Promise<void> {
  await client.query(
    `update vaults
            set retrieval_config=jsonb_set(coalesce(retrieval_config,'{}'::jsonb),
                                           '{settings}',$2::jsonb)
          where id=$1`,
    [input.vaultId, input.settingsJson],
  );
}
