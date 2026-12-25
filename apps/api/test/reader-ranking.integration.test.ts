import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SearchHit, SearchRequest } from "@akp/contracts";
import { documentModelBoundaries, Postgres } from "@akp/postgres";
import type {
  EvidenceAdmissionDecision,
  LayeredEvidenceAdmissionEvaluator,
} from "@akp/retrieval";
import {
  assessCandidateAnswerability,
  queryKnowledge,
  READER_RANKING_DEGRADED_WARNING,
  type RetrievalRuntimeDependencies,
} from "@akp/retrieval-engine";

const databaseUrl = process.env.DATABASE_URL;
const QUERY = "replication interval";

const fixture = {
  organizationId: randomUUID(),
  spaceId: randomUUID(),
  vaultId: randomUUID(),
  revision: `reader-ranking-${randomUUID()}`,
  documents: [0, 1, 2].map(() => ({ id: randomUUID(), unitId: randomUUID() })),
};

async function seed(db: Postgres): Promise<void> {
  await db.pool.query(
    "insert into organizations(id,slug,name) values($1,$2,'Reader ranking')",
    [
      fixture.organizationId,
      `reader-ranking-${fixture.organizationId.slice(0, 8)}`,
    ],
  );
  await db.pool.query(
    `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     values($1,$2,$3,'Reader ranking space','PRIVATE',$4)`,
    [
      fixture.spaceId,
      fixture.organizationId,
      `reader-ranking-${fixture.spaceId.slice(0, 8)}`,
      `C:/akp/reader-ranking/${fixture.spaceId}`,
    ],
  );
  await db.pool.query(
    `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                        vault_key,local_path,visibility,enabled)
     values($1,$2,$3,'Reader ranking vault',true,$4,$5,$3,'PRIVATE',true)`,
    [
      fixture.vaultId,
      fixture.spaceId,
      `C:/akp/reader-ranking/${fixture.vaultId}`,
      fixture.revision,
      `reader-ranking-${fixture.vaultId.slice(0, 8)}`,
    ],
  );
  // Every passage names the queried terms; more repetitions rank higher.
  const bodies = [
    "Replication interval and replication interval tuning: replication interval overview.",
    "The replication interval is discussed together with retention.",
    "Replication runs at a fixed interval of five minutes.",
  ];
  for (const [index, document] of fixture.documents.entries()) {
    const body = bodies[index]!;
    const hash = createHash("sha256").update(body).digest("hex");
    await db.pool.query(
      `insert into knowledge_documents(
         id,space_id,vault_id,path,external_id,aliases,title,type,lifecycle,
         trust_tier,current_revision,body_cache,frontmatter,layer,
         content_hash,token_estimate,raw_links
       ) values($1,$2,$3,$4,$5,'{}',$6,'concept','ACTIVE','HUMAN_REVIEWED',
                $7,$8,$9::jsonb,'concept',$10,20,'[]'::jsonb)`,
      [
        document.id,
        fixture.spaceId,
        fixture.vaultId,
        `notes/note-${index}.md`,
        `NOTE-${index}`,
        `Note ${index}`,
        fixture.revision,
        body,
        JSON.stringify({ id: `NOTE-${index}`, title: `Note ${index}` }),
        hash,
      ],
    );
    await db.pool.query(
      `insert into knowledge_units(
         id,document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
         content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
         token_estimate,parent_unit_id,document_revision,permissions,locator,
         structural_order,container_only,embedding_eligible
       ) values($1,$2,$3,$4,'body','PARAGRAPH',$5,$6,$7,$8,'ACTIVE',
                'HUMAN_REVIEWED','{}',20,null,$8,'{}'::jsonb,'{}'::jsonb,1,false,true)`,
      [
        document.unitId,
        document.id,
        fixture.spaceId,
        fixture.vaultId,
        [`Note ${index}`],
        body,
        hash,
        fixture.revision,
      ],
    );
  }
  await db.pool.query(
    `insert into vault_index_revisions(
       space_id,vault_id,corpus_revision,lexical_revision,vector_revision,
       graph_revision,context_pack_revision,status,warnings
     ) values($1,$2,$3,$3,$3,$3,$3,'CONSISTENT','[]'::jsonb)`,
    [fixture.spaceId, fixture.vaultId, fixture.revision],
  );
}

async function cleanup(db: Postgres): Promise<void> {
  for (const table of [
    "knowledge_units",
    "knowledge_documents",
    "vault_index_revisions",
  ])
    await db.pool.query(`delete from ${table} where vault_id=$1`, [
      fixture.vaultId,
    ]);
  await db.pool.query("delete from vaults where id=$1", [fixture.vaultId]);
  await db.pool.query("delete from spaces where id=$1", [fixture.spaceId]);
  await db.pool.query("delete from organizations where id=$1", [
    fixture.organizationId,
  ]);
}

const request: SearchRequest = {
  query: QUERY,
  spaceId: fixture.spaceId,
  vaultId: fixture.vaultId,
  vaultIds: [],
  federated: false,
  types: [],
  minimumTrust: "MACHINE_SUPPORTED",
  mode: "SOURCE_BACKED",
  limit: 10,
};

/** A fake Reader that confirms only the listed documents' passages. */
function fakeReader(
  confirmed: ReadonlySet<string>,
): LayeredEvidenceAdmissionEvaluator {
  return {
    async evaluateBatch(inputs) {
      return inputs.map(({ hit }): EvidenceAdmissionDecision => {
        if (!confirmed.has(hit.documentId))
          return {
            layer: "SEMANTIC_READER",
            verdict: { kind: "INSUFFICIENT" },
            reason: "READER_FOUND_NO_ANSWER",
            readerId: "reader:fake",
          };
        const lead = hit.excerpt.length - hit.excerpt.trimStart().length;
        return {
          layer: "SEMANTIC_READER",
          verdict: {
            kind: "ANSWERS",
            quote: {
              startOffset: lead,
              endOffset: lead + hit.excerpt.trim().length,
            },
          },
          reason: "READER_QUOTED_ANSWER",
          readerId: "reader:fake",
        };
      });
    },
  };
}

function ranking(
  dependencies: RetrievalRuntimeDependencies,
  mode: "PROMOTE_CONFIRMED" | "PROMOTE_AND_DEMOTE",
) {
  return {
    mode,
    assess: (hits: readonly SearchHit[]) =>
      assessCandidateAnswerability(dependencies, hits, QUERY, {
        comparisonHits: hits,
      }),
  };
}

describe.skipIf(!databaseUrl)(
  "Reader-informed ranking through queryKnowledge",
  () => {
    let db: Postgres;
    beforeAll(async () => {
      db = new Postgres(databaseUrl!);
      await seed(db);
    });
    afterAll(async () => {
      await cleanup(db);
      await db.close();
    });

    const run = async (options: Parameters<typeof queryKnowledge>[2] = {}) => {
      const warnings: string[] = [];
      const hits = await queryKnowledge(db, request, {
        channels: ["lexical"],
        vaultIds: [fixture.vaultId],
        warningSink: warnings,
        ...options,
      });
      return { hits, warnings, order: hits.map((hit) => hit.documentId) };
    };

    it("moves the confirmed passage to rank 1 and keeps fused order behind it", async () => {
      const fused = await run();
      expect(fused.order).toHaveLength(3);
      const last = fused.order[2]!;
      const dependencies: RetrievalRuntimeDependencies = {
        evidenceVerifierMode: "LAYERED",
        evidenceAdmissionPipeline: fakeReader(new Set([last])),
      };
      const ranked = await run({
        readerRanking: ranking(dependencies, "PROMOTE_CONFIRMED"),
      });
      expect(ranked.order).toEqual([last, fused.order[0], fused.order[1]]);
      expect(ranked.hits[0]!.retrievalTrace?.readerRanking).toEqual({
        mode: "PROMOTE_CONFIRMED",
        verdict: "CONFIRMED",
        preRank: 3,
        postRank: 1,
      });
      expect(ranked.hits[0]!.retrievalTrace?.finalSelectionReason).toMatch(
        /reader:confirmed$/u,
      );
      expect(ranked.warnings).not.toContain(READER_RANKING_DEGRADED_WARNING);
    });

    it("keeps the fused order with a warning when the Reader fails", async () => {
      const fused = await run();
      const failing: RetrievalRuntimeDependencies = {
        evidenceVerifierMode: "LAYERED",
        evidenceAdmissionPipeline: {
          evaluateBatch: async () => {
            throw new Error("SEMANTIC_READER_TIMEOUT");
          },
        },
      };
      const ranked = await run({
        readerRanking: ranking(failing, "PROMOTE_AND_DEMOTE"),
      });
      expect(ranked.order).toEqual(fused.order);
      expect(ranked.warnings).toContain(READER_RANKING_DEGRADED_WARNING);
    });

    it("stores a hosted chat-completions choice for any task", async () => {
      const insert = (role: string) =>
        db.pool.query(
          `insert into space_model_roles(space_id,role,provider_kind,model,base_url,credential_env)
         values($1,$2,'OPENAI_COMPATIBLE','hosted-reader','https://models.example.test/v1','AKP_READER_TEST_API_KEY')`,
          [fixture.spaceId, role],
        );
      await insert("ANSWER_WRITER");
      await insert("EVIDENCE_READER");
      const rows = await db.pool.query(
        "select role,provider_kind from space_model_roles where space_id=$1 order by role",
        [fixture.spaceId],
      );
      expect(rows.rows).toEqual([
        { role: "ANSWER_WRITER", provider_kind: "OPENAI_COMPATIBLE" },
        { role: "EVIDENCE_READER", provider_kind: "OPENAI_COMPATIBLE" },
      ]);
      await db.pool.query("delete from space_model_roles where space_id=$1", [
        fixture.spaceId,
      ]);
    });

    it("reads the source boundary of documents without source evidence", async () => {
      const boundaries = await documentModelBoundaries(db, [
        fixture.documents[0]!.id,
        randomUUID(),
      ]);
      expect([...boundaries.keys()]).toEqual([fixture.documents[0]!.id]);
      expect(boundaries.get(fixture.documents[0]!.id)).toEqual({
        modelResidency: "EXTERNAL_ALLOWED",
        modelCostPolicy: "PAID_ALLOWED",
      });
    });
  },
);
