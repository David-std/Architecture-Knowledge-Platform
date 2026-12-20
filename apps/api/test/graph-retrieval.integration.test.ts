import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EpistemicGraphRelation, GraphPathProvenance } from "@akp/contracts";
import {
  Postgres,
  PostgresFederatedGraphStore,
  rebuildLegacyEpistemicGraphProjection,
} from "@akp/postgres";
import { rebuildCommunityIndex } from "@akp/indexing";
import { planQuery } from "@akp/retrieval";
import { queryKnowledge } from "@akp/retrieval-engine";

const databaseUrl = process.env.DATABASE_URL;

interface GraphFixture {
  organizationId: string;
  spaceId: string;
  vaultId: string;
  foreignVaultId: string;
  corpusRevision: string;
  documents: Record<string, string>;
}

function graphFixture(): GraphFixture {
  return {
    organizationId: randomUUID(),
    spaceId: randomUUID(),
    vaultId: randomUUID(),
    foreignVaultId: randomUUID(),
    corpusRevision: `graph-integration-${randomUUID()}`,
    documents: {
      A: randomUUID(),
      B: randomUUID(),
      C: randomUUID(),
      D: randomUUID(),
      E: randomUUID(),
      S: randomUUID(),
      T: randomUUID(),
      X: randomUUID(),
      Y: randomUUID(),
    },
  };
}

async function seedGraph(db: Postgres, fixture: GraphFixture): Promise<void> {
  await db.pool.query(
    `insert into organizations(id,slug,name)
     values($1,$2,'Graph retrieval integration')`,
    [
      fixture.organizationId,
      `graph-integration-${fixture.organizationId.slice(0, 8)}`,
    ],
  );
  await db.pool.query(
    `insert into spaces(
       id,organization_id,slug,name,visibility,knowledge_repo_path
     ) values($1,$2,$3,'Graph retrieval space','PRIVATE',$4)`,
    [
      fixture.spaceId,
      fixture.organizationId,
      `graph-integration-${fixture.spaceId.slice(0, 8)}`,
      `C:/akp/graph-retrieval/${fixture.spaceId}`,
    ],
  );

  for (const [index, vaultId] of [
    fixture.vaultId,
    fixture.foreignVaultId,
  ].entries()) {
    await db.pool.query(
      `insert into vaults(
         id,space_id,canonical_path,name,read_only,current_revision,
         vault_key,local_path,visibility,enabled
       ) values($1,$2,$3,$4,true,$5,$6,$3,'PRIVATE',true)`,
      [
        vaultId,
        fixture.spaceId,
        `C:/akp/graph-retrieval/${vaultId}`,
        `Graph retrieval vault ${index + 1}`,
        fixture.corpusRevision,
        `graph-integration-${vaultId.slice(0, 8)}`,
      ],
    );
    await db.pool.query(
      `insert into vault_index_revisions(
         space_id,vault_id,corpus_revision,lexical_revision,vector_revision,
         graph_revision,context_pack_revision,status,warnings
       ) values($1,$2,$3,$3,$3,$3,$3,'CONSISTENT','[]'::jsonb)`,
      [fixture.spaceId, vaultId, fixture.corpusRevision],
    );
  }

  const documentMetadata: Array<{
    key: string;
    vaultId: string;
    path: string;
  }> = [
    { key: "A", vaultId: fixture.vaultId, path: "allowed/a.md" },
    { key: "B", vaultId: fixture.vaultId, path: "allowed/b.md" },
    { key: "C", vaultId: fixture.vaultId, path: "allowed/c.md" },
    { key: "D", vaultId: fixture.vaultId, path: "allowed/d.md" },
    { key: "E", vaultId: fixture.vaultId, path: "allowed/e.md" },
    { key: "S", vaultId: fixture.vaultId, path: "private/s.md" },
    { key: "T", vaultId: fixture.vaultId, path: "allowed/t.md" },
    { key: "X", vaultId: fixture.foreignVaultId, path: "allowed/x.md" },
    { key: "Y", vaultId: fixture.foreignVaultId, path: "allowed/y.md" },
  ];
  for (const document of documentMetadata) {
    const externalId = `GRAPH-${document.key}`;
    const body = `Graph integration node ${externalId}`;
    const contentHash = createHash("sha256").update(body).digest("hex");
    await db.pool.query(
      `insert into knowledge_documents(
         id,space_id,vault_id,path,external_id,title,type,lifecycle,
         trust_tier,current_revision,body_cache,frontmatter,aliases,layer,
         content_hash,token_estimate,raw_links
       ) values($1,$2,$3,$4,$5,$6,'concept','ACTIVE','HUMAN_REVIEWED',
                $7,$8,$9::jsonb,'{}','concept',$10,$11,'[]'::jsonb)`,
      [
        fixture.documents[document.key],
        fixture.spaceId,
        document.vaultId,
        document.path,
        externalId,
        `Graph node ${document.key}`,
        fixture.corpusRevision,
        body,
        JSON.stringify({ id: externalId, title: `Graph node ${document.key}` }),
        contentHash,
        body.split(/\s+/u).length,
      ],
    );
  }

  const relations: Array<[string, string, string, number]> = [
    ["A", "B", "requires", 1],
    ["B", "C", "validated_by", 1],
    ["C", "D", "requires", 1],
    ["C", "A", "related_to", 1],
    ["A", "E", "requires", 0.1],
    ["E", "D", "supports", 1],
    ["A", "S", "requires", 1],
    ["S", "T", "requires", 1],
    ["A", "X", "requires", 1],
    ["X", "Y", "requires", 1],
  ];
  for (const [from, to, relationType, weight] of relations) {
    await db.pool.query(
      `insert into knowledge_relations(
         space_id,from_document_id,to_document_id,relation_type,weight,provenance
       ) values($1,$2,$3,$4,$5,'graph-retrieval-integration')`,
      [
        fixture.spaceId,
        fixture.documents[from],
        fixture.documents[to],
        relationType,
        weight,
      ],
    );
  }

  await rebuildCommunityIndex(db, {
    spaceId: fixture.spaceId,
    vaultId: fixture.vaultId,
    graphRevision: fixture.corpusRevision,
    resolution: 0.5,
    randomSeed: 7,
  });
  await rebuildCommunityIndex(db, {
    spaceId: fixture.spaceId,
    vaultId: fixture.foreignVaultId,
    graphRevision: fixture.corpusRevision,
    resolution: 0.5,
    randomSeed: 7,
  });
  const controlledRevisionId = randomUUID();
  await db.pool.query(
    `insert into community_index_revisions(
       id,space_id,vault_id,scope_id,community_revision,graph_revision,
       algorithm,algorithm_version,objective,resolution,random_seed,quality,
       hierarchy,lifecycle,status,stale,activated_at,error
     ) values(
       $1,$2,$3,'boundary-probe',$4,$5,
       'TEST_CONTROLLED','1','CPM',1,7,1,
       '{}'::jsonb,'DERIVED_INDEX','ACTIVE',false,now(),null
     )`,
    [
      controlledRevisionId,
      fixture.spaceId,
      fixture.vaultId,
      `${fixture.corpusRevision}:boundary-probe`,
      fixture.corpusRevision,
    ],
  );
  await db.pool.query(
    `insert into community_index_communities(
       revision_id,community_key,ordinal,member_count,summary,
       summary_lifecycle,citable,support_set,hierarchy
     ) values(
       $1,'boundary-probe',0,3,
       'Controlled non-citable community for boundary verification.',
       'DERIVED_INDEX',false,$2::jsonb,'{}'::jsonb
     )`,
    [
      controlledRevisionId,
      JSON.stringify({
        documentIds: [
          fixture.documents.A,
          fixture.documents.B,
          fixture.documents.S,
        ],
        relationKeys: [],
      }),
    ],
  );
  for (const documentId of [
    fixture.documents.A,
    fixture.documents.B,
    fixture.documents.S,
  ]) {
    await db.pool.query(
      `insert into community_index_memberships(
         revision_id,document_id,community_key,hierarchy
       ) values($1,$2,'boundary-probe','{}'::jsonb)`,
      [controlledRevisionId, documentId],
    );
  }
}

async function cleanupGraph(
  db: Postgres,
  fixture: GraphFixture,
): Promise<void> {
  const vaultIds = [fixture.vaultId, fixture.foreignVaultId];
  // Remove the legacy fixture first so a later derived-state cleanup failure
  // cannot leak the deliberate cross-vault A -> X isolation edge into
  // repository-wide runtime verification.
  await db.pool.query("delete from knowledge_relations where space_id=$1", [
    fixture.spaceId,
  ]);
  await db.pool.query(
    "delete from community_index_revisions where space_id=$1",
    [fixture.spaceId],
  );
  await db.pool.query("delete from knowledge_documents where space_id=$1", [
    fixture.spaceId,
  ]);
  // GraphRevision* events are append-only audit evidence. They deliberately
  // retain organization/space/vault foreign keys, so this fixture must not
  // mutate the outbox or delete those registry rows. The CI database is
  // disposable; remove only mutable source data and derived graph state.
  await db.pool.query(
    "delete from federated_graph_projection_revisions where space_id=$1",
    [fixture.spaceId],
  );
  await db.pool.query("delete from federated_graph_edges where space_id=$1", [
    fixture.spaceId,
  ]);
  await db.pool.query(
    "delete from federated_graph_relationship_assertions where space_id=$1",
    [fixture.spaceId],
  );
  await db.pool.query("delete from federated_graph_nodes where space_id=$1", [
    fixture.spaceId,
  ]);
  await db.pool.query(
    "delete from vault_index_revisions where vault_id=any($1::uuid[])",
    [vaultIds],
  );
}

function searchRequest(fixture: GraphFixture) {
  return {
    query: "GRAPH-A",
    spaceId: fixture.spaceId,
    vaultId: fixture.vaultId,
    vaultIds: [],
    federated: false,
    types: [],
    minimumTrust: "MACHINE_SUPPORTED" as const,
    mode: "SOURCE_BACKED" as const,
    limit: 20,
  };
}

describe("recursive graph retrieval PostgreSQL integration", () => {
  it.skipIf(!databaseUrl)(
    "enforces hops, relation policy, cycle/vault/path scope, and provenance",
    async () => {
      if (!databaseUrl) return;
      const fixture = graphFixture();
      const db = new Postgres(databaseUrl);
      try {
        await seedGraph(db, fixture);

        // Access-boundary regression: same alias in two vaults must never escape the
        // explicitly authorized vault during exact/alias retrieval.
        await db.pool.query(
          "update knowledge_documents set aliases=array['shared-boundary-alias'] where id=any($1::uuid[])",
          [[fixture.documents.A, fixture.documents.X]],
        );
        const aliasScoped = await queryKnowledge(
          db,
          { ...searchRequest(fixture), query: "shared-boundary-alias" },
          {
            vaultIds: [fixture.vaultId],
            channels: ["exact"],
          },
        );
        expect(aliasScoped.map((hit) => hit.documentId)).toContain(
          fixture.documents.A,
        );
        expect(aliasScoped.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.X,
        );

        const threeHop = await queryKnowledge(db, searchRequest(fixture), {
          vaultIds: [fixture.vaultId],
          channels: ["exact", "graph"],
          plan: planQuery("GRAPH-A", "IMPACT_ANALYSIS", {
            graphConsistent: true,
          }),
          graphPolicy: { directionPolicy: "outgoing" },
          graphScopes: [{ vaultId: fixture.vaultId, pathPrefix: null }],
        });
        const threeHopD = threeHop.find(
          (hit) => hit.documentId === fixture.documents.D,
        );
        expect(
          threeHop.find((hit) => hit.documentId === fixture.documents.B)
            ?.graphProvenance?.[0]?.graphScore,
        ).toBeCloseTo(0.5);
        expect(
          threeHop.find((hit) => hit.documentId === fixture.documents.C)
            ?.graphProvenance?.[0]?.graphScore,
        ).toBeCloseTo(0.25);
        expect(threeHopD).toBeDefined();
        expect(threeHopD?.reasons).toContain("graph:bounded-path");
        expect(threeHopD?.graphProvenance?.[0]).toMatchObject({
          channel: "graph",
          seedDocumentId: fixture.documents.A,
          targetDocumentId: fixture.documents.D,
          hops: 3,
        });
        expect(
          GraphPathProvenance.safeParse(threeHopD?.graphProvenance?.[0])
            .success,
        ).toBe(true);
        expect(
          threeHopD?.graphProvenance?.[0]?.path.map((node) => node.document),
        ).toEqual(["GRAPH-A", "GRAPH-B", "GRAPH-C", "GRAPH-D"]);
        expect(threeHopD?.graphProvenance?.[0]?.path).toEqual([
          expect.objectContaining({
            documentId: fixture.documents.A,
            relation: "requires",
            direction: "outgoing",
          }),
          expect.objectContaining({
            documentId: fixture.documents.B,
            relation: "validated_by",
            direction: "outgoing",
          }),
          expect.objectContaining({
            documentId: fixture.documents.C,
            relation: "requires",
            direction: "outgoing",
          }),
          expect.objectContaining({ documentId: fixture.documents.D }),
        ]);
        expect(threeHopD?.graphProvenance?.[0]?.graphScore).toBeCloseTo(0.125);
        expect(threeHopD?.graphProvenance).toHaveLength(2);
        expect(
          threeHop.some((hit) =>
            (hit.fusionContributions ?? []).some(
              (contribution) => contribution.channel === "graph-ppr",
            ),
          ),
        ).toBe(false);

        const associative = await queryKnowledge(db, searchRequest(fixture), {
          vaultIds: [fixture.vaultId],
          channels: ["exact", "graph"],
          plan: planQuery("GRAPH-A", "IMPACT_ANALYSIS", {
            graphConsistent: true,
          }),
          graphPolicy: { maxHops: 3, directionPolicy: "outgoing" },
          graphScopes: [{ vaultId: fixture.vaultId, pathPrefix: "allowed" }],
          retrievalPolicy: {
            graphMode: "ASSOCIATIVE",
            channels: {
              GRAPH_PPR: { enabled: true, weight: 1.1 },
            },
          },
          pprPolicy: {
            restartProbability: 0.2,
            maxIterations: 100,
            maxNodes: 100,
            minimumScore: 0,
            perScopeCap: 20,
          },
        });
        const pprHits = associative.filter((hit) =>
          (hit.fusionContributions ?? []).some(
            (contribution) => contribution.channel === "graph-ppr",
          ),
        );
        expect(pprHits.length).toBeGreaterThan(0);
        expect(
          pprHits.every((hit) => (hit.graphProvenance?.length ?? 0) > 0),
        ).toBe(true);
        expect(pprHits.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.S,
        );
        expect(pprHits.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.T,
        );
        expect(pprHits.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.X,
        );
        expect(pprHits.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.Y,
        );
        for (const hit of pprHits) {
          const contribution = hit.fusionContributions?.find(
            (item) => item.channel === "graph-ppr",
          );
          expect(contribution?.rawScore).toBeGreaterThan(0);
          expect(contribution?.candidateRevision).toBe(fixture.corpusRevision);
        }

        const driftWithoutOptIn = await queryKnowledge(
          db,
          { ...searchRequest(fixture), query: "GRAPH-A" },
          {
            vaultIds: [fixture.vaultId],
            plan: planQuery("GRAPH-A", "CONCEPTUAL", {
              graphConsistent: true,
              communityAvailable: true,
            }),
            graphScopes: [{ vaultId: fixture.vaultId, pathPrefix: "allowed" }],
          },
        );
        expect(
          driftWithoutOptIn.some((hit) =>
            (hit.fusionContributions ?? []).some(
              (contribution) => contribution.channel === "community",
            ),
          ),
        ).toBe(false);

        const drift = await queryKnowledge(
          db,
          { ...searchRequest(fixture), query: "GRAPH-A" },
          {
            vaultIds: [fixture.vaultId],
            plan: planQuery("GRAPH-A", "CONCEPTUAL", {
              graphConsistent: true,
              communityAvailable: true,
            }),
            graphScopes: [{ vaultId: fixture.vaultId, pathPrefix: "allowed" }],
            retrievalPolicy: {
              channels: {
                COMMUNITY: { enabled: true, weight: 1.1 },
              },
            },
          },
        );
        const driftCommunityHits = drift.filter((hit) =>
          (hit.fusionContributions ?? []).some(
            (contribution) => contribution.channel === "community",
          ),
        );
        expect(driftCommunityHits.length).toBeGreaterThan(0);
        // Access-boundary regression: a community built over the full vault must not surface
        // members hidden by the active path scope.
        expect(driftCommunityHits.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.S,
        );
        expect(driftCommunityHits.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.A,
        );
        expect(
          driftCommunityHits.every((hit) =>
            hit.reasons.includes("community:drift-routing"),
          ),
        ).toBe(true);
        expect(
          driftCommunityHits.every(
            (hit) =>
              !hit.citations.some((citation) =>
                citation.toLowerCase().includes("community"),
              ) &&
              !hit.excerpt
                .toLowerCase()
                .includes("derived community containing"),
          ),
        ).toBe(true);

        const driftWithoutSeed = await queryKnowledge(
          db,
          { ...searchRequest(fixture), query: "no-local-seed-token" },
          {
            vaultIds: [fixture.vaultId],
            plan: planQuery("no-local-seed-token", "CONCEPTUAL", {
              graphConsistent: true,
              communityAvailable: true,
            }),
            graphScopes: [{ vaultId: fixture.vaultId, pathPrefix: "allowed" }],
            retrievalPolicy: {
              channels: {
                COMMUNITY: { enabled: true, weight: 1.1 },
              },
            },
          },
        );
        expect(
          driftWithoutSeed.some((hit) =>
            (hit.fusionContributions ?? []).some(
              (contribution) => contribution.channel === "community",
            ),
          ),
        ).toBe(false);

        const global = await queryKnowledge(
          db,
          { ...searchRequest(fixture), query: "whole corpus panorama" },
          {
            vaultIds: [fixture.vaultId],
            plan: planQuery("whole corpus panorama", "GLOBAL_SYNTHESIS", {
              vectorAvailable: false,
              graphConsistent: true,
              communityAvailable: true,
            }),
            graphScopes: [{ vaultId: fixture.vaultId, pathPrefix: "allowed" }],
            retrievalPolicy: {
              channels: {
                COMMUNITY: { enabled: true, weight: 1.1 },
              },
            },
          },
        );
        expect(
          global.some((hit) =>
            (hit.fusionContributions ?? []).some(
              (contribution) => contribution.channel === "community",
            ),
          ),
        ).toBe(true);
        expect(
          global
            .filter((hit) =>
              (hit.fusionContributions ?? []).some(
                (contribution) => contribution.channel === "community",
              ),
            )
            .map((hit) => hit.documentId),
        ).not.toContain(fixture.documents.S);
        expect(
          global.every((hit) =>
            hit.citations.every(
              (citation) => !citation.toLowerCase().includes("community"),
            ),
          ),
        ).toBe(true);

        await db.pool.query(
          `update community_index_revisions
              set status='STALE',stale=true
            where space_id=$1 and vault_id=$2 and status='ACTIVE'`,
          [fixture.spaceId, fixture.vaultId],
        );
        try {
          const staleCommunity = await queryKnowledge(
            db,
            { ...searchRequest(fixture), query: "GRAPH-A" },
            {
              vaultIds: [fixture.vaultId],
              plan: planQuery("GRAPH-A", "CONCEPTUAL", {
                graphConsistent: true,
                communityAvailable: true,
              }),
              graphScopes: [
                { vaultId: fixture.vaultId, pathPrefix: "allowed" },
              ],
              retrievalPolicy: {
                channels: {
                  COMMUNITY: { enabled: true, weight: 1.1 },
                },
              },
            },
          );
          expect(
            staleCommunity.some((hit) =>
              (hit.fusionContributions ?? []).some(
                (contribution) => contribution.channel === "community",
              ),
            ),
          ).toBe(false);
        } finally {
          await db.pool.query(
            `update community_index_revisions
                set status='ACTIVE',stale=false
              where space_id=$1 and vault_id=$2
                and graph_revision=$3`,
            [fixture.spaceId, fixture.vaultId, fixture.corpusRevision],
          );
        }

        // Ordinary questions never traverse document relations: the same
        // question ranks the same whether or not the vault has any.
        const ordinaryIntents = [
          "EXACT_LOOKUP",
          "CONCEPTUAL",
          "SOURCE_VERIFICATION",
          "PROJECT_CODE",
          "GLOBAL_SYNTHESIS",
        ] as const;
        const ordinary = async () =>
          Promise.all(
            ordinaryIntents.map(async (intent) => {
              const hits = await queryKnowledge(
                db,
                { ...searchRequest(fixture), query: "integration node" },
                {
                  vaultIds: [fixture.vaultId],
                  plan: planQuery("integration node", intent, {
                    graphConsistent: true,
                  }),
                },
              );
              expect(
                hits.some((hit) => (hit.graphProvenance?.length ?? 0) > 0),
                intent,
              ).toBe(false);
              return hits.map((hit) => [hit.documentId, hit.score]);
            }),
          );
        const withRelations = await ordinary();
        expect(withRelations[0]!.length).toBeGreaterThan(1);
        const impactSeeds = async () =>
          (
            await queryKnowledge(db, searchRequest(fixture), {
              vaultIds: [fixture.vaultId],
              plan: planQuery("GRAPH-A", "IMPACT_ANALYSIS", {
                graphConsistent: true,
              }),
            })
          ).filter((hit) => (hit.graphProvenance?.length ?? 0) > 0).length;
        expect(await impactSeeds()).toBeGreaterThan(0);
        const client = await db.pool.connect();
        try {
          await client.query(
            "create temporary table saved_relations as select * from knowledge_relations where space_id=$1",
            [fixture.spaceId],
          );
          await client.query(
            "delete from knowledge_relations where space_id=$1",
            [fixture.spaceId],
          );
          expect(await ordinary()).toEqual(withRelations);
          expect(await impactSeeds()).toBe(0);
        } finally {
          await client.query(
            "insert into knowledge_relations select * from saved_relations",
          );
          await client.query("drop table saved_relations");
          client.release();
        }

        const weighted = await queryKnowledge(db, searchRequest(fixture), {
          vaultIds: [fixture.vaultId],
          channels: ["exact", "graph"],
          graphPolicy: {
            maxHops: 3,
            directionPolicy: "outgoing",
            relationWeights: { supports: 6 },
          },
        });
        const weightedD = weighted.find(
          (hit) => hit.documentId === fixture.documents.D,
        );
        expect(
          weightedD?.graphProvenance?.[0]?.path.map((node) => node.document),
        ).toEqual(["GRAPH-A", "GRAPH-E", "GRAPH-D"]);
        expect(weightedD?.graphProvenance?.[0]?.graphScore).toBeCloseTo(0.15);

        const noDecay = await queryKnowledge(db, searchRequest(fixture), {
          vaultIds: [fixture.vaultId],
          channels: ["exact", "graph"],
          graphPolicy: {
            maxHops: 3,
            decay: 1,
            directionPolicy: "outgoing",
          },
        });
        expect(
          noDecay.find((hit) => hit.documentId === fixture.documents.D)
            ?.graphProvenance?.[0]?.graphScore,
        ).toBeCloseTo(1);

        const onePath = await queryKnowledge(db, searchRequest(fixture), {
          vaultIds: [fixture.vaultId],
          channels: ["exact", "graph"],
          graphPolicy: {
            maxHops: 3,
            maxPathsPerCandidate: 1,
            directionPolicy: "outgoing",
          },
        });
        expect(
          onePath.find((hit) => hit.documentId === fixture.documents.D)
            ?.graphProvenance,
        ).toHaveLength(1);

        const oneCandidate = await queryKnowledge(db, searchRequest(fixture), {
          vaultIds: [fixture.vaultId],
          channels: ["exact", "graph"],
          graphPolicy: {
            maxHops: 3,
            maxCandidates: 1,
            directionPolicy: "outgoing",
          },
        });
        expect(
          oneCandidate.filter((hit) => (hit.graphProvenance?.length ?? 0) > 0),
        ).toHaveLength(1);

        const oneHop = await queryKnowledge(db, searchRequest(fixture), {
          vaultIds: [fixture.vaultId],
          channels: ["exact", "graph"],
          graphPolicy: { maxHops: 1, directionPolicy: "outgoing" },
        });
        expect(oneHop.map((hit) => hit.documentId)).toContain(
          fixture.documents.B,
        );
        expect(oneHop.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.D,
        );

        const incoming = await queryKnowledge(
          db,
          { ...searchRequest(fixture), query: "GRAPH-D" },
          {
            vaultIds: [fixture.vaultId],
            channels: ["exact", "graph"],
            graphPolicy: { maxHops: 3, directionPolicy: "incoming" },
          },
        );
        expect(incoming.map((hit) => hit.documentId)).toContain(
          fixture.documents.A,
        );
        const outgoingFromD = await queryKnowledge(
          db,
          { ...searchRequest(fixture), query: "GRAPH-D" },
          {
            vaultIds: [fixture.vaultId],
            channels: ["exact", "graph"],
            graphPolicy: { maxHops: 3, directionPolicy: "outgoing" },
          },
        );
        expect(outgoingFromD.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.A,
        );

        const forbiddenType = await queryKnowledge(db, searchRequest(fixture), {
          vaultIds: [fixture.vaultId],
          channels: ["exact", "graph"],
          graphPolicy: {
            maxHops: 3,
            allowedRelationTypes: ["requires"],
            directionPolicy: "outgoing",
          },
        });
        expect(forbiddenType.map((hit) => hit.documentId)).toContain(
          fixture.documents.B,
        );
        expect(forbiddenType.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.C,
        );
        expect(forbiddenType.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.D,
        );

        await db.pool.query(
          "update knowledge_documents set refresh_status='STALE_BLOCKED' where id=$1",
          [fixture.documents.B],
        );
        try {
          const staleBridge = await queryKnowledge(db, searchRequest(fixture), {
            vaultIds: [fixture.vaultId],
            channels: ["exact", "graph"],
            graphPolicy: {
              maxHops: 3,
              allowedRelationTypes: ["requires", "validated_by"],
              directionPolicy: "outgoing",
            },
          });
          expect(staleBridge.map((hit) => hit.documentId)).not.toContain(
            fixture.documents.C,
          );
          expect(staleBridge.map((hit) => hit.documentId)).not.toContain(
            fixture.documents.D,
          );
        } finally {
          await db.pool.query(
            "update knowledge_documents set refresh_status='CURRENT' where id=$1",
            [fixture.documents.B],
          );
        }

        await db.pool.query(
          "update knowledge_documents set lifecycle='ARCHIVED' where id=$1",
          [fixture.documents.B],
        );
        try {
          const archivedBridge = await queryKnowledge(
            db,
            searchRequest(fixture),
            {
              vaultIds: [fixture.vaultId],
              channels: ["exact", "graph"],
              graphPolicy: {
                maxHops: 3,
                allowedRelationTypes: ["requires", "validated_by"],
                directionPolicy: "outgoing",
              },
            },
          );
          expect(archivedBridge.map((hit) => hit.documentId)).not.toContain(
            fixture.documents.C,
          );
          expect(archivedBridge.map((hit) => hit.documentId)).not.toContain(
            fixture.documents.D,
          );
        } finally {
          await db.pool.query(
            "update knowledge_documents set lifecycle='ACTIVE' where id=$1",
            [fixture.documents.B],
          );
        }

        await db.pool.query(
          "update knowledge_documents set trust_tier='UNVERIFIED' where id=$1",
          [fixture.documents.B],
        );
        try {
          const untrustedBridge = await queryKnowledge(
            db,
            {
              ...searchRequest(fixture),
              minimumTrust: "HUMAN_REVIEWED",
            },
            {
              vaultIds: [fixture.vaultId],
              channels: ["exact", "graph"],
              graphPolicy: {
                maxHops: 3,
                allowedRelationTypes: ["requires", "validated_by"],
                directionPolicy: "outgoing",
              },
            },
          );
          expect(untrustedBridge.map((hit) => hit.documentId)).not.toContain(
            fixture.documents.B,
          );
          expect(untrustedBridge.map((hit) => hit.documentId)).not.toContain(
            fixture.documents.C,
          );
          expect(untrustedBridge.map((hit) => hit.documentId)).not.toContain(
            fixture.documents.D,
          );
        } finally {
          await db.pool.query(
            "update knowledge_documents set trust_tier='HUMAN_REVIEWED' where id=$1",
            [fixture.documents.B],
          );
        }

        const cycle = await queryKnowledge(db, searchRequest(fixture), {
          vaultIds: [fixture.vaultId],
          channels: ["exact", "graph"],
          graphPolicy: {
            maxHops: 5,
            maxPathsPerCandidate: 10,
            directionPolicy: "outgoing",
          },
        });
        const cyclePaths = cycle
          .flatMap((hit) => hit.graphProvenance ?? [])
          .flatMap((provenance) =>
            provenance.path.map((node) => node.documentId),
          );
        expect(cyclePaths.length).toBeGreaterThan(0);
        for (const provenance of cycle.flatMap(
          (hit) => hit.graphProvenance ?? [],
        )) {
          const nodeIds = provenance.path.map((node) => node.documentId);
          expect(new Set(nodeIds).size).toBe(nodeIds.length);
          expect(provenance.hops).toBeLessThanOrEqual(3);
        }

        const { vaultId: _seedVaultId, ...federatedBaseRequest } =
          searchRequest(fixture);
        const federated = await queryKnowledge(
          db,
          {
            ...federatedBaseRequest,
            vaultIds: [fixture.vaultId, fixture.foreignVaultId],
            federated: true,
          },
          {
            vaultIds: [fixture.vaultId, fixture.foreignVaultId],
            channels: ["exact", "graph"],
            graphPolicy: { maxHops: 3, directionPolicy: "outgoing" },
            graphScopes: [
              { vaultId: fixture.vaultId, pathPrefix: null },
              { vaultId: fixture.foreignVaultId, pathPrefix: null },
            ],
          },
        );
        expect(federated.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.X,
        );
        expect(federated.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.Y,
        );

        const scoped = await queryKnowledge(db, searchRequest(fixture), {
          vaultIds: [fixture.vaultId],
          channels: ["exact", "graph"],
          graphPolicy: { maxHops: 3, directionPolicy: "outgoing" },
          graphScopes: [
            { vaultId: fixture.vaultId, pathPrefix: null },
            { vaultId: fixture.vaultId, pathPrefix: "allowed" },
          ],
        });
        expect(scoped.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.S,
        );
        expect(scoped.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.T,
        );

        const malformedScope = await queryKnowledge(
          db,
          searchRequest(fixture),
          {
            vaultIds: [fixture.vaultId],
            channels: ["exact", "graph"],
            graphPolicy: { maxHops: 3, directionPolicy: "outgoing" },
            graphScopes: [
              { vaultId: fixture.vaultId, pathPrefix: "../outside" },
            ],
          },
        );
        expect(
          malformedScope.some((hit) => (hit.graphProvenance?.length ?? 0) > 0),
        ).toBe(false);

        const callbackScoped = await queryKnowledge(
          db,
          searchRequest(fixture),
          {
            vaultIds: [fixture.vaultId],
            channels: ["exact", "graph"],
            graphPolicy: { maxHops: 3, directionPolicy: "outgoing" },
            graphScopes: [{ vaultId: fixture.vaultId, pathPrefix: null }],
            pathAuthorizer: (path, vaultId) =>
              vaultId === fixture.vaultId && path.startsWith("allowed/"),
          },
        );
        expect(callbackScoped.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.S,
        );
        expect(callbackScoped.map((hit) => hit.documentId)).not.toContain(
          fixture.documents.T,
        );
        expect(
          callbackScoped
            .flatMap((hit) => hit.graphProvenance ?? [])
            .every((route) =>
              route.path.every((node) => node.document !== "GRAPH-S"),
            ),
        ).toBe(true);

        const callbackWithoutSqlScope = await queryKnowledge(
          db,
          searchRequest(fixture),
          {
            vaultIds: [fixture.vaultId],
            channels: ["exact", "graph"],
            graphPolicy: { maxHops: 3, directionPolicy: "outgoing" },
            pathAuthorizer: (path, vaultId) =>
              vaultId === fixture.vaultId && path.startsWith("allowed/"),
          },
        );
        expect(
          callbackWithoutSqlScope.some(
            (hit) => (hit.graphProvenance?.length ?? 0) > 0,
          ),
        ).toBe(false);
      } finally {
        await cleanupGraph(db, fixture);
        await db.close();
      }
    },
  );

  it.skipIf(!databaseUrl)(
    "projects the v0.3 epistemic graph without changing legacy retrieval results",
    async () => {
      if (!databaseUrl) return;
      const fixture = graphFixture();
      const db = new Postgres(databaseUrl);
      try {
        await seedGraph(db, fixture);
        for (const [from, to, relation] of [
          ["B", "E", EpistemicGraphRelation.parse("contradicts")],
          ["D", "C", EpistemicGraphRelation.parse("supersedes")],
          ["B", "C", EpistemicGraphRelation.parse("implements")],
          ["E", "B", EpistemicGraphRelation.parse("applies_to")],
        ] as const) {
          await db.pool.query(
            `insert into knowledge_relations(
               space_id,from_document_id,to_document_id,relation_type,
               weight,provenance
             ) values($1,$2,$3,$4,1,'epistemic-v03-regression')`,
            [
              fixture.spaceId,
              fixture.documents[from],
              fixture.documents[to],
              relation,
            ],
          );
        }

        const legacyQuery = () =>
          queryKnowledge(db, searchRequest(fixture), {
            vaultIds: [fixture.vaultId],
            channels: ["exact", "graph"],
            plan: planQuery("GRAPH-A", "IMPACT_ANALYSIS", {
              graphConsistent: true,
            }),
            graphPolicy: {
              directionPolicy: "outgoing",
              maxHops: 3,
            },
            graphScopes: [{ vaultId: fixture.vaultId, pathPrefix: null }],
          });
        const before = await legacyQuery();

        const projection = await rebuildLegacyEpistemicGraphProjection(db, {
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
        });
        expect(projection).toMatchObject({
          graphDomain: "EPISTEMIC",
          vaultId: fixture.vaultId,
          sourceRevision: fixture.corpusRevision,
          lifecycle: "ACTIVE",
          freshness: "FRESH",
          provider: "legacy-knowledge-relations",
          providerVersion: "v0.3-envelope-1",
        });

        const stableLegacyResult = (
          hits: Awaited<ReturnType<typeof legacyQuery>>,
        ) =>
          hits.map((hit) =>
            hit.retrievalTrace
              ? {
                  ...hit,
                  retrievalTrace: {
                    ...hit.retrievalTrace,
                    truth: {
                      ...hit.retrievalTrace.truth,
                      capturedAt: "<query-capture-time>",
                    },
                  },
                }
              : hit,
          );
        const after = await legacyQuery();
        expect(stableLegacyResult(after)).toEqual(stableLegacyResult(before));

        const legacyEdges = await db.pool.query<{
          from_id: string;
          to_id: string;
          relation: string;
        }>(
          `select r.from_document_id::text from_id,
                  r.to_document_id::text to_id,
                  r.relation_type relation
             from knowledge_relations r
             join knowledge_documents source
               on source.id=r.from_document_id
              and source.space_id=r.space_id
             join knowledge_documents target
               on target.id=r.to_document_id
              and target.space_id=r.space_id
            where r.space_id=$1
              and source.vault_id=$2
              and target.vault_id=$2
              and source.lifecycle in ('ACTIVE','DISPUTED')
              and target.lifecycle in ('ACTIVE','DISPUTED')
            order by from_id,to_id,relation`,
          [fixture.spaceId, fixture.vaultId],
        );
        const relationAllowlist = [
          ...new Set(legacyEdges.rows.map((row) => row.relation)),
        ];
        const graph = new PostgresFederatedGraphStore(db);
        const nodes = await graph.findNodes({
          authorization: {
            spaceId: fixture.spaceId,
            vaults: [{ vaultId: fixture.vaultId, pathPrefix: null }],
            allowSpaceScoped: false,
          },
          domains: ["EPISTEMIC"],
          freshnessPolicy: "FRESH_ONLY",
          limit: 100,
        });
        const projectedEdges: Array<{
          from_id: string;
          to_id: string;
          relation: string;
        }> = [];
        for (const relation of relationAllowlist) {
          for (const source of nodes) {
            const outgoing = await graph.neighbors({
              authorization: {
                spaceId: fixture.spaceId,
                vaults: [{ vaultId: fixture.vaultId, pathPrefix: null }],
                allowSpaceScoped: false,
              },
              domains: ["EPISTEMIC"],
              relationAllowlist: [relation],
              direction: "outgoing",
              freshnessPolicy: "FRESH_ONLY",
              bounds: {
                maxHops: 1,
                maxFanout: 100,
                maxCandidates: 100,
                timeBudgetMs: 5_000,
              },
              seed: { nodeId: source.id },
            });
            for (const path of outgoing) {
              projectedEdges.push({
                from_id: String(path.seed.payload.legacyDocumentId),
                to_id: String(path.target.payload.legacyDocumentId),
                relation: path.steps[0]!.relation,
              });
              expect(path.steps[0]!.assertion.provenance.sourceIds).toEqual(
                expect.arrayContaining([
                  expect.stringMatching(/^knowledge-relation:/),
                  expect.stringMatching(/^legacy-provenance:/),
                ]),
              );
            }
          }
        }
        projectedEdges.sort((left, right) =>
          [left.from_id, left.to_id, left.relation]
            .join("|")
            .localeCompare(
              [right.from_id, right.to_id, right.relation].join("|"),
            ),
        );
        expect(projectedEdges).toEqual(legacyEdges.rows);

        const coreRelations = new Set(
          projectedEdges.map((value) => value.relation),
        );
        for (const relation of EpistemicGraphRelation.options) {
          expect(coreRelations.has(relation), relation).toBe(true);
        }
      } finally {
        await cleanupGraph(db, fixture);
        await db.close();
      }
    },
  );
});
