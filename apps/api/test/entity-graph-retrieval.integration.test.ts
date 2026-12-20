import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GitKnowledgeStore } from "@akp/git-store";
import { incrementalIndex } from "@akp/indexing";
import { Postgres, appendOutboxEvent } from "@akp/postgres";
import { queryKnowledge } from "../src/retrieval/query-knowledge.js";

const databaseUrl = process.env.DATABASE_URL;
const AUTHOR = ["Entity graph", "entity-graph@localhost"] as const;

const note = (id: string, title: string, frontmatter: string, body: string) =>
  `---\nid: ${id}\ntitle: ${title}\ntype: concept\n${frontmatter}---\n\n# ${title}\n\n${body}\n`;
const list = (field: string, values: string[]) =>
  `${field}:\n${values.map((value) => `  - ${JSON.stringify(value)}`).join("\n")}\n`;

describe("entity graph retrieval channel", () => {
  it.skipIf(!databaseUrl)(
    "adds graph-reached passages as a fused list, only when enabled and only within scope",
    async () => {
      if (!databaseUrl) return;
      const db = new Postgres(databaseUrl);
      const repositoryPath = await mkdtemp(
        path.join(os.tmpdir(), "akp-entity-graph-channel-"),
      );
      const store = new GitKnowledgeStore(repositoryPath);
      const organizationId = randomUUID();
      const spaceId = randomUUID();
      const vaultId = randomUUID();
      const previousFlag = process.env.AKP_ENTITY_GRAPH_ENABLED;
      const previousSeed = process.env.AKP_ENTITY_GRAPH_PASSAGE_SEED_WEIGHT;
      try {
        await db.pool.query(
          "insert into organizations(id,slug,name) values($1,$2,$3)",
          [organizationId, `egc-${organizationId.slice(0, 8)}`, "Graph"],
        );
        await db.pool.query(
          `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
           values($1,$2,$3,$4,'PRIVATE',$5)`,
          [
            spaceId,
            organizationId,
            `egc-${spaceId.slice(0, 8)}`,
            "Graph",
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
            "Graph vault",
            `egc-${vaultId.slice(0, 8)}`,
          ],
        );
        let revision = await store.ensureRepository(...AUTHOR);
        const files = {
          "public/ledger.md": note(
            "N-LEDGER",
            "Alpha Ledger",
            list("entity_relations", [
              "Alpha Ledger | depends_on | Beta Queue",
            ]),
            "The Alpha Ledger records every settlement.",
          ),
          "public/queue.md": note(
            "N-QUEUE",
            "Operations notes",
            "",
            "The Beta Queue drains at peak load through three partitions.",
          ),
          "restricted/vendor.md": note(
            "N-VENDOR",
            "Vendor notes",
            list("entity_relations", ["Beta Queue | uses | Gamma Broker"]),
            "Gamma Broker hosts the Beta Queue.",
          ),
        };
        const branch = await store.createDraftBranch(
          `graph-${randomUUID().slice(0, 8)}`,
          revision,
        );
        for (const [file, content] of Object.entries(files))
          await store.writeDraftFile(`managed/${file}`, content);
        const draft = await store.commitAll("test: publish", ...AUTHOR);
        revision = await store.mergeDraft(branch, revision, draft, ...AUTHOR);
        const changes = Object.keys(files).map((file) => ({
          path: file,
          operation: "CREATE" as const,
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
        const paths = new Map(
          (
            await db.pool.query<{ id: string; path: string }>(
              "select id,path from knowledge_documents where vault_id=$1",
              [vaultId],
            )
          ).rows.map((row) => [row.id, row.path]),
        );
        const request = {
          query: "What does the Alpha Ledger depend on?",
          spaceId,
          vaultId,
          vaultIds: [],
          federated: false,
          types: [],
          minimumTrust: "UNVERIFIED" as const,
          mode: "SOURCE_BACKED" as const,
          limit: 20,
        };
        const graphPaths = (
          hits: Awaited<ReturnType<typeof queryKnowledge>>,
        ): string[] =>
          hits
            .filter((hit) =>
              (hit.fusionContributions ?? []).some(
                (contribution) => contribution.channel === "entity-graph",
              ),
            )
            .map((hit) => paths.get(hit.documentId) ?? "")
            .sort();

        delete process.env.AKP_ENTITY_GRAPH_ENABLED;
        const off = await queryKnowledge(db, request, {
          vaultIds: [vaultId],
          channels: ["lexical"],
        });
        expect(graphPaths(off)).toEqual([]);

        const warnings: string[] = [];
        const on = await queryKnowledge(db, request, {
          vaultIds: [vaultId],
          channels: ["lexical"],
          retrievalPolicy: { channels: { ENTITY_GRAPH: { enabled: true } } },
          warningSink: warnings,
        });
        expect(warnings.filter((w) => w.startsWith("ENTITY_GRAPH"))).toEqual(
          [],
        );
        expect(graphPaths(on)).toContain("managed/public/queue.md");
        expect(
          on.some(
            (hit) => paths.get(hit.documentId) === "managed/public/queue.md",
          ),
        ).toBe(true);
        expect(
          off.some(
            (hit) => paths.get(hit.documentId) === "managed/public/queue.md",
          ),
        ).toBe(false);

        // The deployment flag enables it; an explicit knowledge base false wins.
        process.env.AKP_ENTITY_GRAPH_ENABLED = "true";
        const flagged = await queryKnowledge(db, request, {
          vaultIds: [vaultId],
          channels: ["lexical"],
        });
        expect(graphPaths(flagged)).toContain("managed/public/queue.md");
        const vetoed = await queryKnowledge(db, request, {
          vaultIds: [vaultId],
          channels: ["lexical"],
          retrievalPolicy: { channels: { ENTITY_GRAPH: { enabled: false } } },
        });
        expect(graphPaths(vetoed)).toEqual([]);

        // A caller limited to the public path never reaches the restricted
        // document through the graph, while an unrestricted caller does.
        const vendorRequest = { ...request, query: "Beta Queue" };
        const full = await queryKnowledge(db, vendorRequest, {
          vaultIds: [vaultId],
          channels: ["lexical"],
        });
        expect(graphPaths(full)).toContain("managed/restricted/vendor.md");
        const scoped = await queryKnowledge(db, vendorRequest, {
          vaultIds: [vaultId],
          channels: ["lexical"],
          graphScopes: [{ vaultId, pathPrefix: "managed/public" }],
          pathAuthorizer: (documentPath) =>
            documentPath.startsWith("managed/public/"),
        });
        expect(
          scoped.every((hit) =>
            (paths.get(hit.documentId) ?? "").startsWith("managed/public/"),
          ),
        ).toBe(true);
        expect(graphPaths(scoped).length).toBeGreaterThan(0);

        // The question names no entity. Only the entities of the passage it
        // retrieves lead to the queue, and only inside the caller's scope.
        const unnamed = { ...request, query: "records every settlement" };
        process.env.AKP_ENTITY_GRAPH_PASSAGE_SEED_WEIGHT = "0";
        const unseeded = await queryKnowledge(db, unnamed, {
          vaultIds: [vaultId],
          channels: ["lexical"],
        });
        expect(graphPaths(unseeded)).toEqual([]);
        process.env.AKP_ENTITY_GRAPH_PASSAGE_SEED_WEIGHT = "0.5";
        const seeded = await queryKnowledge(db, unnamed, {
          vaultIds: [vaultId],
          channels: ["lexical"],
        });
        expect(graphPaths(seeded)).toContain("managed/public/queue.md");
        expect(graphPaths(seeded)).toContain("managed/restricted/vendor.md");
        const seededScoped = await queryKnowledge(db, unnamed, {
          vaultIds: [vaultId],
          channels: ["lexical"],
          graphScopes: [{ vaultId, pathPrefix: "managed/public" }],
          pathAuthorizer: (documentPath) =>
            documentPath.startsWith("managed/public/"),
        });
        expect(graphPaths(seededScoped)).toContain("managed/public/queue.md");
        expect(graphPaths(seededScoped)).not.toContain(
          "managed/restricted/vendor.md",
        );
      } finally {
        if (previousFlag === undefined)
          delete process.env.AKP_ENTITY_GRAPH_ENABLED;
        else process.env.AKP_ENTITY_GRAPH_ENABLED = previousFlag;
        if (previousSeed === undefined)
          delete process.env.AKP_ENTITY_GRAPH_PASSAGE_SEED_WEIGHT;
        else process.env.AKP_ENTITY_GRAPH_PASSAGE_SEED_WEIGHT = previousSeed;
        await db.pool.end();
        await rm(repositoryPath, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
