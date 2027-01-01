import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GitKnowledgeStore } from "@akp/git-store";
import { Postgres, appendOutboxEvent } from "@akp/postgres";
import { incrementalIndex } from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL;
const AUTHOR = ["Supersession integration", "supersession@localhost"] as const;

const doc = (id: string, title: string, body: string, extra = "") =>
  `---\nid: ${id}\ntitle: ${title}\ntype: rule\n${extra}---\n\n# ${title}\n\n${body}\n`;

describe("supersession derived from canonical relations", () => {
  it.skipIf(!databaseUrl)(
    "supersedes an older edition, restores it when the relation is removed, and accepts superseded_by",
    async () => {
      if (!databaseUrl) return;
      const db = new Postgres(databaseUrl);
      const repositoryPath = await mkdtemp(
        path.join(os.tmpdir(), "akp-supersession-"),
      );
      const store = new GitKnowledgeStore(repositoryPath);
      const organizationId = randomUUID();
      const spaceId = randomUUID();
      const vaultId = randomUUID();
      let revision = "";
      const publish = async (
        files: Record<string, string>,
        changes: { path: string; operation: "CREATE" | "UPDATE" }[],
      ) => {
        const branch = await store.createDraftBranch(
          `supersession-${randomUUID().slice(0, 8)}`,
          revision,
        );
        for (const [file, content] of Object.entries(files))
          await store.writeDraftFile(file, content);
        const draft = await store.commitAll("test: publish", ...AUTHOR);
        revision = await store.mergeDraft(branch, revision, draft, ...AUTHOR);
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
      const lifecycle = async (externalId: string) => {
        const result = await db.pool.query<{
          lifecycle: string;
          unit_lifecycles: string[];
        }>(
          `select d.lifecycle,
                  array(select distinct u.lifecycle from knowledge_units u
                         where u.document_id=d.id) unit_lifecycles
             from knowledge_documents d
            where d.vault_id=$1 and d.external_id=$2`,
          [vaultId, externalId],
        );
        return result.rows[0];
      };
      try {
        await db.pool.query(
          "insert into organizations(id,slug,name) values($1,$2,$3)",
          [organizationId, `sup-${organizationId.slice(0, 8)}`, "Supersession"],
        );
        await db.pool.query(
          `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
           values($1,$2,$3,$4,'PRIVATE',$5)`,
          [
            spaceId,
            organizationId,
            `sup-${spaceId.slice(0, 8)}`,
            "Supersession",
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
            "Supersession vault",
            `sup-${vaultId.slice(0, 8)}`,
          ],
        );
        revision = await store.ensureRepository(...AUTHOR);

        const v1 = doc("TRAVEL-V1", "Travel policy v1", "Hotel limit 120 EUR.");
        const v2 = (extra: string) =>
          doc("TRAVEL-V2", "Travel policy v2", "Hotel limit 150 EUR.", extra);
        await publish(
          {
            "managed/travel-v1.md": v1,
            "managed/travel-v2.md": v2('supersedes:\n  - "TRAVEL-V1"\n'),
          },
          [
            { path: "travel-v1.md", operation: "CREATE" },
            { path: "travel-v2.md", operation: "CREATE" },
          ],
        );
        expect(await lifecycle("TRAVEL-V1")).toEqual({
          lifecycle: "SUPERSEDED",
          unit_lifecycles: ["SUPERSEDED"],
        });
        expect((await lifecycle("TRAVEL-V2"))?.lifecycle).toBe("ACTIVE");

        // A reviewer removes the relation: the older edition is current again
        // and its units return without re-indexing it.
        await publish({ "managed/travel-v2.md": v2("") }, [
          { path: "travel-v2.md", operation: "UPDATE" },
        ]);
        expect(await lifecycle("TRAVEL-V1")).toEqual({
          lifecycle: "ACTIVE",
          unit_lifecycles: ["ACTIVE"],
        });

        // An older edition arriving later names its successor.
        await publish(
          {
            "managed/travel-v0.md": doc(
              "TRAVEL-V0",
              "Travel policy v0",
              "Hotel limit 100 EUR.",
              'superseded_by:\n  - "TRAVEL-V2"\n',
            ),
          },
          [{ path: "travel-v0.md", operation: "CREATE" }],
        );
        expect((await lifecycle("TRAVEL-V0"))?.lifecycle).toBe("SUPERSEDED");
        expect((await lifecycle("TRAVEL-V1"))?.lifecycle).toBe("ACTIVE");
        expect((await lifecycle("TRAVEL-V2"))?.lifecycle).toBe("ACTIVE");

        // Approving that one no longer holds takes it out, and approving that
        // it does again brings it back.
        for (const [status, state] of [
          ["ARCHIVED", "ARCHIVED"],
          ["ACTIVE", "ACTIVE"],
        ] as const) {
          await publish(
            {
              "managed/travel-v1.md": doc(
                "TRAVEL-V1",
                "Travel policy v1",
                "Hotel limit 120 EUR.",
                `status: ${status}\n`,
              ),
            },
            [{ path: "travel-v1.md", operation: "UPDATE" }],
          );
          expect(await lifecycle("TRAVEL-V1")).toEqual({
            lifecycle: state,
            // One that is out has no passages for a search to find.
            unit_lifecycles: state === "ACTIVE" ? ["ACTIVE"] : [],
          });
        }
      } finally {
        await db.pool.end();
        await rm(repositoryPath, { recursive: true, force: true });
      }
    },
  );
});
