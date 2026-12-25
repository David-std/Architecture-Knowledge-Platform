import type { Postgres, PostgresPoolClient } from "./index.js";

/** The folder a base owns in the managed repository; '' is its root. */
export async function readVaultManagedRoot(
  db: Pick<Postgres, "pool">,
  vaultId: string,
): Promise<string> {
  const result = await db.pool.query<{ managed_root: string }>(
    "select managed_root from vaults where id=$1",
    [vaultId],
  );
  const row = result.rows[0];
  if (!row) throw new Error("VAULT_NOT_FOUND");
  return row.managed_root;
}

/**
 * Bases from before each had its own folder share the repository root. One
 * of them may not write a path that holds another one's document: the paths
 * that do are returned, and the draft must be refused.
 */
export async function managedPathsOfOtherVaults(
  client: Pick<PostgresPoolClient, "query">,
  input: { vaultId: string; paths: readonly string[] },
): Promise<string[]> {
  const relative = input.paths.map((path) => path.replace(/^managed\//u, ""));
  const result = await client.query<{ path: string }>(
    `select distinct requested.path
       from unnest($2::text[]) requested(path)
       join knowledge_documents document
         on document.path='managed/'||requested.path
        and document.lifecycle<>'DELETED_TOMBSTONE'
       join vaults other
         on other.id=document.vault_id and other.managed_root=''
      where document.vault_id<>$1
        and exists(select 1 from vaults own where own.id=$1 and own.managed_root='')
        and not exists(
          select 1 from knowledge_documents own_document
           where own_document.vault_id=$1
             and own_document.path='managed/'||requested.path
             and own_document.lifecycle<>'DELETED_TOMBSTONE'
        )
      order by requested.path`,
    [input.vaultId, relative],
  );
  return result.rows.map((row) => row.path);
}
