import type { Postgres } from "./index.js";

/** A document's current revision and cached body. */
export interface KnowledgeDocumentBodyRow {
  id: string;
  vault_id: string;
  current_revision: string;
  body_cache: string;
}

/** The current revision and body of the space's documents among `documentIds`. */
export async function readKnowledgeDocumentBodies(
  db: Postgres,
  input: { spaceId: string; documentIds: readonly string[] },
): Promise<KnowledgeDocumentBodyRow[]> {
  const result = await db.pool.query<KnowledgeDocumentBodyRow>(
    `select id,vault_id,current_revision,body_cache
             from knowledge_documents
            where space_id=$1 and id=any($2::uuid[])`,
    [input.spaceId, input.documentIds],
  );
  return result.rows;
}

/** The current revision of the space's documents among `documentIds`. */
export async function readKnowledgeDocumentRevisions(
  db: Postgres,
  input: { spaceId: string; documentIds: readonly string[] },
): Promise<Array<{ id: string; current_revision: string }>> {
  const result = await db.pool.query<{
    id: string;
    current_revision: string;
  }>(
    `select id,current_revision from knowledge_documents
          where space_id=$1 and id=any($2::uuid[])`,
    [input.spaceId, input.documentIds],
  );
  return result.rows;
}
