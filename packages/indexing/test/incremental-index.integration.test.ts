import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GitKnowledgeStore } from "@akp/git-store";
import { Postgres, appendOutboxEvent } from "@akp/postgres";
import { MAX_EMBEDDING_UNIT_CHARACTERS } from "@akp/retrieval";
import {
  incrementalIndex,
  projectedManagedRevision,
  rebuildSpaceProjections,
  reconcileIncrementalIndex,
} from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL;

describe("incremental index event port", () => {
  it.skipIf(!databaseUrl)(
    "indexes changed paths, tombstones removed paths, and deduplicates a redelivery",
    async () => {
      if (!databaseUrl) return;
      const db = new Postgres(databaseUrl);
      const repositoryPath = await mkdtemp(
        path.join(os.tmpdir(), "akp-indexing-"),
      );
      const store = new GitKnowledgeStore(repositoryPath);
      const organizationId = randomUUID();
      const spaceId = randomUUID();
      const vaultId = randomUUID();
      const eventId = randomUUID();
      const tombstoneEventId = randomUUID();
      try {
        await db.pool.query(
          `insert into organizations(id,slug,name) values($1,$2,$3)`,
          [organizationId, `idx-${organizationId.slice(0, 8)}`, "Index test"],
        );
        await db.pool.query(
          `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
           values($1,$2,$3,$4,'PRIVATE',$5)`,
          [
            spaceId,
            organizationId,
            `idx-${spaceId.slice(0, 8)}`,
            "Index test space",
            repositoryPath,
          ],
        );
        await db.pool.query(
          `insert into vaults(
             id,space_id,canonical_path,name,read_only,current_revision,
             vault_key,local_path
           ) values($1,$2,$3,$4,true,$5,$6,$3)`,
          [
            vaultId,
            spaceId,
            repositoryPath,
            "Index test vault",
            "r0",
            `idx-${vaultId.slice(0, 8)}`,
          ],
        );

        const baseRevision = await store.ensureRepository(
          "Index integration",
          "index@localhost",
        );
        const branch = await store.createDraftBranch(
          "index-integration",
          baseRevision,
        );
        await store.writeDraftFile(
          "managed/changed.md",
          "---\nid: IDX-CHANGED\ntitle: Changed\ntype: rule\n---\n\n# Changed\n\nA durable update.\n",
        );
        const draftRevision = await store.commitAll(
          "test: add changed managed document",
          "Index integration",
          "index@localhost",
        );
        const publishedRevision = await store.mergeDraft(
          branch,
          baseRevision,
          draftRevision,
          "Index integration",
          "index@localhost",
        );
        expect(
          await store.showFile(publishedRevision, "managed/changed.md"),
        ).toContain("Changed");
        await db.pool.query(
          "update vaults set current_revision=$1 where id=$2",
          [publishedRevision, vaultId],
        );

        await appendOutboxEvent(db, {
          eventId,
          eventType: "CorpusRevisionPublished",
          resourceId: randomUUID(),
          spaceId,
          vaultId,
          payload: {
            revision: publishedRevision,
            changedPaths: ["changed.md"],
          },
        });
        const first = await incrementalIndex(db, store, {
          eventId,
          spaceId,
          vaultId,
          revision: publishedRevision,
          changes: [{ path: "changed.md", operation: "CREATE" }],
        });
        expect(first.indexedPaths).toEqual(["managed/changed.md"]);
        expect(first.tombstonedPaths).toEqual([]);
        expect(first.corpusRevision).toContain(publishedRevision);
        const indexed = await db.pool.query(
          `select lifecycle,content_hash from knowledge_documents
            where space_id=$1 and vault_id=$2 and path='managed/changed.md'`,
          [spaceId, vaultId],
        );
        expect(indexed.rows[0]?.lifecycle).toBe("ACTIVE");
        const run = await db.pool.query(
          `select status,documents_rebuilt from incremental_index_runs where event_id=$1`,
          [eventId],
        );
        expect(run.rows[0]).toMatchObject({
          status: "COMPLETED",
          documents_rebuilt: 1,
        });

        const generationsBeforeTombstone = await db.pool.query<{
          count: number;
        }>(
          `select count(*)::int count from embedding_generations where vault_id=$1`,
          [vaultId],
        );

        const duplicate = await incrementalIndex(db, store, {
          eventId,
          spaceId,
          vaultId,
          revision: publishedRevision,
          changes: [{ path: "changed.md", operation: "UPDATE" }],
        });
        expect(duplicate.indexedPaths).toEqual([]);
        expect(
          (
            await db.pool.query(
              `select count(*)::int count from incremental_index_runs where event_id=$1`,
              [eventId],
            )
          ).rows[0]?.count,
        ).toBe(1);

        await appendOutboxEvent(db, {
          eventId: tombstoneEventId,
          eventType: "CorpusRevisionPublished",
          resourceId: randomUUID(),
          spaceId,
          vaultId,
          payload: { revision: baseRevision, tombstones: ["changed.md"] },
        });
        const tombstoned = await incrementalIndex(db, store, {
          eventId: tombstoneEventId,
          spaceId,
          vaultId,
          revision: baseRevision,
          changes: [{ path: "changed.md", operation: "UPDATE" }],
        });
        expect(tombstoned.tombstonedPaths).toEqual(["managed/changed.md"]);
        const removed = await db.pool.query(
          `select lifecycle from knowledge_documents
            where space_id=$1 and vault_id=$2 and path='managed/changed.md'`,
          [spaceId, vaultId],
        );
        expect(removed.rows[0]?.lifecycle).toBe("DELETED_TOMBSTONE");
        const generationsAfterTombstone = await db.pool.query<{
          count: number;
        }>(
          `select count(*)::int count from embedding_generations where vault_id=$1`,
          [vaultId],
        );
        expect(generationsAfterTombstone.rows[0]?.count).toBe(
          generationsBeforeTombstone.rows[0]?.count,
        );

        const healthy = await reconcileIncrementalIndex(db, spaceId, vaultId);
        expect(healthy.failed).toBe(0);
        expect(healthy.revisionDrift).toBe(false);
        await db.pool.query(
          `update vault_index_revisions set corpus_revision='drift' where space_id=$1 and vault_id=$2`,
          [spaceId, vaultId],
        );
        const drift = await reconcileIncrementalIndex(db, spaceId, vaultId);
        expect(drift.revisionDrift).toBe(true);
      } finally {
        await db.pool.end();
        await rm(repositoryPath, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!databaseUrl)(
    "preserves document identity when a stable-id managed document is renamed",
    async () => {
      if (!databaseUrl) return;
      const db = new Postgres(databaseUrl);
      const repositoryPath = await mkdtemp(
        path.join(os.tmpdir(), "akp-indexing-rename-"),
      );
      const store = new GitKnowledgeStore(repositoryPath);
      const organizationId = randomUUID();
      const spaceId = randomUUID();
      const vaultId = randomUUID();
      const createEventId = randomUUID();
      const renameEventId = randomUUID();
      try {
        await db.pool.query(
          `insert into organizations(id,slug,name) values($1,$2,$3)`,
          [
            organizationId,
            `idx-rename-${organizationId.slice(0, 8)}`,
            "Rename index test",
          ],
        );
        await db.pool.query(
          `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
           values($1,$2,$3,$4,'PRIVATE',$5)`,
          [
            spaceId,
            organizationId,
            `idx-rename-${spaceId.slice(0, 8)}`,
            "Rename index test space",
            repositoryPath,
          ],
        );
        await db.pool.query(
          `insert into vaults(
             id,space_id,canonical_path,name,read_only,current_revision,
             vault_key,local_path
           ) values($1,$2,$3,$4,true,$5,$6,$3)`,
          [
            vaultId,
            spaceId,
            repositoryPath,
            "Rename index test vault",
            "r0",
            `idx-rename-${vaultId.slice(0, 8)}`,
          ],
        );

        const baseRevision = await store.ensureRepository(
          "Index rename integration",
          "index-rename@localhost",
        );
        const createBranch = await store.createDraftBranch(
          "index-rename-create",
          baseRevision,
        );
        const renameFixture =
          "---\nid: IDX-RENAME\ntitle: Rename me\ntype: rule\n---\n\n# Rename me\n\nStable identity.\n";
        await store.writeDraftFile("managed/original.md", renameFixture);
        const createDraft = await store.commitAll(
          "test: add rename fixture",
          "Index rename integration",
          "index-rename@localhost",
        );
        const createdRevision = await store.mergeDraft(
          createBranch,
          baseRevision,
          createDraft,
          "Index rename integration",
          "index-rename@localhost",
        );
        await db.pool.query(
          "update vaults set current_revision=$1 where id=$2",
          [createdRevision, vaultId],
        );
        await appendOutboxEvent(db, {
          eventId: createEventId,
          eventType: "CorpusRevisionPublished",
          resourceId: randomUUID(),
          spaceId,
          vaultId,
          payload: {
            revision: createdRevision,
            changedPaths: ["original.md"],
          },
        });
        await incrementalIndex(db, store, {
          eventId: createEventId,
          spaceId,
          vaultId,
          revision: createdRevision,
          changes: [{ path: "original.md", operation: "CREATE" }],
        });
        const before = await db.pool.query<{ id: string }>(
          `select id from knowledge_documents
            where space_id=$1 and vault_id=$2 and external_id='IDX-RENAME'`,
          [spaceId, vaultId],
        );
        const documentId = before.rows[0]?.id;
        expect(documentId).toBeDefined();

        const renameBranch = await store.createDraftBranch(
          "index-rename-move",
          createdRevision,
        );
        await store.removeDraftFile("managed/original.md");
        await store.writeDraftFile("managed/renamed.md", renameFixture);
        const renameDraft = await store.commitAll(
          "test: rename managed document",
          "Index rename integration",
          "index-rename@localhost",
        );
        const renamedRevision = await store.mergeDraft(
          renameBranch,
          createdRevision,
          renameDraft,
          "Index rename integration",
          "index-rename@localhost",
        );
        await db.pool.query(
          "update vaults set current_revision=$1 where id=$2",
          [renamedRevision, vaultId],
        );
        await appendOutboxEvent(db, {
          eventId: renameEventId,
          eventType: "CorpusRevisionPublished",
          resourceId: randomUUID(),
          spaceId,
          vaultId,
          payload: {
            revision: renamedRevision,
            changedPaths: ["renamed.md", "original.md"],
            tombstones: ["original.md"],
          },
        });

        const renamed = await incrementalIndex(db, store, {
          eventId: renameEventId,
          spaceId,
          vaultId,
          revision: renamedRevision,
          changes: [
            // Deliberately put DELETE first: rename correctness must not depend
            // on the producer's path ordering.
            { path: "original.md", operation: "DELETE" },
            { path: "renamed.md", operation: "CREATE" },
          ],
        });
        expect(renamed.indexedPaths).toContain("managed/renamed.md");
        expect(renamed.tombstonedPaths).toContain("managed/original.md");

        const after = await db.pool.query<{
          id: string;
          path: string;
          lifecycle: string;
        }>(
          `select id,path,lifecycle from knowledge_documents
            where space_id=$1 and vault_id=$2 and external_id='IDX-RENAME'`,
          [spaceId, vaultId],
        );
        expect(after.rows).toEqual([
          {
            id: documentId,
            path: "managed/renamed.md",
            lifecycle: "ACTIVE",
          },
        ]);
        const oldPath = await db.pool.query(
          `select id from knowledge_documents
            where space_id=$1 and vault_id=$2 and path='managed/original.md'`,
          [spaceId, vaultId],
        );
        expect(oldPath.rowCount).toBe(0);

        const duplicateBranch = await store.createDraftBranch(
          "index-rename-duplicate",
          renamedRevision,
        );
        await store.writeDraftFile(
          "managed/duplicate.md",
          "---\nid: IDX-RENAME\ntitle: Duplicate identity\ntype: rule\n---\n\n# Duplicate identity\n\nThis must be rejected.\n",
        );
        const duplicateDraft = await store.commitAll(
          "test: add duplicate stable id",
          "Index rename integration",
          "index-rename@localhost",
        );
        const duplicateRevision = await store.mergeDraft(
          duplicateBranch,
          renamedRevision,
          duplicateDraft,
          "Index rename integration",
          "index-rename@localhost",
        );
        const duplicateEventId = randomUUID();
        await db.pool.query(
          "update vaults set current_revision=$1 where id=$2",
          [duplicateRevision, vaultId],
        );
        await appendOutboxEvent(db, {
          eventId: duplicateEventId,
          eventType: "CorpusRevisionPublished",
          resourceId: randomUUID(),
          spaceId,
          vaultId,
          payload: {
            revision: duplicateRevision,
            changedPaths: ["duplicate.md"],
          },
        });
        await expect(
          incrementalIndex(db, store, {
            eventId: duplicateEventId,
            spaceId,
            vaultId,
            revision: duplicateRevision,
            changes: [{ path: "duplicate.md", operation: "CREATE" }],
          }),
        ).rejects.toThrow(/VAULT_DOCUMENT_IDENTITY_CONFLICT/);

        const afterConflict = await db.pool.query<{
          id: string;
          path: string;
          lifecycle: string;
        }>(
          `select id,path,lifecycle from knowledge_documents
            where space_id=$1 and vault_id=$2 and external_id='IDX-RENAME'`,
          [spaceId, vaultId],
        );
        expect(afterConflict.rows).toEqual([
          {
            id: documentId,
            path: "managed/renamed.md",
            lifecycle: "ACTIVE",
          },
        ]);
      } finally {
        await db.pool.end();
        await rm(repositoryPath, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!databaseUrl)(
    "materializes table rows, cells and bounded long-text fragments in a fresh projection",
    async () => {
      if (!databaseUrl) return;
      const db = new Postgres(databaseUrl);
      const repositoryPath = await mkdtemp(
        path.join(os.tmpdir(), "akp-indexing-unitization-"),
      );
      const store = new GitKnowledgeStore(repositoryPath);
      const organizationId = randomUUID();
      const spaceId = randomUUID();
      const vaultId = randomUUID();
      const eventId = randomUUID();
      const previousVectorEnabled = process.env.AKP_VECTOR_ENABLED;
      process.env.AKP_VECTOR_ENABLED = "false";
      try {
        await db.pool.query(
          `insert into organizations(id,slug,name) values($1,$2,$3)`,
          [
            organizationId,
            `idx-units-${organizationId.slice(0, 8)}`,
            "Unitization integration",
          ],
        );
        await db.pool.query(
          `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
           values($1,$2,$3,$4,'PRIVATE',$5)`,
          [
            spaceId,
            organizationId,
            `idx-units-${spaceId.slice(0, 8)}`,
            "Unitization integration space",
            repositoryPath,
          ],
        );
        await db.pool.query(
          `insert into vaults(
             id,space_id,canonical_path,name,read_only,current_revision,
             vault_key,local_path
           ) values($1,$2,$3,$4,true,$5,$6,$3)`,
          [
            vaultId,
            spaceId,
            repositoryPath,
            "Unitization integration vault",
            "r0",
            `idx-units-${vaultId.slice(0, 8)}`,
          ],
        );

        const baseRevision = await store.ensureRepository(
          "Unitization integration",
          "unitization@localhost",
        );
        const branchName = await store.createDraftBranch(
          "unitization-integration",
          baseRevision,
        );
        const longText =
          "Bounded retrieval material remains structurally attributable. ".repeat(
            55,
          ) + "The terminal recovery marker is still retrievable.";
        await store.writeDraftFile(
          "managed/structured.md",
          [
            "---",
            "id: IDX-STRUCTURED-UNITIZATION",
            "title: Structured unitization",
            "type: evidence",
            "status: active",
            "---",
            "",
            "# Retrieval evidence",
            "",
            "| Metric | Value |",
            "| --- | --- |",
            "| Accuracy | 97.2% |",
            "| Window | 47 minutes |",
            "",
            longText,
            "",
          ].join("\n"),
        );
        const draftRevision = await store.commitAll(
          "test: add structured unitization fixture",
          "Unitization integration",
          "unitization@localhost",
        );
        const publishedRevision = await store.mergeDraft(
          branchName,
          baseRevision,
          draftRevision,
          "Unitization integration",
          "unitization@localhost",
        );
        await db.pool.query(
          "update vaults set current_revision=$1 where id=$2",
          [publishedRevision, vaultId],
        );
        await appendOutboxEvent(db, {
          eventId,
          eventType: "CorpusRevisionPublished",
          resourceId: randomUUID(),
          spaceId,
          vaultId,
          payload: {
            revision: publishedRevision,
            changedPaths: ["structured.md"],
          },
        });

        const result = await incrementalIndex(db, store, {
          eventId,
          spaceId,
          vaultId,
          revision: publishedRevision,
          changes: [{ path: "structured.md", operation: "CREATE" }],
        });

        const rows = await db.pool.query<{
          unit_type: string;
          body: string;
          container_only: boolean;
          embedding_eligible: boolean;
          locator: Record<string, unknown>;
        }>(
          `select u.unit_type,u.body,u.container_only,u.embedding_eligible,u.locator
             from knowledge_units u
             join knowledge_documents d on d.id=u.document_id
            where u.space_id=$1 and u.vault_id=$2
              and u.corpus_revision=$3
              and d.external_id='IDX-STRUCTURED-UNITIZATION'
            order by u.structural_order,u.id`,
          [spaceId, vaultId, result.corpusRevision],
        );

        const table = rows.rows.find((row) => row.unit_type === "TABLE");
        const tableRows = rows.rows.filter(
          (row) => row.unit_type === "TABLE_ROW",
        );
        const tableCells = rows.rows.filter(
          (row) => row.unit_type === "TABLE_CELL",
        );
        const longContainer = rows.rows.find(
          (row) =>
            row.container_only && row.body.includes("terminal recovery marker"),
        );
        const fragments = rows.rows.filter(
          (row) =>
            row.embedding_eligible && typeof row.locator.fragment === "number",
        );

        expect(table).toMatchObject({
          container_only: true,
          embedding_eligible: false,
        });
        expect(tableRows).toHaveLength(2);
        expect(
          tableRows.map((row) => [row.locator.table, row.locator.row]),
        ).toEqual([
          [1, 1],
          [1, 2],
        ]);
        expect(tableRows.every((row) => row.embedding_eligible)).toBe(true);
        expect(tableCells).toHaveLength(4);
        expect(
          tableCells.every(
            (row) =>
              row.embedding_eligible === false &&
              typeof row.locator.table === "number" &&
              typeof row.locator.row === "number" &&
              typeof row.locator.column === "number",
          ),
        ).toBe(true);
        expect(longContainer).toBeDefined();
        expect(fragments.length).toBeGreaterThan(1);
        expect(
          fragments.some((row) =>
            row.body.includes("terminal recovery marker"),
          ),
        ).toBe(true);
        expect(
          rows.rows
            .filter((row) => row.embedding_eligible)
            .every((row) => row.body.length <= MAX_EMBEDDING_UNIT_CHARACTERS),
        ).toBe(true);
      } finally {
        if (previousVectorEnabled === undefined) {
          delete process.env.AKP_VECTOR_ENABLED;
        } else {
          process.env.AKP_VECTOR_ENABLED = previousVectorEnabled;
        }
        await db.pool.end();
        await rm(repositoryPath, { recursive: true, force: true });
      }
    },
  );
});

/** A base of its own over a new managed repository. */
async function withManagedBase(
  run: (base: {
    db: Postgres;
    store: GitKnowledgeStore;
    scope: { spaceId: string; vaultId: string };
    publish: (path: string, content: string | null) => Promise<string>;
    project: (path: string, revision: string) => Promise<unknown>;
    documents: () => Promise<
      Array<{ path: string; external_id: string; lifecycle: string }>
    >;
  }) => Promise<void>,
): Promise<void> {
  const db = new Postgres(databaseUrl!);
  const repositoryPath = await mkdtemp(path.join(os.tmpdir(), "akp-base-"));
  const store = new GitKnowledgeStore(repositoryPath);
  const organizationId = randomUUID();
  const scope = { spaceId: randomUUID(), vaultId: randomUUID() };
  const author = ["Index integration", "index@localhost"] as const;
  try {
    await db.pool.query(
      "insert into organizations(id,slug,name) values($1,$2,$2)",
      [organizationId, `idx-${organizationId.slice(0, 8)}`],
    );
    await db.pool.query(
      `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
       values($1,$2,$3,$3,'PRIVATE',$4)`,
      [
        scope.spaceId,
        organizationId,
        `idx-${scope.spaceId.slice(0, 8)}`,
        repositoryPath,
      ],
    );
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,read_only,
                          current_revision,vault_key,local_path)
       values($1,$2,$3,$4,true,'r0',$4,$3)`,
      [
        scope.vaultId,
        scope.spaceId,
        repositoryPath,
        `idx-${scope.vaultId.slice(0, 8)}`,
      ],
    );
    await store.ensureRepository(...author);
    await run({
      db,
      store,
      scope,
      publish: async (file, content) => {
        const base = await store.revision();
        const branch = await store.createDraftBranch(randomUUID(), base);
        if (content === null) await store.removeDraftFile(file);
        else await store.writeDraftFile(file, content);
        const head = await store.commitAll(`test: ${file}`, ...author);
        return store.mergeDraft(branch, base, head, ...author);
      },
      project: (file, revision) =>
        incrementalIndex(db, store, {
          ...scope,
          revision,
          changes: [{ path: file }],
        }),
      documents: async () =>
        (
          await db.pool.query<{
            path: string;
            external_id: string;
            lifecycle: string;
          }>(
            `select path,external_id,lifecycle from knowledge_documents
              where vault_id=$1 order by external_id`,
            [scope.vaultId],
          )
        ).rows,
    });
  } finally {
    await db.pool.end();
    await rm(repositoryPath, { recursive: true, force: true });
  }
}

const rule = (id: string, text: string) =>
  `---\nid: ${id}\ntitle: ${id}\ntype: rule\n---\n\n# ${id}\n\n${text}\n`;

describe("publications and what is already in the base", () => {
  it.skipIf(!databaseUrl)(
    "projects a publication that a rebuild overtook",
    () =>
      withManagedBase(async ({ db, scope, publish, project, documents }) => {
        const first = await publish("first.md", rule("RB-1", "Projected."));
        await project("first.md", first);
        const second = await publish("second.md", rule("RB-2", "Waiting."));

        // Someone rebuilds the index before the worker reaches the second.
        const { corpusRevision } = await rebuildSpaceProjections(
          db,
          scope.spaceId,
          scope.vaultId,
          await projectedManagedRevision(db, scope),
        );
        expect(corpusRevision).toContain(first);
        await project("second.md", second);

        expect(await documents()).toMatchObject([
          { path: "managed/first.md", lifecycle: "ACTIVE" },
          { path: "managed/second.md", lifecycle: "ACTIVE" },
        ]);
      }),
  );

  it.skipIf(!databaseUrl)(
    "brings back what an import had marked as removed",
    () =>
      withManagedBase(async (base) => {
        const { db, store, scope, publish, project, documents } = base;
        await project("a.md", await publish("a.md", rule("A", "Approved.")));
        // What importing the folder again did until version 0.5.0.
        await db.pool.query(
          "update knowledge_documents set lifecycle='DELETED_TOMBSTONE' where vault_id=$1",
          [scope.vaultId],
        );
        await db.pool.query(
          `update vault_index_revisions
              set corpus_revision='folder',lexical_revision='folder' where vault_id=$1`,
          [scope.vaultId],
        );
        // An import leaves no revision of Git in the index, so the worker
        // goes over everything published at the next approval.
        const revision = await publish("b.md", rule("B", "Later."));
        const changes = await store.changedPathsBetween(null, revision);
        await incrementalIndex(db, store, { ...scope, revision, changes });
        expect(await documents()).toMatchObject([
          { external_id: "A", lifecycle: "ACTIVE" },
          { external_id: "B", lifecycle: "ACTIVE" },
        ]);
      }),
  );

  it.skipIf(!databaseUrl)(
    "publishes a new document where a removed one was",
    () =>
      withManagedBase(async ({ publish, project, documents }) => {
        await project("note.md", await publish("note.md", rule("OLD", "Old.")));
        await project("note.md", await publish("note.md", null));
        await project("note.md", await publish("note.md", rule("NEW", "New.")));

        const rows = await documents();
        expect(rows).toMatchObject([
          { external_id: "NEW", path: "managed/note.md", lifecycle: "ACTIVE" },
          { external_id: "OLD", lifecycle: "DELETED_TOMBSTONE" },
        ]);
        // The one that was removed comes back where it is published again.
        await project("back.md", await publish("back.md", rule("OLD", "Back")));
        expect(await documents()).toMatchObject([
          { external_id: "NEW", path: "managed/note.md", lifecycle: "ACTIVE" },
          { external_id: "OLD", path: "managed/back.md", lifecycle: "ACTIVE" },
        ]);
      }),
  );

  it.skipIf(!databaseUrl)(
    "lets an approved edition take the place of the imported one",
    () =>
      withManagedBase(async ({ db, scope, publish, project, documents }) => {
        await db.pool.query(
          `insert into knowledge_documents(
             space_id,vault_id,path,external_id,title,type,lifecycle,trust_tier,
             current_revision,body_cache,frontmatter)
           values($1,$2,'notes/imported.md','IMP-1','Imported','rule','ACTIVE',
                  'MACHINE_SUPPORTED','r0','Imported text.','{}')`,
          [scope.spaceId, scope.vaultId],
        );
        const revision = await publish(
          "notes/imported.md",
          rule("IMP-1", "Approved text."),
        );
        await project("notes/imported.md", revision);
        expect(await documents()).toEqual([
          {
            external_id: "IMP-1",
            path: "managed/notes/imported.md",
            lifecycle: "ACTIVE",
          },
        ]);
      }),
  );
});
