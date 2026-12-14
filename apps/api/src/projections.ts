import { createHash } from "node:crypto";
import { documentArtifactGeneratedSections } from "@akp/contracts";
import { realpathSync } from "node:fs";
import path from "node:path";
import type { Postgres } from "@akp/postgres";
import type {
  ManagedChange as IncrementalManagedChange,
  SynchronizeManagedPathsOptions,
} from "@akp/indexing";
import {
  parseKnowledgeUnits,
  tableRowLexicalContextByUnitKey,
} from "@akp/retrieval";
import {
  buildEmbeddingIndex,
  rebuildCommunityIndex,
  rebuildEntityGraph,
  vaultEmbeddingProvider,
  vaultIndexRevisionStatus,
} from "@akp/indexing";
import type { GitKnowledgeStore } from "@akp/git-store";

export type ManagedChange = IncrementalManagedChange;

type SharedIndexingModule = typeof import("@akp/indexing");
let sharedIndexingPromise: Promise<SharedIndexingModule> | undefined;

function sharedIndexing(): Promise<SharedIndexingModule> {
  sharedIndexingPromise ??= import("@akp/indexing");
  return sharedIndexingPromise;
}

interface IndexedDocument {
  id: string;
  path: string;
  vault_id: string;
  external_id: string;
  title: string;
  lifecycle: string;
  trust_tier: string;
  body_cache: string;
  content_hash: string;
  permissions: Record<string, unknown>;
  document_artifact_schema_version: string | null;
}

function assertVaultScope(vaultId: string): void {
  if (!vaultId.trim()) throw new Error("VAULT_SCOPE_REQUIRED");
}

export function repositoryPublicationKey(repositoryPath: string): string {
  const resolved = canonicalLocalPath(repositoryPath);
  return createHash("sha256").update(resolved).digest("hex");
}

function canonicalLocalPath(candidate: string): string {
  let resolved: string;
  try {
    resolved = realpathSync.native(candidate);
  } catch {
    resolved = path.resolve(candidate);
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function pathsOverlap(left: string, right: string): boolean {
  const relativeLeft = path.relative(left, right);
  const relativeRight = path.relative(right, left);
  return (
    relativeLeft === "" ||
    relativeRight === "" ||
    (!relativeLeft.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativeLeft)) ||
    (!relativeRight.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativeRight))
  );
}

/** The managed publication repository must be separate from the read-only
 * canonical vault. Resolve existing symlinks before checking so aliases cannot
 * silently turn a Git publication into a vault write. */
export function assertManagedRepositoryBoundary(
  repositoryPath: string,
  vaultPath = process.env.AKP_VAULT_PATH,
): void {
  if (!vaultPath) return;
  const repository = canonicalLocalPath(repositoryPath);
  const vault = canonicalLocalPath(vaultPath);
  if (pathsOverlap(repository, vault)) {
    throw new Error(
      "MANAGED_REPOSITORY_OVERLAPS_READ_ONLY_VAULT: configure AKP_MANAGED_REPO outside AKP_VAULT_PATH.",
    );
  }
}

export async function compositeRevision(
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
): Promise<{
  corpusRevision: string;
  communityRevision: string;
  communities: number;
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
  const documents = await db.pool.query<IndexedDocument>(
    `
    select id,path,vault_id,external_id,title,lifecycle,trust_tier,body_cache,
           content_hash,coalesce(frontmatter->'permissions','{}'::jsonb) permissions,
           frontmatter->'document_artifact_schema_version' document_artifact_schema_version
      from knowledge_documents
     where space_id=$1 and vault_id=$2
       and lifecycle not in ('ARCHIVED','DELETED_TOMBSTONE','SUPERSEDED','INVALID')
     order by path
    `,
    [spaceId, vaultId],
  );
  const client = await db.pool.connect();
  let unitCount = 0;
  try {
    await client.query("begin");
    // Knowledge units are revisioned projection snapshots. Keep the previous
    // snapshot in place while the next embedding generation is built: its
    // unit rows are the FK targets for the currently ACTIVE vectors. Search
    // selects only the lexical revision advertised by vault_index_revisions,
    // so retaining older snapshots does not mix them into current results.
    for (const document of documents.rows) {
      const units = parseKnowledgeUnits(document.title, document.body_cache, {
        generatedSections: documentArtifactGeneratedSections({
          document_artifact_schema_version:
            document.document_artifact_schema_version ?? undefined,
        }),
      });
      const lexicalContextByUnitKey = tableRowLexicalContextByUnitKey(
        document.title,
        document.body_cache,
      );
      const unitIds = new Map<string, string>();
      for (const unit of units) {
        if (!unit) continue;
        const inserted = await client.query<{ id: string }>(
          `
          insert into knowledge_units(
            document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
            content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
            token_estimate,parent_unit_id,document_revision,permissions,locator,
            structural_order,container_only,embedding_eligible,lexical_context
          ) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'{}',$12,$13,$14,$15::jsonb,$16::jsonb,$17,$18,$19,$20)
          on conflict(document_id,unit_key,corpus_revision) do update set
            space_id=excluded.space_id,vault_id=excluded.vault_id,
            unit_type=excluded.unit_type,heading_path=excluded.heading_path,
            body=excluded.body,content_hash=excluded.content_hash,
            lifecycle=excluded.lifecycle,trust_tier=excluded.trust_tier,
            source_ids=excluded.source_ids,token_estimate=excluded.token_estimate,
            parent_unit_id=excluded.parent_unit_id,
            document_revision=excluded.document_revision,
            permissions=excluded.permissions,locator=excluded.locator,
            structural_order=excluded.structural_order,
            container_only=excluded.container_only,
            embedding_eligible=excluded.embedding_eligible,
            lexical_context=excluded.lexical_context,updated_at=now()
          returning id
          `,
          [
            document.id,
            spaceId,
            vaultId,
            unit.unitKey,
            unit.unitType,
            unit.headingPath,
            unit.body,
            unit.contentHash,
            corpusRevision,
            document.lifecycle,
            document.trust_tier,
            unit.tokenEstimate,
            unit.parentUnitKey
              ? (unitIds.get(unit.parentUnitKey) ?? null)
              : null,
            corpusRevision,
            JSON.stringify(document.permissions ?? {}),
            JSON.stringify(unit.locator),
            unit.structuralOrder,
            unit.containerOnly,
            unit.embeddingEligible,
            lexicalContextByUnitKey.get(unit.unitKey) ?? "",
          ],
        );
        const unitId = inserted.rows[0]?.id;
        if (!unitId) throw new Error(`Could not index unit ${unit.unitKey}.`);
        unitIds.set(unit.unitKey, unitId);
        unitCount += 1;
      }
    }
    await client.query(
      `update knowledge_units u
          set lifecycle=d.lifecycle,updated_at=now()
         from knowledge_documents d
        where u.document_id=d.id and d.space_id=$1 and d.vault_id=$2
          and d.lifecycle in ('ARCHIVED','DELETED_TOMBSTONE','SUPERSEDED','INVALID')`,
      [spaceId, vaultId],
    );
    await client.query(
      "delete from context_packets where space_id=$1 and vault_id=$2",
      [spaceId, vaultId],
    );
    // Serialize marker replacement with vector activation. Once this row is
    // locked, read the actually ACTIVE generation so a rebuild can advertise
    // the previous vectors as stale-but-queryable until its replacement is
    // complete. This also closes the window where a just-finished older build
    // could be lost from the new marker.
    await client.query(
      `select corpus_revision
         from vault_index_revisions
        where space_id=$1 and vault_id=$2
        for update`,
      [spaceId, vaultId],
    );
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
  const communityIndex = await rebuildCommunityIndex(db, {
    spaceId,
    vaultId,
    graphRevision: corpusRevision,
  });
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
    communityRevision: communityIndex.communityRevision,
    communities: communityIndex.communities,
    unitCount,
    documentCount: documents.rowCount ?? documents.rows.length,
  };
}

/** Recreates managed-document edges from canonical Git Markdown/frontmatter. */
export async function rebuildManagedRelations(
  db: Postgres,
  spaceId: string,
  vaultId: string,
): Promise<number> {
  const { rebuildManagedRelations: rebuild } = await sharedIndexing();
  return rebuild(db, spaceId, vaultId);
}

/**
 * Reconciles managed Git changes through the shared incremental indexer.  API
 * callers and workers use the same relation/revision-aware operation.
 */
export async function synchronizeManagedPaths(
  db: Postgres,
  store: GitKnowledgeStore,
  options: SynchronizeManagedPathsOptions,
): Promise<{ indexedPaths: string[]; tombstonedPaths: string[] }> {
  const { incrementalIndex } = await sharedIndexing();
  const result = await incrementalIndex(db, store, options);
  return {
    indexedPaths: result.indexedPaths,
    tombstonedPaths: result.tombstonedPaths,
  };
}
