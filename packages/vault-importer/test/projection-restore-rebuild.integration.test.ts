import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GitKnowledgeStore } from "@akp/git-store";
import {
  incrementalIndex,
  rebuildManagedRelations,
  rebuildSpaceProjections,
} from "@akp/indexing";
import {
  Postgres,
  addWorkspaceParticipant,
  appendOutboxEvent,
  appendSourceConnectorEvent,
  applyNextSourceConnectorEvent,
  claimWorkspaceWork,
  createWorkspaceSession,
  handoffWorkspaceWork,
  recordSourceClassification,
  recordSourceScreening,
  registerSourceConnector,
} from "@akp/postgres";
import { importVaultReadOnly } from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL;
const AUTHOR = ["Restore rebuild audit", "restore-audit@localhost"] as const;
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/**
 * Durable work state a projection rebuild must never write. Each entry is
 * compared as the full ordered row set of the audited scope.
 */
const WORK_TABLES: Array<{ table: string; where: string }> = [
  {
    table: "knowledge_documents",
    where: "space_id=$1",
  },
  { table: "reviews", where: "space_id=$1" },
  { table: "sources", where: "space_id=$1" },
  {
    table: "source_artifacts",
    where: "source_id in (select id from sources where space_id=$1)",
  },
  { table: "agent_sessions", where: "space_id=$1" },
  {
    table: "workspace_claims",
    where: "session_id in (select id from agent_sessions where space_id=$1)",
  },
  {
    table: "workspace_events",
    where: "session_id in (select id from agent_sessions where space_id=$1)",
  },
  {
    table: "source_connector_registrations",
    where: "space_id=$1",
  },
  {
    table: "source_connector_events",
    where:
      "connector_id in (select id from source_connector_registrations where space_id=$1)",
  },
  {
    table: "source_connector_objects",
    where:
      "connector_id in (select id from source_connector_registrations where space_id=$1)",
  },
  {
    table: "source_connector_checkpoints",
    where:
      "connector_id in (select id from source_connector_registrations where space_id=$1)",
  },
  { table: "source_classifications", where: "space_id=$1" },
  { table: "source_screenings", where: "space_id=$1" },
];

/** Derived projections the runbook rebuilds after a restore. */
const DERIVED_DELETES = [
  "delete from context_packets where vault_id=$1",
  "delete from unit_embeddings where generation_id in (select id from embedding_generations where vault_id=$1)",
  "delete from embedding_generations where vault_id=$1",
  "delete from community_index_revisions where vault_id=$1",
  "delete from knowledge_relations where from_document_id in (select id from knowledge_documents where vault_id=$1) or to_document_id in (select id from knowledge_documents where vault_id=$1)",
  "delete from knowledge_units where vault_id=$1",
  "delete from vault_index_revisions where vault_id=$1",
];

describe("restore and rebuild of derived projections", () => {
  it.skipIf(!databaseUrl)(
    "rebuilds units, attribution, relations, lexical and vector generations from documents, Git and work tables without touching work state",
    async () => {
      if (!databaseUrl) return;
      const environment = {
        NODE_ENV: process.env.NODE_ENV,
        AKP_VECTOR_ENABLED: process.env.AKP_VECTOR_ENABLED,
        AKP_EMBEDDING_PROVIDER: process.env.AKP_EMBEDDING_PROVIDER,
      };
      process.env.NODE_ENV = "test";
      process.env.AKP_VECTOR_ENABLED = "true";
      process.env.AKP_EMBEDDING_PROVIDER = "deterministic-test";
      const db = new Postgres(databaseUrl);
      const vaultRoot = await mkdtemp(
        path.join(tmpdir(), "akp-restore-imported-"),
      );
      const repositoryPath = await mkdtemp(
        path.join(tmpdir(), "akp-restore-managed-"),
      );
      const store = new GitKnowledgeStore(repositoryPath);
      const organizationId = randomUUID();
      const spaceId = randomUUID();
      const managedVaultId = randomUUID();
      const actorA = randomUUID();
      const actorB = randomUUID();
      const extractSource = randomUUID();
      const eventSource = randomUUID();
      const extractArtifact = randomUUID();
      const eventArtifact = randomUUID();
      let importedVaultId = "";
      let revision = "";

      const scalar = async <T>(sql: string, values: unknown[]) =>
        (await db.pool.query<{ value: T }>(sql, values)).rows[0]?.value;

      // Units at the advertised lexical revision: every column except
      // identity, timestamps and the snapshot revision names.
      const units = (vaultId: string) =>
        db.pool
          .query(
            `select d.path,u.unit_key,p.unit_key parent_unit_key,
                    to_jsonb(u) - array['id','created_at','updated_at',
                      'corpus_revision','document_revision','parent_unit_id'] row
               from vault_index_revisions m
               join knowledge_units u
                 on u.vault_id=m.vault_id and u.corpus_revision=m.lexical_revision
               join knowledge_documents d on d.id=u.document_id
               left join knowledge_units p on p.id=u.parent_unit_id
              where m.vault_id=$1
              order by d.path,u.unit_key`,
            [vaultId],
          )
          .then((result) => result.rows);
      const relations = (vaultId: string) =>
        db.pool
          .query(
            `select f.path from_path,t.path to_path,r.relation_type,
                    r.provenance,r.metadata
               from knowledge_relations r
               join knowledge_documents f on f.id=r.from_document_id
               join knowledge_documents t on t.id=r.to_document_id
              where f.vault_id=$1
              order by 1,2,3,4,r.metadata::text`,
            [vaultId],
          )
          .then((result) => result.rows);
      // Vectors of the ACTIVE generation, by the unit they embed.
      const vectors = (vaultId: string) =>
        db.pool
          .query(
            `select d.path,u.unit_key,g.provider,g.model,g.dimensions,
                    g.configuration_hash,g.status,e.input_hash,
                    e.embedding::text embedding
               from embedding_generations g
               join unit_embeddings e on e.generation_id=g.id
               join knowledge_units u on u.id=e.unit_id
               join knowledge_documents d on d.id=u.document_id
              where g.vault_id=$1 and g.status='ACTIVE'
              order by d.path,u.unit_key`,
            [vaultId],
          )
          .then((result) => result.rows);
      const marker = (vaultId: string) =>
        db.pool
          .query(
            `select status,warnings,
                    lexical_revision=corpus_revision lexical_current,
                    vector_revision=corpus_revision vector_current,
                    graph_revision=corpus_revision graph_current
               from vault_index_revisions where vault_id=$1`,
            [vaultId],
          )
          .then((result) => result.rows);
      const communities = (vaultId: string) =>
        db.pool
          .query(
            `select r.scope_id,r.algorithm,r.algorithm_version,r.random_seed,
                    c.ordinal,c.member_count,
                    array_agg(d.path order by d.path) members
               from community_index_revisions r
               join community_index_communities c on c.revision_id=r.id
               join community_index_memberships m
                 on m.revision_id=r.id and m.community_key=c.community_key
               join knowledge_documents d on d.id=m.document_id
              where r.vault_id=$1 and r.status='ACTIVE' and not r.stale
              group by 1,2,3,4,5,6 order by 1,5`,
            [vaultId],
          )
          .then((result) => result.rows);
      const projections = async (vaultId: string) => ({
        units: await units(vaultId),
        relations: await relations(vaultId),
        vectors: await vectors(vaultId),
        marker: await marker(vaultId),
        communities: await communities(vaultId),
      });
      const workState = async () => {
        const digests: Record<string, string> = {};
        for (const { table, where } of WORK_TABLES) {
          const rows = await db.pool.query(
            `select to_jsonb(t) row from ${table} t where ${where} order by to_jsonb(t)::text`,
            [spaceId],
          );
          digests[table] = `${rows.rowCount}:${sha256(
            JSON.stringify(rows.rows.map((row) => row.row)),
          )}`;
        }
        return digests;
      };

      try {
        // Scope, actors and sources.
        await db.pool.query(
          "insert into organizations(id,slug,name) values($1,$2,$3)",
          [organizationId, `rra-${organizationId.slice(0, 8)}`, "Restore"],
        );
        await db.pool.query(
          `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
           values($1,$2,$3,$4,'PRIVATE',$5)`,
          [
            spaceId,
            organizationId,
            `rra-${spaceId.slice(0, 8)}`,
            "Restore",
            repositoryPath,
          ],
        );
        await db.pool.query(
          `insert into vaults(id,space_id,canonical_path,name,read_only,
             current_revision,vault_key,local_path)
           values($1,$2,$3,'Managed restore vault',true,'r0',$4,$3)`,
          [
            managedVaultId,
            spaceId,
            repositoryPath,
            `rra-${managedVaultId.slice(0, 8)}`,
          ],
        );
        await db.pool.query(
          `insert into users(id,email,display_name)
           values($1,$2,'Restore actor A'),($3,$4,'Restore actor B')`,
          [actorA, `${actorA}@example.test`, actorB, `${actorB}@example.test`],
        );
        await db.pool.query(
          `insert into memberships(user_id,space_id,role,path_prefix)
           values($1,$3,'CONTRIBUTOR',null),($2,$3,'CONTRIBUTOR',null)`,
          [actorA, actorB, spaceId],
        );
        for (const [index, [sourceId, artifactId]] of [
          [extractSource, extractArtifact],
          [eventSource, eventArtifact],
        ].entries()) {
          const sha = String(index + 1).repeat(64);
          await db.pool.query(
            `insert into sources(id,space_id,vault_id,title,source_uri,media_type,
               sha256,byte_size,object_key,status,metadata)
             values($1,$2,$3,$4,$5,'application/pdf',$6,10,$7,'ACTIVE','{}'::jsonb)`,
            [
              sourceId,
              spaceId,
              managedVaultId,
              `Source ${index}`,
              `file:///source-${index}.pdf`,
              sha,
              `sha256/${sha}`,
            ],
          );
          await db.pool.query(
            `insert into source_artifacts(id,source_id,kind,object_key,source_hash,
               extractor,extractor_version,quality)
             values($1,$2,'text',$3,$4,'test','1','OK')`,
            [artifactId, sourceId, `artifact-${index}`, sha],
          );
        }

        // An imported vault: a superseded edition, a wikilink, a file that
        // leaves the vault before the second import.
        const files: Record<string, string> = {
          "policies/travel-2024.md":
            "---\nid: TRAVEL-2024\ntitle: Travel 2024\nstatus: superseded\n---\n\n# Travel 2024\n\nHotel limit 120 EUR.\n",
          "policies/travel-2025.md":
            "---\nid: TRAVEL-2025\ntitle: Travel 2025\n---\n\n# Travel 2025\n\nHotel limit 150 EUR. See [[travel-2024]].\n\n| City | Limit |\n| --- | --- |\n| Paris | 150 EUR |\n",
          "notes/removed.md": "# Removed\n\nLeaves the vault.\n",
        };
        for (const [file, content] of Object.entries(files)) {
          await mkdir(path.dirname(path.join(vaultRoot, file)), {
            recursive: true,
          });
          await writeFile(path.join(vaultRoot, file), content, "utf8");
        }
        const vaultKey = `rra-import-${randomUUID().slice(0, 8)}`;
        importedVaultId = (
          await importVaultReadOnly(db, vaultRoot, { spaceId, vaultKey })
        ).vaultId;
        await rm(path.join(vaultRoot, "notes/removed.md"));
        await importVaultReadOnly(db, vaultRoot, { spaceId, vaultKey });

        // A managed vault published through Git and the incremental indexer:
        // a superseding edition, a frontmatter-attributed extract and a note
        // attributed only by the source of its publication.
        revision = await store.ensureRepository(...AUTHOR);
        const publish = async (
          changed: Record<string, string>,
          sourceId?: string,
        ) => {
          const branch = await store.createDraftBranch(
            `rra-${randomUUID().slice(0, 8)}`,
            revision,
          );
          for (const [file, content] of Object.entries(changed))
            await store.writeDraftFile(file, content);
          const draft = await store.commitAll("test: publish", ...AUTHOR);
          revision = await store.mergeDraft(branch, revision, draft, ...AUTHOR);
          const changes = Object.keys(changed).map((file) => ({
            path: file.replace(/^managed\//, ""),
            operation: "CREATE" as const,
          }));
          // The durable record of the publication, as the review route
          // stores it.
          const reviewId = randomUUID();
          await db.pool.query(
            `insert into reviews(id,space_id,vault_id,branch_name,base_commit,
               head_commit,status,author_id,impact_manifest,validation_report,
               merged_commit)
             values($1,$2,$3,$4,$5,$5,'APPROVED',$6,$7::jsonb,'{}'::jsonb,$5)`,
            [
              reviewId,
              spaceId,
              managedVaultId,
              branch,
              revision,
              actorA,
              JSON.stringify({
                proposedChanges: changes,
                ...(sourceId ? { sourceId } : {}),
              }),
            ],
          );
          const eventId = randomUUID();
          await appendOutboxEvent(db, {
            eventId,
            eventType: "CorpusRevisionPublished",
            resourceId: reviewId,
            spaceId,
            vaultId: managedVaultId,
            payload: {
              reviewId,
              revision,
              changedPaths: changes.map((change) => change.path),
              ...(sourceId ? { sourceId } : {}),
            },
          });
          await incrementalIndex(db, store, {
            eventId,
            spaceId,
            vaultId: managedVaultId,
            revision,
            changes,
            ...(sourceId ? { sourceId } : {}),
          });
        };
        await publish({
          "managed/policy-2024.md":
            "---\nid: POLICY-2024\ntitle: Policy 2024\ntype: rule\n---\n\n# Policy 2024\n\nLimit 120 EUR.\n",
          "managed/policy-2025.md":
            '---\nid: POLICY-2025\ntitle: Policy 2025\ntype: rule\nsupersedes:\n  - "POLICY-2024"\n---\n\n# Policy 2025\n\nLimit 150 EUR. See [[policy-2024]].\n',
          "managed/extract.md": `---\nid: EXTRACT-1\ntitle: Contract extract\ntype: source\nsource_artifact_id: ${extractArtifact}\n---\n\n# Contract extract\n\nPayment in 30 days.\n`,
        });
        await publish(
          {
            "managed/meeting-note.md":
              "---\nid: NOTE-1\ntitle: Meeting note\ntype: note\n---\n\n# Meeting note\n\nDelivery confirmed for March.\n",
          },
          eventSource,
        );

        // Work state: a claim handed off between two people, a connector
        // object and a tombstone, and model work withheld by the data
        // boundary.
        const session = await createWorkspaceSession(db, {
          spaceId,
          vaultId: managedVaultId,
          actorId: actorA,
          purpose: "Restore audit",
          contextBudget: 4000,
        });
        await addWorkspaceParticipant(db, {
          sessionId: session.id,
          actorId: actorA,
          userId: actorB,
        });
        const claim = await claimWorkspaceWork(db, {
          sessionId: session.id,
          actorId: actorA,
          workKey: "managed/policy-2025.md",
          leaseSeconds: 600,
        });
        await handoffWorkspaceWork(db, {
          sessionId: session.id,
          actorId: actorA,
          workKey: "managed/policy-2025.md",
          toUserId: actorB,
          fencingToken: claim.fencingToken,
          leaseSeconds: 600,
          handoff: {
            summary: "Check the new limit",
            completed: ["read policy"],
            remaining: ["update the travel FAQ"],
            blockers: [],
            changedResourceRefs: [],
            evidenceRefs: [],
            testOutcomes: [],
            questions: [],
          },
        });
        const connector = await registerSourceConnector(db, {
          spaceId,
          vaultId: managedVaultId,
          connectorKey: "restore-audit",
          sourceSystem: "restore-audit",
          publicKeyPem:
            "-----BEGIN PUBLIC KEY-----\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n-----END PUBLIC KEY-----",
          descriptor: {
            schemaVersion: 1,
            sourceSystem: "restore-audit",
            checkpointModel: "SOURCE_SEQUENCE",
            contentTrust: "UNTRUSTED_EXTERNAL",
          },
        });
        const connectorId = String(connector.id);
        const connectorEvents = [
          { objectId: "ticket-1", operation: "UPSERT" as const },
          { objectId: "ticket-2", operation: "UPSERT" as const },
          { objectId: "ticket-2", operation: "DELETE" as const },
        ];
        for (const [index, event] of connectorEvents.entries()) {
          const content =
            event.operation === "UPSERT" ? `Body of ${event.objectId}` : null;
          await appendSourceConnectorEvent(db, {
            connectorId,
            eventId: randomUUID(),
            sequence: index + 1,
            occurredAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
            operation: event.operation,
            objectId: event.objectId,
            objectType: "ticket",
            sourceVersion: `v${index + 1}`,
            title: content ? event.objectId : null,
            content,
            contentType: content ? "text/plain" : null,
            permissionFidelity: "WORKSPACE_WIDE",
            permissionUncertain: false,
            metadata: {},
            payloadHash: sha256(`${event.objectId}:${index}`),
          });
          await applyNextSourceConnectorEvent(db, { connectorId });
        }
        expect(
          await scalar<string>(
            "select string_agg(object_id||':'||lifecycle,',' order by object_id) value from source_connector_objects where connector_id=$1",
            [connectorId],
          ),
        ).toBe("ticket-1:ACTIVE,ticket-2:DELETED_TOMBSTONE");
        await recordSourceClassification(db, {
          sourceId: eventSource,
          sourceHash: "2".repeat(64),
          spaceId,
          classifierKey: sha256("restore-audit-classifier"),
          profileHash: "c".repeat(64),
          profileRevisionId: null,
          providerKind: "ANTHROPIC",
          model: "hosted-classifier",
          promptVersion: "v1",
          outcome: "WITHHELD",
          labels: [],
          selected: [],
          language: null,
          withheldReason: "SOURCE_LOCAL_ONLY",
        });
        const noteId = await scalar<string>(
          "select id value from knowledge_documents where vault_id=$1 and path='managed/meeting-note.md'",
          [managedVaultId],
        );
        await recordSourceScreening(db, {
          documentId: String(noteId),
          contentHash: "d".repeat(64),
          spaceId,
          screener: {
            providerKind: "ANTHROPIC",
            model: "hosted-screener",
            promptVersion: "v1",
          },
          outcome: "WITHHELD",
          findings: [],
          withheldReason: "SOURCE_LOCAL_ONLY",
        });

        // Reach the state a restored node has after the runbook's rebuild,
        // then record it.
        await rebuildSpaceProjections(db, spaceId, managedVaultId, revision);
        await rebuildSpaceProjections(db, spaceId, importedVaultId);
        const before = {
          managed: await projections(managedVaultId),
          imported: await projections(importedVaultId),
        };
        const workBefore = await workState();
        const note = before.managed.units.find(
          (row) => row.path === "managed/meeting-note.md",
        );
        expect(note?.row).toMatchObject({
          source_ids: [eventSource],
          artifact_id: eventArtifact,
        });
        expect(before.managed.vectors.length).toBeGreaterThan(0);
        expect(before.imported.relations.length).toBeGreaterThan(0);
        expect(before.managed.relations.length).toBeGreaterThan(0);

        // Lose every derived projection of both vaults, then rebuild them
        // the way the runbook does: re-import the read-only vault from its
        // files, rebuild relations and projections from documents and Git.
        for (const vaultId of [managedVaultId, importedVaultId])
          for (const statement of DERIVED_DELETES)
            await db.pool.query(statement, [vaultId]);
        await importVaultReadOnly(db, vaultRoot, { spaceId, vaultKey });
        for (const [vaultId, managedRevision] of [
          [importedVaultId, null],
          [managedVaultId, revision],
        ] as const) {
          await rebuildManagedRelations(db, spaceId, vaultId);
          await rebuildSpaceProjections(db, spaceId, vaultId, managedRevision);
        }

        expect(await projections(managedVaultId)).toEqual(before.managed);
        expect(await projections(importedVaultId)).toEqual(before.imported);
        // The rebuild wrote no durable work state; the re-import of an
        // unchanged vault rewrites its documents with the same content.
        const workAfter = await workState();
        expect({
          ...workAfter,
          knowledge_documents: undefined,
        }).toEqual({ ...workBefore, knowledge_documents: undefined });
        expect(
          await db.pool
            .query(
              `select path,content_hash,lifecycle,current_revision,body_cache
                 from knowledge_documents where space_id=$1 order by path`,
              [spaceId],
            )
            .then((result) => result.rows.length),
        ).toBe(Number(workBefore.knowledge_documents?.split(":")[0]));
      } finally {
        for (const vaultId of [managedVaultId, importedVaultId].filter(
          Boolean,
        )) {
          for (const statement of DERIVED_DELETES)
            await db.pool.query(statement, [vaultId]).catch(() => undefined);
        }
        for (const statement of [
          "delete from source_screenings where space_id=$1",
          "delete from source_classifications where space_id=$1",
          "delete from source_connector_objects where connector_id in (select id from source_connector_registrations where space_id=$1)",
          "delete from source_connector_checkpoints where connector_id in (select id from source_connector_registrations where space_id=$1)",
          "delete from source_connector_events where connector_id in (select id from source_connector_registrations where space_id=$1)",
          "delete from source_connector_registrations where space_id=$1",
          "delete from workspace_events where session_id in (select id from agent_sessions where space_id=$1)",
          "delete from workspace_claims where session_id in (select id from agent_sessions where space_id=$1)",
          "delete from workspace_context_revision_sets where session_id in (select id from agent_sessions where space_id=$1)",
          "delete from workspace_session_participants where session_id in (select id from agent_sessions where space_id=$1)",
          "delete from principals where session_id in (select id from agent_sessions where space_id=$1)",
          "delete from agent_sessions where space_id=$1",
          "delete from event_outbox where space_id=$1",
          "delete from incremental_index_runs where space_id=$1",
          "delete from reviews where space_id=$1",
          "delete from knowledge_versions where document_id in (select id from knowledge_documents where space_id=$1)",
          "delete from knowledge_documents where space_id=$1",
          "delete from source_artifacts where source_id in (select id from sources where space_id=$1)",
          "delete from sources where space_id=$1",
          "delete from vault_import_issues where run_id in (select r.id from vault_import_runs r join vaults v on v.id=r.vault_id where v.space_id=$1)",
          "delete from vault_import_runs where vault_id in (select id from vaults where space_id=$1)",
          "delete from index_revisions where space_id=$1",
          "delete from vaults where space_id=$1",
          "delete from memberships where space_id=$1",
          "delete from spaces where id=$1",
        ])
          await db.pool.query(statement, [spaceId]).catch(() => undefined);
        await db.pool
          .query("delete from principals where user_id=any($1::uuid[])", [
            [actorA, actorB],
          ])
          .catch(() => undefined);
        await db.pool
          .query("delete from users where id=any($1::uuid[])", [
            [actorA, actorB],
          ])
          .catch(() => undefined);
        await db.pool
          .query("delete from organizations where id=$1", [organizationId])
          .catch(() => undefined);
        await db.close();
        await rm(vaultRoot, { recursive: true, force: true });
        await rm(repositoryPath, { recursive: true, force: true });
        for (const [key, value] of Object.entries(environment)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    },
  );
});
