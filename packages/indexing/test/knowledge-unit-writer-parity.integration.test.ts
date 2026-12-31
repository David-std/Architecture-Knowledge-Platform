import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GitKnowledgeStore } from "@akp/git-store";
import { Postgres, appendOutboxEvent } from "@akp/postgres";
import { incrementalIndex } from "../src/index.js";
import { rebuildSpaceProjections } from "../src/space-projection-rebuild.js";

const databaseUrl = process.env.DATABASE_URL;
const AUTHOR = ["Unit writer parity", "unit-writer@localhost"] as const;

interface UnitRow {
  path: string;
  unit_key: string;
  parent_unit_key: string | null;
  lifecycle: string;
  source_ids: string[];
  artifact_id: string | null;
  row: Record<string, unknown>;
}

describe("one knowledge-unit writer", () => {
  it.skipIf(!databaseUrl)(
    "writes the same unit rows from a full rebuild as from incremental indexing, keeping superseded editions and source attribution",
    async () => {
      if (!databaseUrl) return;
      const db = new Postgres(databaseUrl);
      const repositoryPath = await mkdtemp(
        path.join(os.tmpdir(), "akp-unit-writer-parity-"),
      );
      const store = new GitKnowledgeStore(repositoryPath);
      const organizationId = randomUUID();
      const spaceId = randomUUID();
      const vaultId = randomUUID();
      const extractSource = randomUUID();
      const eventSource = randomUUID();
      const extractArtifact = randomUUID();
      const eventArtifact = randomUUID();
      let revision = "";

      const publish = async (
        files: Record<string, string>,
        sourceId?: string,
      ) => {
        const branch = await store.createDraftBranch(
          `parity-${randomUUID().slice(0, 8)}`,
          revision,
        );
        for (const [file, content] of Object.entries(files))
          await store.writeDraftFile(file, content);
        const draft = await store.commitAll("test: publish", ...AUTHOR);
        revision = await store.mergeDraft(branch, revision, draft, ...AUTHOR);
        const changes = Object.keys(files).map((file) => ({
          path: file.replace(/^managed\//, ""),
          operation: "CREATE" as const,
        }));
        const eventId = randomUUID();
        await appendOutboxEvent(db, {
          eventId,
          eventType: "CorpusRevisionPublished",
          resourceId: randomUUID(),
          spaceId,
          vaultId,
          payload: {
            revision,
            changedPaths: changes.map((change) => change.path),
            ...(sourceId ? { sourceId } : {}),
          },
        });
        await incrementalIndex(db, store, {
          eventId,
          spaceId,
          vaultId,
          revision,
          changes,
          ...(sourceId ? { sourceId } : {}),
        });
      };

      // Every persisted column except identity, timestamps and the snapshot
      // revision; the parent is compared by its unit key.
      const unitRows = async (): Promise<UnitRow[]> => {
        const result = await db.pool.query<UnitRow>(
          `
          select d.path,u.unit_key,p.unit_key parent_unit_key,u.lifecycle,
                 u.source_ids,u.artifact_id,
                 to_jsonb(u) - array['id','created_at','updated_at',
                   'corpus_revision','document_revision','parent_unit_id'] row
            from vault_index_revisions m
            join knowledge_units u
              on u.space_id=m.space_id and u.vault_id=m.vault_id
             and u.corpus_revision=m.lexical_revision
            join knowledge_documents d on d.id=u.document_id
            left join knowledge_units p on p.id=u.parent_unit_id
             and p.corpus_revision=u.corpus_revision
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
          [organizationId, `uwp-${organizationId.slice(0, 8)}`, "Parity"],
        );
        await db.pool.query(
          `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
           values($1,$2,$3,$4,'PRIVATE',$5)`,
          [
            spaceId,
            organizationId,
            `uwp-${spaceId.slice(0, 8)}`,
            "Parity",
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
            "Parity vault",
            `uwp-${vaultId.slice(0, 8)}`,
          ],
        );
        for (const [index, [sourceId, artifactId]] of [
          [extractSource, extractArtifact],
          [eventSource, eventArtifact],
        ].entries()) {
          const sha = String(index + 1).repeat(64);
          await db.pool.query(
            `insert into sources(
               id,space_id,vault_id,title,source_uri,media_type,sha256,
               byte_size,object_key,status,metadata
             ) values($1,$2,$3,$4,$5,'application/pdf',$6,10,$7,'ACTIVE','{}'::jsonb)`,
            [
              sourceId,
              spaceId,
              vaultId,
              `Source ${index}`,
              `file:///source-${index}.pdf`,
              sha,
              `sha256/${sha}`,
            ],
          );
          await db.pool.query(
            `insert into source_artifacts(
               id,source_id,kind,object_key,source_hash,extractor,extractor_version,quality
             ) values($1,$2,'text',$3,$4,'test','1','OK')`,
            [artifactId, sourceId, `artifact-${index}`, sha],
          );
        }
        revision = await store.ensureRepository(...AUTHOR);

        // A batch publication: two editions of one policy (the later one
        // supersedes the earlier) and an extract whose frontmatter names its
        // artifact.
        await publish({
          "managed/policy-2024.md":
            "---\nid: POLICY-2024\ntitle: Travel policy 2024\ntype: rule\n---\n\n# Travel policy 2024\n\n## Limits\n\nHotel limit 120 EUR per night.\n\n| City | Limit |\n| --- | --- |\n| Paris | 120 EUR |\n",
          "managed/policy-2025.md":
            '---\nid: POLICY-2025\ntitle: Travel policy 2025\ntype: rule\nsupersedes:\n  - "POLICY-2024"\npermissions:\n  knowledge:read:\n    - finance\n---\n\n# Travel policy 2025\n\n## Limits\n\nHotel limit 150 EUR per night.\n',
          "managed/extract.md": `---\nid: EXTRACT-1\ntitle: Supplier contract extract\ntype: source\nsource_artifact_id: ${extractArtifact}\n---\n\n# Supplier contract extract\n\nPayment terms are 30 days.\n`,
        });
        // A single-document publication attributed only by its event.
        await publish(
          {
            "managed/meeting-note.md":
              "---\nid: NOTE-1\ntitle: Meeting note\ntype: note\n---\n\n# Meeting note\n\nThe supplier confirmed delivery in March.\n",
          },
          eventSource,
        );

        const incremental = await unitRows();
        const byPath = (rows: UnitRow[], file: string) =>
          rows.filter((row) => row.path === `managed/${file}`);
        expect(
          new Set(
            byPath(incremental, "policy-2024.md").map((r) => r.lifecycle),
          ),
        ).toEqual(new Set(["SUPERSEDED"]));
        expect(byPath(incremental, "extract.md")[0]).toMatchObject({
          source_ids: [extractSource],
          artifact_id: extractArtifact,
        });
        expect(byPath(incremental, "meeting-note.md")[0]).toMatchObject({
          source_ids: [eventSource],
          artifact_id: eventArtifact,
        });

        // The full rebuild writes a new snapshot of the same Git state.
        await db.pool.query(
          "update vaults set current_revision='r1' where id=$1",
          [vaultId],
        );
        const rebuilt = await rebuildSpaceProjections(
          db,
          spaceId,
          vaultId,
          revision,
        );
        expect(rebuilt.corpusRevision).toBe(`composite:r1+managed:${revision}`);
        const full = await unitRows();
        expect(rebuilt.unitCount).toBe(full.length);
        expect(full.length).toBe(incremental.length);
        expect(full).toEqual(incremental);

        // A unit from an earlier way of splitting the text does not survive
        // a rebuild of the same revision beside those that replaced it.
        await db.pool.query(
          `insert into knowledge_units(document_id,space_id,vault_id,unit_key,unit_type,body,content_hash,corpus_revision,lifecycle,trust_tier,embedding_eligible,document_revision,structural_order,permissions,locator)
           select document_id,space_id,vault_id,'leftover','PARAGRAPH','half a sentence',content_hash,corpus_revision,'ACTIVE',trust_tier,true,document_revision,999,permissions,locator
             from knowledge_units where vault_id=$1 and corpus_revision=$2 limit 1`,
          [vaultId, rebuilt.corpusRevision],
        );
        expect(await unitRows()).toHaveLength(full.length + 1);
        await rebuildSpaceProjections(db, spaceId, vaultId, revision);
        expect(await unitRows()).toEqual(full);
      } finally {
        await db.pool.end();
        await rm(repositoryPath, { recursive: true, force: true });
      }
    },
  );
});
