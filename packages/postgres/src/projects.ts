import type { Postgres } from "./index.js";

/** Whether a project with this id belongs to the vault. */
export async function vaultProjectExists(
  db: Postgres,
  input: { projectId: string; spaceId: string; vaultId: string },
): Promise<boolean> {
  const project = await db.pool.query(
    `select id from projects
             where id=$1 and space_id=$2 and vault_id=$3`,
    [input.projectId, input.spaceId, input.vaultId],
  );
  return Boolean(project.rowCount);
}
