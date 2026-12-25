import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { tmpdir } from "node:os";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_KNOWLEDGE_PROFILE_V1 } from "@akp/contracts/knowledge-profile";
import { Postgres, readAuditExportRecords, registerVault } from "@akp/postgres";

const spaceId = "00000000-0000-0000-0000-000000000003";
const adminId = "00000000-0000-0000-0000-000000000002";
const token = `profile-admin-${randomUUID()}`;
const tokenHash = createHash("sha256").update(token).digest("hex");
const headers = { authorization: `Bearer ${token}` };

let app: FastifyInstance;
let db: Postgres;
let vaultId: string;
let documentId: string;

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for integration tests.");
  }
  process.env.NODE_ENV = "test";
  db = new Postgres(process.env.DATABASE_URL);

  await db.pool.query(
    `insert into api_tokens(user_id,token_hash,label,scopes)
     values($1,$2,'Profile governance integration',$3::jsonb)`,
    [
      adminId,
      tokenHash,
      JSON.stringify({
        spaces: [
          {
            spaceId,
            pathPrefix: null,
            permissions: [
              "knowledge:read",
              "source:read",
              "source:write",
              "knowledge:propose",
              "knowledge:review",
              "eval:run",
              "admin",
            ],
          },
        ],
      }),
    ],
  );

  const vault = await registerVault(
    db,
    {
      vaultKey: `profile-governance-${randomUUID().slice(0, 8)}`,
      name: "Profile governance vault",
      spaceId,
      visibility: "PRIVATE",
      gitRepository: null,
      defaultBranch: "main",
      localPath: path.join(tmpdir(), `profile-governance-${randomUUID()}`),
      contentRoots: ["."],
      sourceRoots: [],
      schemaProfile: { legacy: true },
      evalPack: {
        name: "generic",
        version: "1",
        enabled: true,
        criticalCases: [],
      },
      retrievalConfig: {},
      permissions: {},
      enabled: true,
    },
    { ownerUserId: adminId },
  );
  vaultId = vault.id;
  await db.pool.query(
    "update vaults set current_revision='profile-api-r1' where id=$1",
    [vaultId],
  );

  documentId = randomUUID();
  await db.pool.query(
    `insert into knowledge_documents(
       id,space_id,vault_id,path,external_id,title,type,lifecycle,trust_tier,
       current_revision,body_cache,frontmatter,aliases,layer,raw_links
     ) values(
       $1,$2,$3,'knowledge/claim/profile-test.md','PROFILE-CLAIM-1',
       'Profile migration claim','claim','ACTIVE','HUMAN_REVIEWED','profile-api-r1',
       'Existing claim body',$4::jsonb,'{}','compiled','[]'
     )`,
    [
      documentId,
      spaceId,
      vaultId,
      JSON.stringify({ statement: "Existing claim", scope: "test" }),
    ],
  );

  const module = await import("../src/server.js");
  app = module.buildServer();
});

afterAll(async () => {
  if (app) await app.close();
  if (!db) return;
  await db.pool.query("delete from audit_events where vault_id=$1", [vaultId]);
  await db.pool.query("delete from schema_dry_runs where vault_id=$1", [
    vaultId,
  ]);
  await db.pool.query("delete from knowledge_documents where id=$1", [
    documentId,
  ]);
  await db.pool.query("delete from vault_index_revisions where vault_id=$1", [
    vaultId,
  ]);
  await db.pool.query("delete from vaults where id=$1", [vaultId]);
  await db.pool.query("delete from api_tokens where token_hash=$1", [
    tokenHash,
  ]);
  await db.close();
});

describe("KnowledgeProfile schema governance integration", () => {
  it("classifies a full profile against real corpus usage without activating it", async () => {
    const candidate = structuredClone(DEFAULT_KNOWLEDGE_PROFILE_V1);
    candidate.version = "0.4-profile-required-owner";
    candidate.knowledgeKinds.claim!.fields.owner = {
      type: "string",
      required: true,
    };

    const response = await app.inject({
      method: "POST",
      url: "/v1/schema/dry-run",
      headers,
      payload: { spaceId, vaultId, profile: candidate },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<{
      id: string;
      profileRevisionId: string;
      profileRevisionStatus: string;
      compatibilityClass: string;
      compatibilityStatus: string;
      affectedDocumentCount: number;
      corpusUsage: { kindCounts: Record<string, number> };
    }>();
    expect(body.compatibilityClass).toBe("MIGRATION_REQUIRED");
    expect(body.compatibilityStatus).toBe("MIGRATION_REQUIRED");
    expect(body.profileRevisionStatus).toBe("REVIEW_REQUIRED");
    expect(body.affectedDocumentCount).toBe(1);
    expect(body.corpusUsage.kindCounts.claim).toBe(1);

    const revision = await db.pool.query<{
      status: string;
      compatibility_class: string;
    }>(
      "select status,compatibility_class from knowledge_profile_revisions where id=$1 and vault_id=$2",
      [body.profileRevisionId, vaultId],
    );
    expect(revision.rows[0]).toEqual({
      status: "REVIEW_REQUIRED",
      compatibility_class: "MIGRATION_REQUIRED",
    });

    const dryRun = await db.pool.query<{
      profile_revision_id: string;
      compatibility_class: string;
    }>(
      "select profile_revision_id,compatibility_class from schema_dry_runs where id=$1 and vault_id=$2",
      [body.id, vaultId],
    );
    expect(dryRun.rows[0]).toEqual({
      profile_revision_id: body.profileRevisionId,
      compatibility_class: "MIGRATION_REQUIRED",
    });

    const binding = await db.pool.query<{
      active_knowledge_profile_revision_id: string | null;
    }>("select active_knowledge_profile_revision_id from vaults where id=$1", [
      vaultId,
    ]);
    expect(binding.rows[0]?.active_knowledge_profile_revision_id).toBeNull();
  });

  it("refuses the removed candidate-schema mode and keeps stored candidate dry runs readable", async () => {
    for (const legacy of [
      { candidateVersion: "legacy-schema-v2", allowedTypes: ["decision"] },
      { requiredFrontmatterFields: ["id"] },
      { allowedTypes: ["decision"], profile: DEFAULT_KNOWLEDGE_PROFILE_V1 },
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/v1/schema/dry-run",
        headers,
        payload: { spaceId, vaultId, ...legacy },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        code: "SCHEMA_CANDIDATE_MODE_UNSUPPORTED",
      });
    }
    const missing = await app.inject({
      method: "POST",
      url: "/v1/schema/dry-run",
      headers,
      payload: { spaceId, vaultId },
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toEqual({ code: "KNOWLEDGE_PROFILE_REQUIRED" });

    // A dry run stored by the removed mode before 0.4.0 is kept and still
    // appears in the vault's audit export.
    const stored = await db.pool.query<{ id: string }>(
      `insert into schema_dry_runs(
         space_id,vault_id,actor_id,candidate_version,candidate_hash,
         corpus_revision,affected_document_count,compatibility_status,
         compatibility_class,report,corpus_fingerprint_before,
         corpus_fingerprint_after
       ) values($1,$2,$3,'legacy-schema-v2',$4,'r-legacy',1,
                'MIGRATION_REQUIRED','MIGRATION_REQUIRED',$5::jsonb,$6,$6)
       returning id`,
      [
        spaceId,
        vaultId,
        adminId,
        "a".repeat(64),
        JSON.stringify({ vaultId, candidate: { candidateVersion: "v2" } }),
        "b".repeat(64),
      ],
    );
    const records = await readAuditExportRecords(
      db,
      { id: vaultId, space_id: spaceId },
      {
        sources: 10,
        documents: 10,
        relations: 10,
        evidence: 10,
        contradictions: 10,
        contradictionMembers: 10,
      },
    );
    expect(records.schemaRuns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: stored.rows[0]!.id,
          candidate_version: "legacy-schema-v2",
          compatibility_status: "MIGRATION_REQUIRED",
          affected_document_count: 1,
        }),
      ]),
    );
  });
});
