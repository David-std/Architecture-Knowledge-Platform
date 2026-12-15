import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GitKnowledgeStore } from "@akp/git-store";
import { Postgres, appendOutboxEvent } from "@akp/postgres";
import { incrementalIndex } from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL;
const AUTHOR = ["Entity relations", "entity-relations@localhost"] as const;

const contract = (id: string, supplier: string, relations: string) =>
  `---\nid: ${id}\ntitle: ${supplier}\ntype: source-summary\n${relations}---\n\n# ${supplier}\n\nExit fee.\n`;

describe("edges from approved entity relations", () => {
  it.skipIf(!databaseUrl)(
    "links documents that share a term and drops the edge when the relation is removed",
    async () => {
      if (!databaseUrl) return;
      const db = new Postgres(databaseUrl);
      const repositoryPath = await mkdtemp(
        path.join(os.tmpdir(), "akp-entity-relations-"),
      );
      const store = new GitKnowledgeStore(repositoryPath);
      const organizationId = randomUUID();
      const spaceId = randomUUID();
      const vaultId = randomUUID();
      const term = 'entity_relations:\n  - "%s | has_term | Exit fee: 20%"\n';
      let revision = "";
      const publish = async (
        files: Record<string, string>,
        operation: "CREATE" | "UPDATE",
      ) => {
        const branch = await store.createDraftBranch(
          `relations-${randomUUID().slice(0, 8)}`,
          revision,
        );
        for (const [file, content] of Object.entries(files))
          await store.writeDraftFile(`managed/${file}`, content);
        const draft = await store.commitAll("test: publish", ...AUTHOR);
        revision = await store.mergeDraft(branch, revision, draft, ...AUTHOR);
        const changes = Object.keys(files).map((file) => ({
          path: file,
          operation,
        }));
        const eventId = randomUUID();
        await appendOutboxEvent(db, {
          eventId,
          eventType: "CorpusRevisionPublished",
          resourceId: randomUUID(),
          spaceId,
          vaultId,
          payload: { revision, changedPaths: changes.map((c) => c.path) },
        });
        await incrementalIndex(db, store, {
          eventId,
          spaceId,
          vaultId,
          revision,
          changes,
        });
      };
      const edges = async () =>
        (
          await db.pool.query<{ metadata: { sharedEntities?: string[] } }>(
            `select r.metadata from knowledge_relations r
               join knowledge_documents d on d.id=r.from_document_id
              where d.vault_id=$1 and r.relation_type='related_to'
                and r.provenance='managed-markdown'`,
            [vaultId],
          )
        ).rows.map((row) => row.metadata.sharedEntities);
      try {
        await db.pool.query(
          "insert into organizations(id,slug,name) values($1,$2,$3)",
          [organizationId, `rel-${organizationId.slice(0, 8)}`, "Relations"],
        );
        await db.pool.query(
          `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
           values($1,$2,$3,$4,'PRIVATE',$5)`,
          [
            spaceId,
            organizationId,
            `rel-${spaceId.slice(0, 8)}`,
            "Relations",
            repositoryPath,
          ],
        );
        await db.pool.query(
          `insert into vaults(
             id,space_id,canonical_path,name,read_only,current_revision,
             vault_key,local_path
           ) values($1,$2,$3,$4,true,'r0',$5,$3)`,
          [
            vaultId,
            spaceId,
            repositoryPath,
            "Relations vault",
            `rel-${vaultId.slice(0, 8)}`,
          ],
        );
        revision = await store.ensureRepository(...AUTHOR);
        await publish(
          {
            "a.md": contract(
              "C-A",
              "Nordic Supplies",
              term.replace("%s", "Nordic Supplies"),
            ),
            "b.md": contract(
              "C-B",
              "Harbor Freight",
              term.replace("%s", "Harbor Freight"),
            ),
            "c.md": contract("C-C", "Spring sale", ""),
          },
          "CREATE",
        );
        expect(await edges()).toEqual([["has_term | exit fee: 20%"]]);

        await publish(
          { "b.md": contract("C-B", "Harbor Freight", "") },
          "UPDATE",
        );
        expect(await edges()).toEqual([]);
      } finally {
        await db.pool.end();
        await rm(repositoryPath, { recursive: true, force: true });
      }
    },
  );
});

describe("edges from links between ingested sources", () => {
  it.skipIf(!databaseUrl)(
    "relates sources that link to each other by their original relative paths",
    async () => {
      if (!databaseUrl) return;
      const db = new Postgres(databaseUrl);
      const repositoryPath = await mkdtemp(
        path.join(os.tmpdir(), "akp-entity-relations-"),
      );
      const store = new GitKnowledgeStore(repositoryPath);
      const organizationId = randomUUID();
      const spaceId = randomUUID();
      const vaultId = randomUUID();
      const term = 'entity_relations:\n  - "%s | has_term | Exit fee: 20%"\n';
      let revision = "";
      const publish = async (
        files: Record<string, string>,
        operation: "CREATE" | "UPDATE",
      ) => {
        const branch = await store.createDraftBranch(
          `relations-${randomUUID().slice(0, 8)}`,
          revision,
        );
        for (const [file, content] of Object.entries(files))
          await store.writeDraftFile(`managed/${file}`, content);
        const draft = await store.commitAll("test: publish", ...AUTHOR);
        revision = await store.mergeDraft(branch, revision, draft, ...AUTHOR);
        const changes = Object.keys(files).map((file) => ({
          path: file,
          operation,
        }));
        const eventId = randomUUID();
        await appendOutboxEvent(db, {
          eventId,
          eventType: "CorpusRevisionPublished",
          resourceId: randomUUID(),
          spaceId,
          vaultId,
          payload: { revision, changedPaths: changes.map((c) => c.path) },
        });
        await incrementalIndex(db, store, {
          eventId,
          spaceId,
          vaultId,
          revision,
          changes,
        });
      };
      const edges = async () =>
        (
          await db.pool.query<{ metadata: { sharedEntities?: string[] } }>(
            `select r.metadata from knowledge_relations r
               join knowledge_documents d on d.id=r.from_document_id
              where d.vault_id=$1 and r.relation_type='related_to'
                and r.provenance='managed-markdown'`,
            [vaultId],
          )
        ).rows.map((row) => row.metadata.sharedEntities);
      try {
        await db.pool.query(
          "insert into organizations(id,slug,name) values($1,$2,$3)",
          [organizationId, `rel-${organizationId.slice(0, 8)}`, "Relations"],
        );
        await db.pool.query(
          `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
           values($1,$2,$3,$4,'PRIVATE',$5)`,
          [
            spaceId,
            organizationId,
            `rel-${spaceId.slice(0, 8)}`,
            "Relations",
            repositoryPath,
          ],
        );
        await db.pool.query(
          `insert into vaults(
             id,space_id,canonical_path,name,read_only,current_revision,
             vault_key,local_path
           ) values($1,$2,$3,$4,true,'r0',$5,$3)`,
          [
            vaultId,
            spaceId,
            repositoryPath,
            "Relations vault",
            `rel-${vaultId.slice(0, 8)}`,
          ],
        );
        const ingested = randomUUID();
        const linked = randomUUID();
        for (const [id, uri] of [
          [ingested, "C:\\uploads\\docs\\guides\\setup.md"],
          [linked, "C:\\uploads\\docs\\adr\\0007-storage.md"],
        ] as const) {
          await db.pool.query(
            `insert into sources(id,space_id,vault_id,source_uri,sha256,byte_size,object_key)
             values($1,$2,$3,$4,$5,1,$6)`,
            [
              id,
              spaceId,
              vaultId,
              uri,
              id.replace(/-/g, "").padEnd(64, "0"),
              `objects/${id}`,
            ],
          );
        }
        const note = (sourceId: string, title: string, body: string) =>
          `---\nid: ${title}\ntitle: ${title}\ntype: source-summary\nsource_id: ${sourceId}\n---\n\n# ${title}\n\n${body}\n`;
        revision = await store.ensureRepository(...AUTHOR);
        await publish(
          {
            "10-sources/ingested/source-a.md": note(
              ingested,
              "Setup",
              "Storage follows [the storage decision](../adr/0007-storage.md#context), see also [the site](https://example.com/a.md).",
            ),
            "10-sources/ingested/source-b.md": note(
              linked,
              "Storage decision",
              "Objects live in one bucket.",
            ),
          },
          "CREATE",
        );
        const related = await db.pool.query<{
          from_path: string;
          to_path: string;
        }>(
          `select f.path as from_path, t.path as to_path
             from knowledge_relations r
             join knowledge_documents f on f.id=r.from_document_id
             join knowledge_documents t on t.id=r.to_document_id
            where f.vault_id=$1 and r.relation_type='related_to'`,
          [vaultId],
        );
        expect(related.rows).toEqual([
          {
            from_path: "managed/10-sources/ingested/source-a.md",
            to_path: "managed/10-sources/ingested/source-b.md",
          },
        ]);
      } finally {
        await db.pool.end();
        await rm(repositoryPath, { recursive: true, force: true });
      }
    },
  );
});
