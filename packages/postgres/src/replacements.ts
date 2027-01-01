import type { Postgres } from "./index.js";

/** The documents in force that replace these, whichever they are. */
export async function readReplacements(
  db: Postgres,
  documentIds: readonly string[],
): Promise<
  Array<{
    replaced: string;
    documentId: string;
    vaultId: string;
    path: string;
    title: string;
  }>
> {
  const { rows } = await db.pool.query<{
    replaced: string;
    documentId: string;
    vaultId: string;
    path: string;
    title: string;
  }>(
    `select r.to_document_id replaced,d.id "documentId",d.vault_id "vaultId",
            d.path,d.title
       from knowledge_relations r
       join knowledge_documents d on d.id=r.from_document_id
      where r.relation_type='supersedes' and d.lifecycle='ACTIVE'
        and r.to_document_id=any($1::uuid[])
      order by d.title`,
    [[...new Set(documentIds)]],
  );
  return rows;
}
