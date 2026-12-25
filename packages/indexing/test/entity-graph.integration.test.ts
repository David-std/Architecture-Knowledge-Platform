import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GitKnowledgeStore } from "@akp/git-store";
import {
  Postgres,
  appendOutboxEvent,
  loadKnowledgeEntityNeighborhood,
  readEntityGraphBuilds,
  readEntityGraphNode,
  searchKnowledgeEntityCandidates,
  type KnowledgeRetrievalScope,
} from "@akp/postgres";
import {
  linkQueryEntities,
  queryEntityMatchKeys,
  rankEntityGraphPassages,
} from "@akp/retrieval";
import { incrementalIndex } from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL;
const AUTHOR = ["Entity graph", "entity-graph@localhost"] as const;

const note = (id: string, title: string, frontmatter: string, body: string) =>
  `---\nid: ${id}\ntitle: ${title}\ntype: concept\n${frontmatter}---\n\n# ${title}\n\n${body}\n`;

const list = (field: string, values: string[]) =>
  values.length
    ? `${field}:\n${values.map((value) => `  - ${JSON.stringify(value)}`).join("\n")}\n`
    : "";

describe("entity graph projection and retrieval", () => {
  it.skipIf(!databaseUrl)(
    "projects entities, concepts, definitions and mentions and reads them only within scope",
    async () => {
      if (!databaseUrl) return;
      const db = new Postgres(databaseUrl);
      const repositoryPath = await mkdtemp(
        path.join(os.tmpdir(), "akp-entity-graph-"),
      );
      const store = new GitKnowledgeStore(repositoryPath);
      const organizationId = randomUUID();
      const spaceId = randomUUID();
      const vaultId = randomUUID();
      let revision = "";
      const publish = async (
        files: Record<string, string>,
        operation: "CREATE" | "UPDATE",
      ) => {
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
      const scope = (pathPrefix: string | null): KnowledgeRetrievalScope => {
        const permitted = JSON.stringify([
          { vault_id: vaultId, path_prefix: pathPrefix },
        ]);
        return {
          spaceId,
          vaultIds: [vaultId],
          minimumTrustRank: 0,
          documentScopeJson: permitted,
          rawAuthorizationJson: permitted,
        };
      };
      const publicScope = scope("managed/public");
      const fullScope = scope(null);
      try {
        await db.pool.query(
          "insert into organizations(id,slug,name) values($1,$2,$3)",
          [organizationId, `eg-${organizationId.slice(0, 8)}`, "Graph"],
        );
        await db.pool.query(
          `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
           values($1,$2,$3,$4,'PRIVATE',$5)`,
          [
            spaceId,
            organizationId,
            `eg-${spaceId.slice(0, 8)}`,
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
            `eg-${vaultId.slice(0, 8)}`,
          ],
        );
        revision = await store.ensureRepository(...AUTHOR);
        await publish(
          {
            "public/ledger.md": note(
              "N-LEDGER",
              "Alpha Ledger",
              list("entity_relations", [
                "Alpha Ledger | depends_on | Beta Queue",
                "Beta Queue | uses | Backpressure",
              ]) +
                list("entity_concepts", ["Backpressure"]) +
                list("entity_definitions", [
                  "Backpressure | Backpressure slows producers when consumers lag.",
                ]),
              "The Alpha Ledger writes through the Beta Queue. Backpressure slows producers when consumers lag.",
            ),
            "public/queue.md": note(
              "N-QUEUE",
              "Queue operations",
              "",
              "Backpressure slows producers when consumers lag. The Beta Queue applies it at peak load.",
            ),
            "restricted/vendor.md": note(
              "N-VENDOR",
              "Vendor notes",
              list("entity_relations", [
                "Beta Queue | related_to | Hidden Vendor",
              ]),
              "Hidden Vendor operates the Beta Queue hardware.",
            ),
          },
          "CREATE",
        );

        const builds = await readEntityGraphBuilds(db, {
          spaceId,
          vaultIds: [vaultId],
        });
        expect(builds).toHaveLength(1);
        expect(builds[0]!.built_revision).toBe(builds[0]!.graph_revision);

        const entities = await db.pool.query<{
          entity_key: string;
          node_kind: string;
          definition_quote: string | null;
          definition_unit_id: string | null;
          mention_count: number;
        }>(
          `select entity_key,node_kind,definition_quote,definition_unit_id,
                  mention_count
             from knowledge_entities where vault_id=$1 order by entity_key`,
          [vaultId],
        );
        expect(entities.rows.map((row) => row.entity_key)).toEqual([
          "alpha ledger",
          "backpressure",
          "beta queue",
          "hidden vendor",
        ]);
        const backpressure = entities.rows[1]!;
        expect(backpressure.node_kind).toBe("CONCEPT");
        expect(backpressure.definition_quote).toBe(
          "Backpressure slows producers when consumers lag.",
        );
        expect(backpressure.definition_unit_id).not.toBeNull();
        expect(entities.rows[2]!.node_kind).toBe("ENTITY");
        expect(entities.rows[2]!.mention_count).toBeGreaterThanOrEqual(3);

        // Linking: an entity known only from a restricted document is not a
        // candidate for a caller limited to the public path.
        const hiddenKeys = queryEntityMatchKeys("Who is the hidden vendor?");
        expect(
          await searchKnowledgeEntityCandidates(db, publicScope, {
            matchKeys: hiddenKeys,
            limit: 10,
          }),
        ).toEqual([]);
        expect(
          (
            await searchKnowledgeEntityCandidates(db, fullScope, {
              matchKeys: hiddenKeys,
              limit: 10,
            })
          ).map((row) => row.display_name),
        ).toEqual(["Hidden Vendor"]);

        // Retrieval: the multi-hop neighbourhood of the linked entity never
        // crosses a restricted fact or reaches a restricted passage.
        const query = "What does the Alpha Ledger depend on?";
        const candidates = await searchKnowledgeEntityCandidates(
          db,
          publicScope,
          { matchKeys: queryEntityMatchKeys(query), limit: 50 },
        );
        const linked = linkQueryEntities(
          query,
          candidates.map((row) => ({
            entityId: row.entity_id,
            scopeId: row.vault_id,
            names: [row.display_name, ...row.aliases],
            mentionCount: row.mention_count,
          })),
        );
        expect(linked).toHaveLength(1);
        const neighbourhood = await loadKnowledgeEntityNeighborhood(
          db,
          publicScope,
          {
            seedEntityIds: linked.map((entity) => entity.entityId),
            maxHops: 3,
            maxEntities: 50,
            maxFacts: 50,
            mentionsPerEntity: 20,
          },
        );
        expect(neighbourhood.facts).toHaveLength(2);
        expect(neighbourhood.entityIds).toHaveLength(3);
        const units = await db.pool.query<{ id: string; path: string }>(
          `select u.id,d.path from knowledge_units u
             join knowledge_documents d on d.id=u.document_id
            where u.id=any($1::uuid[])`,
          [neighbourhood.mentions.map((mention) => mention.unit_id)],
        );
        expect(units.rows.length).toBeGreaterThan(0);
        expect(
          units.rows.every((row) => row.path.startsWith("managed/public/")),
        ).toBe(true);
        const ranked = rankEntityGraphPassages({
          seeds: linked,
          facts: neighbourhood.facts.map((fact) => ({
            subjectEntityId: fact.subject_entity_id,
            objectEntityId: fact.object_entity_id,
            scopeId: fact.vault_id,
          })),
          mentions: neighbourhood.mentions.map((mention) => ({
            entityId: mention.entity_id,
            unitId: mention.unit_id,
            documentId: mention.document_id,
            scopeId: mention.vault_id,
          })),
        });
        const pathByUnit = new Map(units.rows.map((row) => [row.id, row.path]));
        expect(
          new Set(ranked.candidates.map((c) => pathByUnit.get(c.unitId))),
        ).toEqual(
          new Set(["managed/public/ledger.md", "managed/public/queue.md"]),
        );

        // Navigation: node detail within scope.
        const betaId = (
          await db.pool.query<{ id: string }>(
            "select id from knowledge_entities where vault_id=$1 and entity_key='beta queue'",
            [vaultId],
          )
        ).rows[0]!.id;
        const publicNode = await readEntityGraphNode(db, publicScope, {
          entityId: betaId,
          neighbourLimit: 20,
          passageLimit: 20,
        });
        expect(publicNode?.node.node_kind).toBe("ENTITY");
        expect(
          publicNode?.neighbours.map((row) => [row.relation, row.display_name]),
        ).toEqual([
          ["depends_on", "Alpha Ledger"],
          ["uses", "Backpressure"],
        ]);
        expect(
          publicNode?.passages.every((row) =>
            row.path.startsWith("managed/public/"),
          ),
        ).toBe(true);
        const fullNode = await readEntityGraphNode(db, fullScope, {
          entityId: betaId,
          neighbourLimit: 20,
          passageLimit: 20,
        });
        expect(fullNode?.neighbours.map((row) => row.display_name)).toContain(
          "Hidden Vendor",
        );
        const hiddenId = (
          await db.pool.query<{ id: string }>(
            "select id from knowledge_entities where vault_id=$1 and entity_key='hidden vendor'",
            [vaultId],
          )
        ).rows[0]!.id;
        expect(
          await readEntityGraphNode(db, publicScope, {
            entityId: hiddenId,
            neighbourLimit: 20,
            passageLimit: 20,
          }),
        ).toBeNull();
        const backpressureId = (
          await db.pool.query<{ id: string }>(
            "select id from knowledge_entities where vault_id=$1 and entity_key='backpressure'",
            [vaultId],
          )
        ).rows[0]!.id;
        const concept = await readEntityGraphNode(db, publicScope, {
          entityId: backpressureId,
          neighbourLimit: 20,
          passageLimit: 20,
        });
        expect(concept?.node.node_kind).toBe("CONCEPT");
        expect(concept?.definition?.quote).toBe(
          "Backpressure slows producers when consumers lag.",
        );
        expect(concept?.definition?.path).toBe("managed/public/ledger.md");

        // Removing the relations in review removes their facts and nodes.
        await publish(
          {
            "restricted/vendor.md": note(
              "N-VENDOR",
              "Vendor notes",
              "",
              "Hidden Vendor operates the Beta Queue hardware.",
            ),
          },
          "UPDATE",
        );
        const after = await db.pool.query<{ entity_key: string }>(
          "select entity_key from knowledge_entities where vault_id=$1 order by entity_key",
          [vaultId],
        );
        expect(after.rows.map((row) => row.entity_key)).toEqual([
          "alpha ledger",
          "backpressure",
          "beta queue",
        ]);
      } finally {
        await db.pool.end();
        await rm(repositoryPath, { recursive: true, force: true });
      }
    },
  );
});
