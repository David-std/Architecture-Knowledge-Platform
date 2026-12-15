import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { rebuildSpaceProjections } from "@akp/indexing";
import { Postgres } from "@akp/postgres";
import { importVaultReadOnly } from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL;

interface UnitRow {
  path: string;
  unit_key: string;
  parent_unit_key: string | null;
  lifecycle: string;
  locator: Record<string, unknown>;
  row: Record<string, unknown>;
}

describe("vault import through the one knowledge-unit writer", () => {
  it.skipIf(!databaseUrl)(
    "writes the same unit rows as a full rebuild of the imported vault, with tombstones, superseded editions and path locators",
    async () => {
      if (!databaseUrl) return;
      const previousVectorEnabled = process.env.AKP_VECTOR_ENABLED;
      process.env.AKP_VECTOR_ENABLED = "false";
      const db = new Postgres(databaseUrl);
      const fixtureRoot = await mkdtemp(
        path.join(tmpdir(), "akp-import-unit-parity-"),
      );
      const organizationId = randomUUID();
      const spaceId = randomUUID();
      const vaultKey = `import-unit-parity-${randomUUID().slice(0, 8)}`;
      let vaultId = "";

      // Every persisted column except identity, timestamps and the snapshot
      // revision; the parent is compared by its unit key.
      const unitRows = async (): Promise<UnitRow[]> => {
        const result = await db.pool.query<UnitRow>(
          `
          select d.path,u.unit_key,p.unit_key parent_unit_key,u.lifecycle,
                 u.locator,
                 to_jsonb(u) - array['id','created_at','updated_at',
                   'corpus_revision','parent_unit_id'] row
            from vault_index_revisions m
            join knowledge_units u
              on u.space_id=m.space_id and u.vault_id=m.vault_id
             and u.corpus_revision=m.lexical_revision
            join knowledge_documents d on d.id=u.document_id
            left join knowledge_units p on p.id=u.parent_unit_id
           where m.space_id=$1 and m.vault_id=$2
           order by d.path,u.unit_key
          `,
          [spaceId, vaultId],
        );
        return result.rows;
      };

      try {
        await db.pool.query(
          "insert into organizations(id,slug,name) values($1,$2,$3)",
          [organizationId, `iup-${organizationId.slice(0, 8)}`, "Parity"],
        );
        await db.pool.query(
          `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
           values($1,$2,$3,$4,'PRIVATE',$5)`,
          [
            spaceId,
            organizationId,
            `iup-${spaceId.slice(0, 8)}`,
            "Parity",
            fixtureRoot,
          ],
        );
        const files: Record<string, string> = {
          "policies/travel-2024.md":
            "---\nid: POLICY-2024\ntitle: Travel policy 2024\nstatus: superseded\n---\n\n# Travel policy 2024\n\n## Limits\n\nHotel limit 120 EUR per night.\n\n| City | Limit |\n| --- | --- |\n| Paris | 120 EUR |\n",
          "policies/travel-2025.md":
            "---\nid: POLICY-2025\ntitle: Travel policy 2025\npermissions:\n  knowledge:read:\n    - finance\n---\n\n# Travel policy 2025\n\n## Limits\n\nHotel limit 150 EUR per night.\n\nSee [[travel-2024]].\n",
          "notes/draft.md":
            "---\ntitle: Draft note\nstatus: draft\n---\n\n# Draft note\n\nOpen question about suppliers.\n",
          "notes/retired.md":
            "---\ntitle: Retired note\nstatus: archived\n---\n\n# Retired note\n\nNo longer applies.\n",
          "notes/removed.md":
            "# Removed note\n\nThis file leaves the vault before the second import.\n",
        };
        for (const [file, content] of Object.entries(files)) {
          await mkdir(path.dirname(path.join(fixtureRoot, file)), {
            recursive: true,
          });
          await writeFile(path.join(fixtureRoot, file), content, "utf8");
        }
        const first = await importVaultReadOnly(db, fixtureRoot, {
          spaceId,
          vaultKey,
        });
        vaultId = first.vaultId;
        await rm(path.join(fixtureRoot, "notes/removed.md"));
        await importVaultReadOnly(db, fixtureRoot, { spaceId, vaultKey });

        const imported = await unitRows();
        const byPath = (rows: UnitRow[], file: string) =>
          rows.filter((row) => row.path === file);
        // A superseded edition keeps its units; an archived file and a file
        // removed from the vault have none at the current snapshot.
        expect(
          new Set(
            byPath(imported, "policies/travel-2024.md").map((r) => r.lifecycle),
          ),
        ).toEqual(new Set(["SUPERSEDED"]));
        expect(byPath(imported, "notes/draft.md")[0]?.lifecycle).toBe("DRAFT");
        expect(byPath(imported, "notes/retired.md")).toEqual([]);
        expect(byPath(imported, "notes/removed.md")).toEqual([]);
        // Every unit locator records its file inside the vault, and the
        // permissions of the frontmatter reach the units.
        for (const row of imported) expect(row.locator.path).toBe(row.path);
        expect(
          byPath(imported, "policies/travel-2025.md")[0]?.row,
        ).toMatchObject({
          source_ids: [],
          artifact_id: null,
          permissions: { "knowledge:read": ["finance"] },
        });
        // The units of the removed file follow its tombstone in every
        // revision they were written at.
        const removed = await db.pool.query<{ lifecycle: string }>(
          `select distinct u.lifecycle
             from knowledge_units u
             join knowledge_documents d on d.id=u.document_id
            where d.vault_id=$1 and d.path='notes/removed.md'`,
          [vaultId],
        );
        expect(removed.rows).toEqual([{ lifecycle: "DELETED_TOMBSTONE" }]);

        // A full rebuild writes a new snapshot of the same documents.
        const rebuilt = await rebuildSpaceProjections(db, spaceId, vaultId);
        const full = await unitRows();
        expect(rebuilt.corpusRevision).not.toBe(
          `vault:${vaultId}:${first.revision}`,
        );
        expect(rebuilt.unitCount).toBe(full.length);
        expect(full.length).toBe(imported.length);
        expect(full).toEqual(imported);
      } finally {
        if (vaultId) {
          for (const statement of [
            "delete from knowledge_relations where from_document_id in (select id from knowledge_documents where vault_id=$1) or to_document_id in (select id from knowledge_documents where vault_id=$1)",
            "delete from knowledge_versions where document_id in (select id from knowledge_documents where vault_id=$1)",
            "delete from unit_embeddings where generation_id in (select id from embedding_generations where vault_id=$1)",
            "delete from community_index_memberships where community_id in (select id from community_index_communities where vault_id=$1)",
            "delete from community_index_communities where vault_id=$1",
            "delete from community_index_revisions where vault_id=$1",
            "delete from knowledge_units where vault_id=$1",
            "delete from knowledge_documents where vault_id=$1",
            "delete from vault_import_issues where run_id in (select id from vault_import_runs where vault_id=$1)",
            "delete from vault_import_runs where vault_id=$1",
            "delete from vault_index_revisions where vault_id=$1",
            "delete from embedding_generations where vault_id=$1",
            "delete from vaults where id=$1",
          ])
            await db.pool.query(statement, [vaultId]).catch(() => undefined);
        }
        await db.pool
          .query("delete from index_revisions where space_id=$1", [spaceId])
          .catch(() => undefined);
        await db.pool
          .query("delete from spaces where id=$1", [spaceId])
          .catch(() => undefined);
        await db.pool
          .query("delete from organizations where id=$1", [organizationId])
          .catch(() => undefined);
        await db.close();
        await rm(fixtureRoot, { recursive: true, force: true });
        if (previousVectorEnabled === undefined)
          delete process.env.AKP_VECTOR_ENABLED;
        else process.env.AKP_VECTOR_ENABLED = previousVectorEnabled;
      }
    },
  );
});
