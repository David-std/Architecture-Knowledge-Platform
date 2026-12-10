import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GitKnowledgeStore } from "@akp/git-store";
import { Postgres, appendOutboxEvent } from "@akp/postgres";
import { incrementalIndex } from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL;

describe("document source attribution", () => {
  it.skipIf(!databaseUrl)(
    "links each document of a multi-document pass to the source its artifact names, not to the event's source",
    async () => {
      if (!databaseUrl) return;
      const db = new Postgres(databaseUrl);
      const repositoryPath = await mkdtemp(
        path.join(os.tmpdir(), "akp-source-attribution-"),
      );
      const store = new GitKnowledgeStore(repositoryPath);
      const organizationId = randomUUID();
      const spaceId = randomUUID();
      const vaultId = randomUUID();
      const sources = [randomUUID(), randomUUID(), randomUUID()];
      const artifacts = [randomUUID(), randomUUID()];
      try {
        await db.pool.query(
          `insert into organizations(id,slug,name) values($1,$2,$3)`,
          [organizationId, `sa-${organizationId.slice(0, 8)}`, "Attribution"],
        );
        await db.pool.query(
          `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
           values($1,$2,$3,$4,'PRIVATE',$5)`,
          [
            spaceId,
            organizationId,
            `sa-${spaceId.slice(0, 8)}`,
            "Attribution space",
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
            "Attribution vault",
            `sa-${vaultId.slice(0, 8)}`,
          ],
        );
        for (const [index, sourceId] of sources.entries()) {
          const sha = String(index).repeat(64);
          await db.pool.query(
            `insert into sources(
               id,space_id,vault_id,title,source_uri,media_type,sha256,
               byte_size,object_key,status,metadata
             ) values($1,$2,$3,$4,$5,'image/png',$6,10,$7,'ACTIVE','{}'::jsonb)`,
            [
              sourceId,
              spaceId,
              vaultId,
              `Source ${index}`,
              `file:///source-${index}.png`,
              sha,
              `sha256/${sha}`,
            ],
          );
          await db.pool.query(
            `insert into evidence(space_id,vault_id,source_id,locator,content_hash,review_status)
             values($1,$2,$3,'{"page":1}'::jsonb,$4,'APPROVED')`,
            [spaceId, vaultId, sourceId, sha],
          );
        }
        for (const [index, artifactId] of artifacts.entries()) {
          await db.pool.query(
            `insert into source_artifacts(
               id,source_id,kind,object_key,source_hash,extractor,extractor_version,quality
             ) values($1,$2,'ocr-text',$3,$4,'test','1','OK')`,
            [
              artifactId,
              sources[index],
              `artifact-${index}`,
              String(index).repeat(64),
            ],
          );
        }

        const base = await store.ensureRepository(
          "Attribution",
          "attribution@localhost",
        );
        const branch = await store.createDraftBranch("attribution", base);
        for (const [index, artifactId] of artifacts.entries()) {
          await store.writeDraftFile(
            `managed/extract-${index}.md`,
            `---\nid: SA-${index}\ntitle: Extract ${index}\ntype: source\nsource_artifact_id: ${artifactId}\n---\n\n# Extract ${index}\n\nPage text ${index}.\n`,
          );
        }
        await store.writeDraftFile(
          "managed/note.md",
          "---\nid: SA-NOTE\ntitle: Note\ntype: rule\n---\n\n# Note\n\nWritten by hand.\n",
        );
        const draft = await store.commitAll(
          "test: add extracts",
          "Attribution",
          "attribution@localhost",
        );
        const revision = await store.mergeDraft(
          branch,
          base,
          draft,
          "Attribution",
          "attribution@localhost",
        );
        await db.pool.query(
          "update vaults set current_revision=$1 where id=$2",
          [revision, vaultId],
        );

        // The event belongs to a third source; a catch-up carries all three
        // documents in the same pass.
        const eventId = randomUUID();
        await appendOutboxEvent(db, {
          eventId,
          eventType: "CorpusRevisionPublished",
          resourceId: randomUUID(),
          spaceId,
          vaultId,
          payload: {
            revision,
            sourceId: sources[2],
            changedPaths: ["extract-0.md", "extract-1.md", "note.md"],
          },
        });
        await incrementalIndex(db, store, {
          eventId,
          spaceId,
          vaultId,
          revision,
          sourceId: sources[2],
          changes: [
            { path: "extract-0.md", operation: "CREATE" },
            { path: "extract-1.md", operation: "CREATE" },
            { path: "note.md", operation: "CREATE" },
          ],
        });

        const evidence = await db.pool.query<{
          path: string;
          source_id: string | null;
        }>(
          `select d.path,e.source_id
             from knowledge_documents d
             left join document_evidence de on de.document_id=d.id
             left join evidence e on e.id=de.evidence_id
            where d.vault_id=$1 order by d.path`,
          [vaultId],
        );
        expect(evidence.rows).toEqual([
          { path: "managed/extract-0.md", source_id: sources[0] },
          { path: "managed/extract-1.md", source_id: sources[1] },
          { path: "managed/note.md", source_id: null },
        ]);

        const units = await db.pool.query<{
          path: string;
          source_ids: string[];
        }>(
          `select distinct d.path,u.source_ids
             from knowledge_units u join knowledge_documents d on d.id=u.document_id
            where d.vault_id=$1 order by d.path`,
          [vaultId],
        );
        expect(units.rows).toEqual([
          { path: "managed/extract-0.md", source_ids: [sources[0]] },
          { path: "managed/extract-1.md", source_ids: [sources[1]] },
          { path: "managed/note.md", source_ids: [] },
        ]);
      } finally {
        await db.pool.end();
        await rm(repositoryPath, { recursive: true, force: true });
      }
    },
  );
});
