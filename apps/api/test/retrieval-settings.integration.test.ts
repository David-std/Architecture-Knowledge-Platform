/**
 * Retrieval configuration through the HTTP surface: who may change knowledge
 * base settings, what is rejected, that Search and Context run with the same
 * hybrid fusion and report it, and when Search applies a query transformer.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { QueryTransformerPort } from "@akp/retrieval";
import { Postgres, grantVaultMembership } from "@akp/postgres";

const databaseUrl = process.env.DATABASE_URL;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

const organizationId = randomUUID();
const spaceId = randomUUID();
const vaultId = randomUUID();
const revision = `settings-${randomUUID()}`;
const documentId = randomUUID();
const adminId = randomUUID();
const readerId = randomUUID();
const adminToken = randomBytes(32).toString("hex");
const readerToken = randomBytes(32).toString("hex");
const admin = { authorization: `Bearer ${adminToken}` };
const reader = { authorization: `Bearer ${readerToken}` };
const body =
  "Business orders (B2B) can be returned within 14 calendar days of delivery.";
const settingsUrl = `/v1/vaults/${vaultId}/retrieval-settings`;

let db: Postgres;
let app: FastifyInstance;

async function addUser(
  userId: string,
  token: string,
  permissions: string[],
): Promise<void> {
  await db.pool.query(
    "insert into users(id,email,display_name) values($1,$2,'Settings user')",
    [userId, `${userId}@example.test`],
  );
  await db.pool.query(
    "insert into memberships(user_id,space_id,role) values($1,$2,$3)",
    [userId, spaceId, permissions.includes("admin") ? "ADMIN" : "VIEWER"],
  );
  await grantVaultMembership(db, {
    userId,
    vaultId,
    role: permissions.includes("admin") ? "ADMIN" : "VIEWER",
    pathPrefix: null,
    permissions,
  });
  await db.pool.query(
    `insert into api_tokens(user_id,token_hash,label,scopes)
     values($1,$2,'settings',$3::jsonb)`,
    [
      userId,
      sha(token),
      JSON.stringify({ spaces: [{ spaceId, pathPrefix: null, permissions }] }),
    ],
  );
}

async function seed(): Promise<void> {
  await db.pool.query(
    "insert into organizations(id,slug,name) values($1,$2,'Settings')",
    [organizationId, `settings-${organizationId.slice(0, 8)}`],
  );
  await db.pool.query(
    `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     values($1,$2,$3,'Settings space','TEAM','')`,
    [spaceId, organizationId, `settings-${spaceId.slice(0, 8)}`],
  );
  await db.pool.query(
    `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                        vault_key,local_path,visibility,enabled)
     values($1,$2,$3,'Returns',true,$4,$5,$3,'TEAM',true)`,
    [
      vaultId,
      spaceId,
      `/tmp/settings-${vaultId}`,
      revision,
      `settings-${vaultId.slice(0, 8)}`,
    ],
  );
  await db.pool.query(
    `insert into knowledge_documents(
       id,space_id,vault_id,path,external_id,aliases,title,type,lifecycle,
       trust_tier,current_revision,body_cache,frontmatter,layer,
       content_hash,token_estimate,raw_links
     ) values($1,$2,$3,'returns/business.md',null,'{}','Business returns',
              'concept','ACTIVE','HUMAN_REVIEWED',$4,$5,'{}'::jsonb,'concept',
              $6,30,'[]'::jsonb)`,
    [documentId, spaceId, vaultId, revision, body, sha(body)],
  );
  await db.pool.query(
    `insert into knowledge_units(
       id,document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
       content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
       token_estimate,parent_unit_id,document_revision,permissions,locator,
       structural_order,container_only,embedding_eligible
     ) values($1,$2,$3,$4,'returns-0','PARAGRAPH',$5,$6,$7,$8,'ACTIVE',
              'HUMAN_REVIEWED','{}',20,null,$8,'{}'::jsonb,
              '{"kind":"markdown","startChar":0,"page":3}'::jsonb,1,false,true)`,
    [
      randomUUID(),
      documentId,
      spaceId,
      vaultId,
      ["Business returns"],
      body,
      sha(body),
      revision,
    ],
  );
  await db.pool.query(
    `insert into vault_index_revisions(
       space_id,vault_id,corpus_revision,lexical_revision,vector_revision,
       graph_revision,context_pack_revision,status,warnings
     ) values($1,$2,$3,$3,$3,$3,$3,'CONSISTENT','[]'::jsonb)`,
    [spaceId, vaultId, revision],
  );
  await addUser(adminId, adminToken, ["knowledge:read", "admin"]);
  await addUser(readerId, readerToken, ["knowledge:read"]);
}

describe.skipIf(!databaseUrl)("knowledge base retrieval settings", () => {
  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    db = new Postgres(databaseUrl!);
    await seed();
    const module = await import("../src/server.js");
    app = module.buildServer({});
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    for (const userId of [adminId, readerId]) {
      await db.pool.query("delete from audit_events where actor_id=$1", [
        userId,
      ]);
      await db.pool.query("delete from api_tokens where user_id=$1", [userId]);
    }
    await db.pool.query("delete from knowledge_units where vault_id=$1", [
      vaultId,
    ]);
    await db.pool.query("delete from knowledge_documents where vault_id=$1", [
      vaultId,
    ]);
    await db.pool.query("delete from vault_index_revisions where vault_id=$1", [
      vaultId,
    ]);
    await db.pool.query("delete from vault_memberships where vault_id=$1", [
      vaultId,
    ]);
    await db.pool.query("delete from context_packets where vault_id=$1", [
      vaultId,
    ]);
    await db.pool.query(
      "delete from retrieval_query_traces where space_id=$1",
      [spaceId],
    );
    await db.pool.query("delete from vaults where id=$1", [vaultId]);
    await db.pool.query("delete from memberships where space_id=$1", [spaceId]);
    await db.pool.query("delete from users where id = any($1::uuid[])", [
      [adminId, readerId],
    ]);
    await db.pool.query("delete from spaces where id=$1", [spaceId]);
    await db.pool.query("delete from organizations where id=$1", [
      organizationId,
    ]);
    await db.close();
  });

  it("rejects weights outside (0, 10] and unknown channels", async () => {
    for (const payload of [
      { hybrid: { weights: { lexical: 0 } } },
      { hybrid: { weights: { vector: 11 } } },
      { hybrid: { weights: { sparse: 1 } } },
      { hybrid: { fusion: "CONVEX" } },
    ]) {
      const response = await app.inject({
        method: "PUT",
        url: settingsUrl,
        headers: admin,
        payload,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe("INVALID_RETRIEVAL_SETTINGS");
    }
  });

  it("stores a knowledge base's own embedding model only when it is installed and sized as declared", async () => {
    const digest = "a".repeat(64);
    const realFetch = globalThis.fetch;
    // A loopback Ollama with one embedding model of 3 dimensions.
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith("http://127.0.0.1:11439"))
        return realFetch(input, init);
      if (url.endsWith("/api/tags"))
        return new Response(
          JSON.stringify({ models: [{ name: "bge-m3:latest", digest }] }),
        );
      const texts = (JSON.parse(String(init?.body)) as { input: string[] })
        .input;
      return new Response(
        JSON.stringify({
          data: texts.map((_, index) => ({ index, embedding: [0.6, 0.8, 0] })),
        }),
      );
    });
    const put = (embedding: Record<string, unknown>) =>
      app.inject({
        method: "PUT",
        url: settingsUrl,
        headers: admin,
        payload: { embedding },
      });
    const choice = {
      providerKind: "OLLAMA_LOCAL",
      model: "bge-m3:latest",
      modelDigest: digest,
      baseUrl: "http://127.0.0.1:11439",
    };
    try {
      const wrongDigest = await put({
        ...choice,
        modelDigest: "b".repeat(64),
        dimensions: 3,
      });
      expect(wrongDigest.statusCode).toBe(422);
      expect(wrongDigest.json().code).toBe("MODEL_DIGEST_MISMATCH");
      const wrongSize = await put({ ...choice, dimensions: 1024 });
      expect(wrongSize.statusCode).toBe(422);
      expect(wrongSize.json().code).toBe("EMBEDDING_MODEL_DIMENSIONS_MISMATCH");
      const remote = await put({
        ...choice,
        baseUrl: "http://10.0.0.5:11434",
        dimensions: 3,
      });
      expect(remote.statusCode).toBe(400);
      const stored = await put({ ...choice, dimensions: 3 });
      expect(stored.statusCode, stored.body).toBe(200);
      expect(stored.json()).toMatchObject({
        reindexRequired: true,
        settings: { embedding: { model: "bge-m3:latest", dimensions: 3 } },
      });
      const unchanged = await put({ ...choice, dimensions: 3 });
      expect(unchanged.json().reindexRequired).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
      await app.inject({
        method: "PUT",
        url: settingsUrl,
        headers: admin,
        payload: {},
      });
    }
  });

  it("lets a reader see the settings but not change them", async () => {
    const read = await app.inject({
      method: "GET",
      url: settingsUrl,
      headers: reader,
    });
    expect(read.statusCode).toBe(200);
    expect(read.json().capabilities.deploymentHybrid).toEqual({
      fusion: "WEIGHTED_RRF",
      weights: { exact: 3, lexical: 1.5, vector: 1, graph: 1.4 },
    });
    const write = await app.inject({
      method: "PUT",
      url: settingsUrl,
      headers: reader,
      payload: { hybrid: { weights: { lexical: 3 } } },
    });
    expect(write.statusCode).toBe(403);
  });

  it("returns the same hits without ranking traces in the BRIEF view", async () => {
    const run = (view?: string) =>
      app.inject({
        method: "POST",
        url: "/v1/search",
        headers: reader,
        payload: {
          spaceId,
          vaultId,
          query: "B2B returns",
          limit: 5,
          ...(view ? { view } : {}),
        },
      });
    const full = (await run()).json();
    const response = await run("BRIEF");
    expect(response.statusCode).toBe(200);
    const brief = response.json();
    expect(brief.view).toBe("BRIEF");
    expect(brief.retrievalOutcome).toBe(full.retrievalOutcome);
    expect(brief.hits.map((hit: { unitId: string }) => hit.unitId)).toEqual(
      full.hits.map((hit: { unitId: string }) => hit.unitId),
    );
    expect(brief.hits[0]).toMatchObject({
      documentId,
      title: "Business returns",
      path: "returns/business.md",
      trust: "HUMAN_REVIEWED",
      screening: "NOT_SCREENED",
    });
    expect(brief.hits[0].excerpt).toContain("14 calendar days");
    expect(brief.hits[0].fusionContributions).toBeUndefined();
    expect(brief.plan).toBeUndefined();
    expect(response.body.length).toBeLessThan((await run()).body.length / 2);
    const invalid = await run("TINY");
    expect(invalid.statusCode).toBe(400);
  });

  it("runs Search and Context with the knowledge base's hybrid fusion and reports it", async () => {
    const search = (headers: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: "/v1/search",
        headers,
        payload: { spaceId, vaultId, query: "B2B returns", limit: 5 },
      });
    const before = await search(reader);
    expect(before.statusCode).toBe(200);
    expect(before.json().fusion).toEqual({
      fusion: "WEIGHTED_RRF",
      weights: { exact: 3, lexical: 1.5, vector: 1, graph: 1.4 },
    });

    const update = await app.inject({
      method: "PUT",
      url: settingsUrl,
      headers: admin,
      payload: { hybrid: { weights: { lexical: 2.5, vector: 0.5 } } },
    });
    expect(update.statusCode).toBe(200);
    const audit = await db.pool.query(
      "select action from audit_events where actor_id=$1 and action='vault.retrieval_settings.update'",
      [adminId],
    );
    expect(audit.rowCount).toBeGreaterThan(0);

    const expected = {
      fusion: "WEIGHTED_RRF",
      weights: { exact: 3, lexical: 2.5, vector: 0.5, graph: 1.4 },
    };
    const after = await search(reader);
    expect(after.json().fusion).toEqual(expected);
    expect(
      after.json().hits.map((hit: { documentId: string }) => hit.documentId),
    ).toContain(documentId);
    // The page of the original file is exposed; internal offsets are not.
    expect(
      after
        .json()
        .hits.find(
          (hit: { documentId: string }) => hit.documentId === documentId,
        ).sourceLocation,
    ).toEqual({ page: 3 });

    const context = await app.inject({
      method: "POST",
      url: "/v1/context",
      headers: reader,
      payload: {
        spaceId,
        vaultId,
        query: "B2B returns",
        tokenBudget: 1024,
      },
    });
    expect(context.statusCode).toBe(200);
    expect(context.json().retrievalConfiguration.fusion).toEqual(expected);
  });

  describe("adaptive query transformation", () => {
    // Rewrites any query into the corpus vocabulary, counting its calls.
    const countingTransformer = () => {
      const calls: string[] = [];
      const transformer: QueryTransformerPort = {
        id: "test-corpus-vocabulary-v1",
        kind: "MULTI_QUERY",
        async transform(input) {
          calls.push(input.originalQuery);
          return {
            transformerId: "test-corpus-vocabulary-v1",
            originalQuery: input.originalQuery,
            variants: [
              {
                ordinal: 1,
                kind: "MULTI_QUERY",
                query: "business B2B orders returned calendar days",
                reason: "corpus vocabulary",
              },
            ],
          };
        },
      };
      return { transformer, calls };
    };
    const withServer = async (
      dependencies: Record<string, unknown>,
      run: (server: FastifyInstance) => Promise<void>,
    ) => {
      const module = await import("../src/server.js");
      const server = module.buildServer(dependencies);
      await server.ready();
      try {
        await run(server);
      } finally {
        await server.close();
      }
    };
    const search = (server: FastifyInstance, query: string) =>
      server.inject({
        method: "POST",
        url: "/v1/search",
        headers: reader,
        payload: { spaceId, vaultId, query, limit: 5 },
      });

    it("skips the transformer when the original query is supported", async () => {
      const { transformer, calls } = countingTransformer();
      await withServer(
        {
          queryTransformer: transformer,
          queryTransformMode: "ON_WEAK_RETRIEVAL",
        },
        async (server) => {
          const response = await search(server, "B2B returns");
          expect(response.statusCode).toBe(200);
          expect(response.json().retrievalOutcome).toBe("SUPPORTED");
          expect(response.json().correctiveRetrieval).toBeUndefined();
          expect(calls).toEqual([]);
        },
      );
    });

    it("runs one corrective pass when the original query admits nothing", async () => {
      const { transformer, calls } = countingTransformer();
      const query = "Rücksendefrist für Geschäftskunden in Tagen";
      await withServer(
        {
          queryTransformer: transformer,
          queryTransformMode: "ON_WEAK_RETRIEVAL",
        },
        async (server) => {
          const response = await search(server, query);
          expect(response.statusCode).toBe(200);
          const result = response.json();
          expect(calls).toEqual([query]);
          expect(result.correctiveRetrieval).toMatchObject({
            trigger: expect.stringMatching(
              /^NO_(ADMITTED_EVIDENCE|CANDIDATES)$/,
            ),
          });
          expect(result.warnings).toEqual(
            expect.arrayContaining([
              expect.stringMatching(/^CORRECTIVE_RETRIEVAL_APPLIED:/),
            ]),
          );
          // The rewritten query finds the document; admission still judges it
          // against the original question, so it may stay exploratory.
          expect(
            [...result.hits, ...result.exploratoryHits].map(
              (hit: { documentId: string }) => hit.documentId,
            ),
          ).toContain(documentId);
          expect(result.correctiveRetrieval.supported).toBe(
            result.retrievalOutcome === "SUPPORTED",
          );
        },
      );
    });

    it("transforms every query in ALWAYS mode", async () => {
      const { transformer, calls } = countingTransformer();
      await withServer(
        { queryTransformer: transformer, queryTransformMode: "ALWAYS" },
        async (server) => {
          const response = await search(server, "B2B returns");
          expect(response.statusCode).toBe(200);
          expect(response.json().correctiveRetrieval).toBeUndefined();
          expect(calls).toEqual(["B2B returns"]);
        },
      );
    });
  });
});
