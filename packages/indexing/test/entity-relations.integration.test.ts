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
