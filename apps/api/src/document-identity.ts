import { parseKnowledgeDocumentMetadata } from "@akp/validation";
import type { GitKnowledgeStore } from "@akp/git-store";
import { managedPathsOfOtherVaults, type Postgres } from "@akp/postgres";

/**
 * The `id` of a document is its identity in a base. The index refuses two
 * documents with the same one and a document that changes its own, and a
 * publication it refuses holds back every later one of the base. So neither
 * may be proposed nor published.
 */
export class DocumentIdentityError extends Error {
  readonly statusCode = 409;
  constructor(
    readonly code: "DOCUMENT_ID_TAKEN" | "DOCUMENT_ID_CHANGED",
    readonly path: string,
  ) {
    super(code);
    this.name = "DocumentIdentityError";
  }
}

const relative = (path: string) => path.replace(/^managed\//iu, "");

/**
 * Bases from before each had its own folder share the root of the repository,
 * and each has its own ids: a file is of the base that last published it, or
 * of the one that has it indexed.
 */
async function ofAnotherBase(
  db: Postgres,
  vaultId: string,
  path: string,
): Promise<boolean> {
  const last = await db.pool.query<{ vault_id: string }>(
    `select r.vault_id::text vault_id
       from reviews r
       join vaults v on v.id=r.vault_id and v.managed_root=''
       cross join lateral jsonb_array_elements(
         coalesce(r.impact_manifest->'proposedChanges','[]'::jsonb)
       ) change
      where r.merged_commit is not null
        and regexp_replace(change->>'path','^managed/','','i')=$2
        and exists(select 1 from vaults own where own.id=$1 and own.managed_root='')
      order by r.decision_at desc nulls last,r.created_at desc
      limit 1`,
    [vaultId, path],
  );
  if (last.rows[0]) return last.rows[0].vault_id !== vaultId;
  const others = await managedPathsOfOtherVaults(db.pool, {
    vaultId,
    paths: [path],
  });
  return others.length > 0;
}

export async function assertDocumentIdentities(
  db: Postgres,
  store: GitKnowledgeStore,
  vaultId: string,
  changes: readonly { path: string; content: string }[],
): Promise<void> {
  const paths = new Set(changes.map(({ path }) => relative(path)));
  const proposed = new Set<string>();
  const revision = await store.revision();
  for (const { path, content } of changes) {
    const id = parseKnowledgeDocumentMetadata(content)?.id;
    const indexed = await db.pool.query<{
      external_id: string | null;
      declared: boolean;
    }>(
      `select external_id,frontmatter ? 'id' declared from knowledge_documents
        where vault_id=$1 and path=$2 and lifecycle<>'DELETED_TOMBSTONE'`,
      [vaultId, `managed/${relative(path)}`],
    );
    const present = indexed.rows[0];
    if (present && (present.declared ? present.external_id !== id : id))
      throw new DocumentIdentityError("DOCUMENT_ID_CHANGED", path);
    if (!id) continue;
    if (proposed.has(id))
      throw new DocumentIdentityError("DOCUMENT_ID_TAKEN", path);
    proposed.add(id);
    for (const other of await store.filesDeclaringId(revision, id)) {
      if (paths.has(relative(other))) continue;
      const text = await store.showFile(revision, other);
      if (
        parseKnowledgeDocumentMetadata(text)?.id === id &&
        !(await ofAnotherBase(db, vaultId, relative(other)))
      )
        throw new DocumentIdentityError("DOCUMENT_ID_TAKEN", path);
    }
  }
}
