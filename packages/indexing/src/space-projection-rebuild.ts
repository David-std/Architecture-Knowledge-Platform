import type { Postgres } from "@akp/postgres";
import { buildEmbeddingIndex } from "./embedding-index.js";
import { rebuildEntityGraph } from "./entity-graph-index.js";
import {
  type KnowledgeUnitDocument,
  writeKnowledgeUnits,
} from "./knowledge-unit-writer.js";
import { vaultEmbeddingProvider } from "./vault-embedding-provider.js";
import {
  assertVaultScope,
  vaultIndexRevisionStatus,
} from "./vault-index-revision.js";

/**
 * The managed Git revision that the documents of a base already hold, from its
 * index marker, or null. A rebuild works on those documents and must announce
 * this one: with the present revision of Git, what was published and still
 * waits for the worker would count as projected and never be.
 */
export async function projectedManagedRevision(
  db: Postgres,
  { spaceId, vaultId }: { spaceId: string; vaultId: string },
): Promise<string | null> {
  const marker = await db.pool.query<{ lexical_revision: string | null }>(
    `select lexical_revision from vault_index_revisions
      where space_id=$1 and vault_id=$2`,
    [spaceId, vaultId],
  );
  return (
    /(?:^|\+)managed:([0-9a-f]{40})\b/u.exec(
      marker.rows[0]?.lexical_revision ?? "",
    )?.[1] ?? null
  );
}

async function compositeRevision(
  db: Postgres,
  spaceId: string,
  vaultId: string,
  managedRevision?: string | null,
): Promise<string> {
  assertVaultScope(vaultId);
  const vault = await db.pool.query<{ current_revision: string }>(
    `
    select current_revision from vaults where space_id=$1 and id=$2
    `,
    [spaceId, vaultId],
  );
  const managed = managedRevision
    ? { current_revision: managedRevision }
    : (
        await db.pool.query<{ current_revision: string }>(
          `
          select current_revision from knowledge_documents
           where space_id=$1 and vault_id=$2 and path like 'managed/%'
             and lifecycle not in ('DELETED_TOMBSTONE','SUPERSEDED','INVALID')
           order by updated_at desc limit 1
          `,
          [spaceId, vaultId],
        )
      ).rows[0];
  const vaultRevision = vault.rows[0]?.current_revision;
  if (!vaultRevision) throw new Error("VAULT_SCOPE_NOT_FOUND");
  return managed?.current_revision
    ? `composite:${vaultRevision}+managed:${managed.current_revision}`
    : vaultRevision;
}

/**
 * Rebuilds every derived retrieval projection for one space from the current
 * document representation.  It intentionally does not change source content
 * or source revisions; importing a vault and Git reconciliation are separate
 * canonical-content operations.
 */
export async function rebuildSpaceProjections(
  db: Postgres,
  spaceId: string,
  vaultId: string,
  managedRevision?: string | null,
  /** How long to compute vectors here; the worker continues the rest. */
  vectorSliceMs?: number,
): Promise<{
  corpusRevision: string;
  unitCount: number;
  documentCount: number;
}> {
  assertVaultScope(vaultId);
  const vectorEnabled = process.env.AKP_VECTOR_ENABLED === "true";
  const vectorWarning = vectorEnabled
    ? "VECTOR_BUILD_PENDING"
    : "VECTOR_DISABLED_PENDING_BENCHMARK";
  const corpusRevision = await compositeRevision(
    db,
    spaceId,
    vaultId,
    managedRevision,
  );
  // Every document of the vault: the shared unit writer decides which ones
  // get units (superseded editions do) and moves the units of the others to
  // their document's lifecycle.
  const documents = await db.pool.query<KnowledgeUnitDocument>(
    `
    select id,path,title,body_cache,lifecycle,trust_tier,frontmatter,
           coalesce(frontmatter->'permissions','{}'::jsonb) permissions
      from knowledge_documents
     where space_id=$1 and vault_id=$2
     order by path
    `,
    [spaceId, vaultId],
  );
  const client = await db.pool.connect();
  let unitCount = 0;
  let documentCount = 0;
  try {
    await client.query("begin");
    // Serialize with incremental passes and vector activation before writing.
    const marker = await client.query<{ lexical_revision: string | null }>(
      `select lexical_revision
         from vault_index_revisions
        where space_id=$1 and vault_id=$2
        for update`,
      [spaceId, vaultId],
    );
    // Knowledge units are revisioned projection snapshots. Keep the previous
    // snapshot in place while the next embedding generation is built: its
    // unit rows are the FK targets for the currently ACTIVE vectors. Search
    // selects only the lexical revision advertised by vault_index_revisions,
    // so retaining older snapshots does not mix them into current results.
    // A rebuild has no publication event, so documents keep the source
    // attribution recorded at the advertised lexical revision unless their
    // frontmatter names an artifact.
    const written = await writeKnowledgeUnits(client, {
      spaceId,
      vaultId,
      corpusRevision,
      documents: documents.rows,
      attributionRevision: marker.rows[0]?.lexical_revision ?? null,
    });
    unitCount = written.unitsWritten;
    documentCount = written.documentsIndexed;
    await client.query(
      "delete from context_packets where space_id=$1 and vault_id=$2",
      [spaceId, vaultId],
    );
    // The marker row is locked above, so the actually ACTIVE generation read
    // here is advertised as stale-but-queryable until its replacement is
    // complete, and a just-finished older build cannot be lost from the new
    // marker.
    const activeGeneration = await client.query<{ corpus_revision: string }>(
      `select corpus_revision
         from embedding_generations
        where space_id=$1 and vault_id=$2 and status='ACTIVE'
        order by activated_at desc nulls last,created_at desc,id desc
        limit 1`,
      [spaceId, vaultId],
    );
    const previousVectorRevision =
      activeGeneration.rows[0]?.corpus_revision ?? null;
    await client.query(
      `
      insert into vault_index_revisions(
        space_id,vault_id,corpus_revision,lexical_revision,vector_revision,
        graph_revision,context_pack_revision,status,warnings
      ) values($1,$2,$3,$3,$4,$3,$3,$5,$6::jsonb)
      on conflict(space_id,vault_id) do update set
        corpus_revision=excluded.corpus_revision,
        lexical_revision=excluded.lexical_revision,
        vector_revision=excluded.vector_revision,
        graph_revision=excluded.graph_revision,
        context_pack_revision=excluded.context_pack_revision,
        status=excluded.status,
        warnings=excluded.warnings,
        updated_at=now()
      `,
      [
        spaceId,
        vaultId,
        corpusRevision,
        previousVectorRevision,
        // Shares the incremental indexer's rule so both projection paths report
        // the same consistency: the served channels are written at this corpus
        // revision above, and a missing vector generation only counts against the
        // index while the deployment actually serves that channel.
        vaultIndexRevisionStatus(corpusRevision, previousVectorRevision, [
          vectorWarning,
        ]),
        JSON.stringify([vectorWarning]),
      ],
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  await rebuildEntityGraph(db, {
    spaceId,
    vaultId,
    graphRevision: corpusRevision,
  });

  let provider: Awaited<ReturnType<typeof vaultEmbeddingProvider>> = null;
  try {
    provider = await vaultEmbeddingProvider(db, vaultId);
  } catch {
    await db.pool.query(
      `update vault_index_revisions
          set warnings='["VECTOR_PROVIDER_CONFIGURATION_INVALID"]'::jsonb,
              status='DEGRADED',updated_at=now()
        where space_id=$1 and vault_id=$2 and corpus_revision=$3`,
      [spaceId, vaultId, corpusRevision],
    );
  }
  if (provider) {
    try {
      await buildEmbeddingIndex(db, {
        spaceId,
        vaultId,
        corpusRevision,
        provider,
        activate: vectorEnabled,
        ...(vectorSliceMs === undefined ? {} : { sliceMs: vectorSliceMs }),
      });
    } catch {
      await db.pool.query(
        `update vault_index_revisions
            set warnings='["VECTOR_BUILD_FAILED"]'::jsonb,status='DEGRADED',
                updated_at=now()
          where space_id=$1 and vault_id=$2 and corpus_revision=$3`,
        [spaceId, vaultId, corpusRevision],
      );
    }
  } else if (vectorEnabled) {
    await db.pool.query(
      `update vault_index_revisions
          set warnings='["VECTOR_PROVIDER_NOT_CONFIGURED"]'::jsonb,
              status='DEGRADED',updated_at=now()
        where space_id=$1 and vault_id=$2 and corpus_revision=$3
          and warnings <> '["VECTOR_PROVIDER_CONFIGURATION_INVALID"]'::jsonb`,
      [spaceId, vaultId, corpusRevision],
    );
  }
  return {
    corpusRevision,
    unitCount,
    documentCount,
  };
}
