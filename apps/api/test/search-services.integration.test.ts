/**
 * A base that gives its search to hosted services: what it is asked to choose
 * them, what is sent to them and what never is, and how the search goes on
 * without them. The services are a server that keeps all it receives.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  Postgres,
  grantVaultMembership,
  setPaidModelCallsLimit,
} from "@akp/postgres";
import {
  buildEmbeddingIndex,
  resumeVectorBuild,
  vaultEmbeddingProvider,
} from "@akp/indexing";
import { DeterministicEmbeddingAdapter } from "@akp/retrieval";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const databaseUrl = process.env.DATABASE_URL;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const organizationId = randomUUID();
const spaceId = randomUUID();
const vaultId = randomUUID();
const adminId = randomUUID();
const token = randomBytes(32).toString("hex");
const headers = { authorization: `Bearer ${token}` };
const revision = `services-${randomUUID()}`;
const settingsUrl = `/v1/vaults/${vaultId}/retrieval-settings`;
const KEY = "voyage-key-0123456789-only-for-voyage";
const VOYAGE = "https://api.voyageai.com/v1";

const OPEN = "Returns of an order are taken within fourteen days of delivery.";
const OTHER = "Returns of a gift are taken with the ticket of the order.";
const SECRET = "Returns of an order for Zebulon are never taken by agreement.";

let db: Postgres;
let app: FastifyInstance;
const sent: Array<{ url: string; key: string; body: any }> = [];
/** What the services answer instead of working. */
let broken: number | null = null;

/** The same text, the same vector; a question is near to all of them. */
const vectorOf = (text: string) =>
  Array.from({ length: 1024 }, (_, at) =>
    at === 0 ? 5 : at === (text.length % 1000) + 1 ? 1 : 0,
  );

const realFetch = globalThis.fetch;
async function services(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith("https://")) return realFetch(input, init);
  const body = JSON.parse(String(init?.body));
  const key = new Headers(init?.headers).get("authorization") ?? "";
  sent.push({ url, key, body });
  const answer = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status });
  if (key !== `Bearer ${KEY}`) return answer({ detail: `not ${key}` }, 401);
  if (broken) return answer({ detail: "out of order" }, broken);
  if (url === `${VOYAGE}/embeddings`)
    return answer({
      data: body.input.map((text: string, index: number) => ({
        index,
        embedding: vectorOf(text),
      })),
    });
  if (url === `${VOYAGE}/rerank`)
    return answer({
      data: body.documents.map((text: string, index: number) => ({
        index,
        relevance_score: text.includes("gift") ? 0.9 : 0.1,
      })),
    });
  return answer({}, 404);
}

const received = () => JSON.stringify(sent);
const put = (payload: Record<string, unknown>) =>
  app.inject({ method: "PUT", url: settingsUrl, headers, payload });
const get = async (url: string) =>
  (await app.inject({ method: "GET", url, headers })).json();
const search = async (
  query = "How long do returns of an order take?",
): Promise<any> => {
  const response = await app.inject({
    method: "POST",
    url: "/v1/search",
    headers,
    payload: { spaceId, vaultId, query },
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
};
const found = (result: any): any[] => [
  ...result.hits,
  ...result.exploratoryHits,
];
const generations = async () =>
  (
    await db.pool.query(
      `select model,status,(select count(*)::int from unit_embeddings e
                             where e.generation_id=g.id) vectors
         from embedding_generations g where vault_id=$1`,
      [vaultId],
    )
  ).rows;
const residency = (value: string) =>
  db.pool.query("update spaces set model_residency=$2 where id=$1", [
    spaceId,
    value,
  ]);
const waitForVectors = () =>
  db.pool.query(
    `update vault_index_revisions
        set warnings='["VECTOR_BUILD_PENDING"]'::jsonb where vault_id=$1`,
    [vaultId],
  );

const voyage = {
  embedding: {
    providerKind: "OPENAI_COMPATIBLE",
    baseUrl: VOYAGE,
    model: "voyage-4-large",
  },
  rerank: {
    enabled: true,
    candidates: 30,
    service: { baseUrl: VOYAGE, model: "rerank-3" },
  },
};

async function addDocument(
  name: string,
  body: string,
  order: number,
  source?: { residency: string; cost?: string },
) {
  const documentId = randomUUID();
  await db.pool.query(
    `insert into knowledge_documents(
       id,space_id,vault_id,path,external_id,aliases,title,type,lifecycle,
       trust_tier,current_revision,body_cache,frontmatter,layer,
       content_hash,token_estimate,raw_links
     ) values($1,$2,$3,$4,null,'{}',$5,'concept','ACTIVE','HUMAN_REVIEWED',$6,
              $7,'{}'::jsonb,'concept',$8,30,'[]'::jsonb)`,
    [
      documentId,
      spaceId,
      vaultId,
      `${name}.md`,
      `Returns ${name}`,
      revision,
      body,
      sha(body),
    ],
  );
  await db.pool.query(
    `insert into knowledge_units(
       id,document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
       content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
       token_estimate,parent_unit_id,document_revision,permissions,locator,
       structural_order,container_only,embedding_eligible
     ) values($1,$2,$3,$4,$5,'PARAGRAPH','{}',$6,$7,$8,'ACTIVE',
              'HUMAN_REVIEWED','{}',20,null,$8,'{}'::jsonb,
              '{"kind":"markdown","startChar":0}'::jsonb,$9,false,true)`,
    [
      randomUUID(),
      documentId,
      spaceId,
      vaultId,
      name,
      body,
      sha(body),
      revision,
      order,
    ],
  );
  if (!source) return;
  const sourceId = randomUUID();
  const evidenceId = randomUUID();
  await db.pool.query(
    `insert into sources(id,space_id,vault_id,title,source_uri,media_type,
                         sha256,byte_size,object_key,status,metadata,
                         model_residency,model_cost_policy)
     values($1,$2,$3,$4,$5,'text/plain',$6,10,$7,'ACTIVE','{}'::jsonb,$8,$9)`,
    [
      sourceId,
      spaceId,
      vaultId,
      name,
      `file:///${sourceId}.txt`,
      sha(sourceId),
      `sha256/${sha(sourceId)}`,
      source.residency,
      source.cost ?? "PAID_ALLOWED",
    ],
  );
  await db.pool.query(
    `insert into evidence(id,space_id,vault_id,source_id,locator,content_hash,
                          review_status)
     values($1,$2,$3,$4,'{"page":1}'::jsonb,$5,'APPROVED')`,
    [evidenceId, spaceId, vaultId, sourceId, sha(body)],
  );
  await db.pool.query(
    "insert into document_evidence(document_id,evidence_id) values($1,$2)",
    [documentId, evidenceId],
  );
}

describe.skipIf(!databaseUrl)("a base searched with hosted services", () => {
  beforeAll(async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("AKP_VECTOR_ENABLED", "true");
    vi.stubEnv("AKP_CREDENTIALS_KEY", "ab".repeat(32));
    vi.stubGlobal("fetch", services);
    db = new Postgres(databaseUrl!);
    await db.pool.query(
      "insert into organizations(id,slug,name) values($1,$2,'Services')",
      [organizationId, `services-${organizationId.slice(0, 8)}`],
    );
    await db.pool.query(
      `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
       values($1,$2,$3,'Services space','TEAM','')`,
      [spaceId, organizationId, `services-${spaceId.slice(0, 8)}`],
    );
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                          vault_key,local_path,visibility,enabled)
       values($1,$2,$3,'Returns',true,$4,$5,$3,'TEAM',true)`,
      [
        vaultId,
        spaceId,
        `/tmp/services-${vaultId}`,
        revision,
        `services-${vaultId.slice(0, 8)}`,
      ],
    );
    await addDocument("orders", OPEN, 1, { residency: "EXTERNAL_ALLOWED" });
    await addDocument("gifts", OTHER, 2);
    await addDocument("zebulon", SECRET, 3, { residency: "LOCAL_ONLY" });
    await addDocument("free", `${SECRET} Free.`, 4, {
      residency: "EXTERNAL_ALLOWED",
      cost: "NO_PAID",
    });
    await db.pool.query(
      `insert into vault_index_revisions(
         space_id,vault_id,corpus_revision,lexical_revision,
         graph_revision,context_pack_revision,status,warnings
       ) values($1,$2,$3,$3,$3,$3,'DEGRADED','[]'::jsonb)`,
      [spaceId, vaultId, revision],
    );
    await db.pool.query(
      "insert into users(id,email,display_name) values($1,$2,'Admin')",
      [adminId, `${adminId}@example.test`],
    );
    await db.pool.query(
      "insert into memberships(user_id,space_id,role) values($1,$2,'ADMIN')",
      [adminId, spaceId],
    );
    const permissions = ["knowledge:read", "admin"];
    await grantVaultMembership(db, {
      userId: adminId,
      vaultId,
      role: "ADMIN",
      pathPrefix: null,
      permissions,
    });
    await db.pool.query(
      `insert into api_tokens(user_id,token_hash,label,scopes)
       values($1,$2,'services',$3::jsonb)`,
      [
        adminId,
        sha(token),
        JSON.stringify({
          spaces: [{ spaceId, pathPrefix: null, permissions }],
        }),
      ],
    );
    // The index in use before anybody chooses a service.
    await buildEmbeddingIndex(db, {
      spaceId,
      vaultId,
      corpusRevision: revision,
      provider: new DeterministicEmbeddingAdapter(),
      activate: true,
    });
    app = (await import("../src/server.js")).buildServer({});
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await db.pool.query("delete from audit_events where actor_id=$1", [
      adminId,
    ]);
    await db.close();
  });

  it("sends a key nowhere but to a known service of a space that lets it", async () => {
    const elsewhere = await put({
      ...voyage,
      embedding: { ...voyage.embedding, baseUrl: "https://elsewhere.test/v1" },
      apiKeys: { embedding: KEY },
    });
    expect(elsewhere.json()).toEqual({ code: "ENDPOINT_NOT_ALLOWED" });
    // It puts in order, but is no service of vectors.
    const other = await put({
      embedding: {
        ...voyage.embedding,
        baseUrl: "https://api.cohere.com/v2",
      },
      apiKeys: { embedding: KEY },
    });
    expect(other.json()).toEqual({ code: "ENDPOINT_NOT_ALLOWED" });
    await residency("LOCAL_ONLY");
    const local = await put({ ...voyage, apiKeys: { embedding: KEY } });
    expect(local.statusCode).toBe(400);
    expect(local.json()).toEqual({ code: "MODEL_RESIDENCY_FORBIDS_PROVIDER" });
    await residency("EXTERNAL_ALLOWED");
    expect(sent).toEqual([]);
  });

  it("does not keep a choice without a key, or with one that is refused", async () => {
    expect((await put(voyage)).json()).toEqual({ code: "MODEL_KEY_REQUIRED" });
    const refused = await put({
      ...voyage,
      apiKeys: { embedding: "another-key-altogether" },
    });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toEqual({ code: "MODEL_KEY_REFUSED" });
    expect(await get(settingsUrl)).toMatchObject({
      settings: {},
      serviceKeys: [],
    });
    sent.length = 0;
  });

  it("keeps one key for both parts, sealed, and never gives it back", async () => {
    const saved = await put({ ...voyage, apiKeys: { embedding: KEY } });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({
      settings: { embedding: { dimensions: 1024 }, rerank: voyage.rerank },
      serviceKeys: [{ baseUrl: VOYAGE }],
      keptHere: 2,
      reindexRequired: true,
    });
    // They were asked about words of ours, not of the documents.
    expect(sent.map(({ url }) => url)).toEqual([
      `${VOYAGE}/embeddings`,
      `${VOYAGE}/rerank`,
    ]);
    expect(received()).not.toContain("Returns");
    const kept = await db.pool.query(
      `select row_to_json(p)::text said,
              encode(p.sealed,'escape') sealed
         from provider_credentials p where space_id=$1`,
      [spaceId],
    );
    const audited = await db.pool.query(
      "select row_to_json(a)::text said from audit_events a where actor_id=$1",
      [adminId],
    );
    expect(kept.rows).toHaveLength(1);
    expect(audited.rows.length).toBeGreaterThan(0);
    const roles = await get(`/v1/spaces/${spaceId}/model-roles`);
    for (const said of [saved.body, kept.rows, audited.rows, roles])
      expect(JSON.stringify(said)).not.toContain(KEY);
    // The same settings again need no key and ask nobody.
    sent.length = 0;
    expect((await put(voyage)).statusCode).toBe(200);
    expect(sent).toEqual([]);
  });

  it("searches with the index in use until the new one is whole", async () => {
    broken = 400;
    await waitForVectors();
    await resumeVectorBuild(db, { sliceMs: 60_000 });
    broken = null;
    expect(await generations()).toEqual(
      expect.arrayContaining([
        { model: "hash-projection", status: "ACTIVE", vectors: 4 },
        { model: "voyage-4-large", status: "FAILED", vectors: 0 },
      ]),
    );
    const { failingModels } = await get("/v1/operator/health");
    expect(failingModels).toEqual([
      expect.objectContaining({
        vaultId,
        role: "EMBEDDING",
        model: "voyage-4-large",
        lastError: "MODEL_PROVIDER_400",
      }),
    ]);
    sent.length = 0;
    const result = await search();
    expect(result.channels).toContain("vector");
    // The question went to the model of the index in use, not to the new one.
    expect(sent.map(({ url }) => url)).toEqual([`${VOYAGE}/rerank`]);
  });

  it("does not send what its source keeps here, and says how much", async () => {
    sent.length = 0;
    await waitForVectors();
    expect(await resumeVectorBuild(db, { sliceMs: 60_000 })).toMatchObject({
      finished: true,
    });
    expect(await generations()).toEqual(
      expect.arrayContaining([
        { model: "voyage-4-large", status: "ACTIVE", vectors: 2 },
      ]),
    );
    expect(sent.flatMap(({ body }) => body.input).sort()).toEqual([
      OTHER,
      OPEN,
    ]);
    expect(received()).not.toContain("Zebulon");
    expect(await get(settingsUrl)).toMatchObject({
      indexedEmbedding: { model: "voyage-4-large", dimensions: 1024 },
      keptHere: 2,
    });

    // It is found by its words, and stays out of what is put in order.
    sent.length = 0;
    const result = await search("Returns of an order for Zebulon");
    expect(result.warnings.join()).not.toMatch(/UNAVAILABLE|FALLBACK/u);
    const titles = found(result).map(({ title }) => title);
    expect(titles).toContain("Returns zebulon");
    expect(titles.indexOf("Returns gifts")).toBeLessThan(
      titles.indexOf("Returns orders"),
    );
    const asked = sent.find(({ url }) => url.endsWith("/embeddings"))!;
    expect(asked.body).toMatchObject({
      input_type: "query",
      model: "voyage-4-large",
    });
    const ordered = sent.filter(({ url }) => url.endsWith("/rerank"));
    expect(ordered).toHaveLength(1);
    expect(ordered[0]!.body.documents).toHaveLength(2);
    expect(JSON.stringify(ordered[0]!.body.documents)).not.toContain("Zebulon");
  });

  it("goes on without them at the limit of the month, and says it", async () => {
    const { paidCalls, searchServices } = await get(
      `/v1/spaces/${spaceId}/model-roles`,
    );
    expect(paidCalls.calls).toBeGreaterThan(2);
    expect(searchServices.inUse).toMatchObject([
      { vaultId, role: "EMBEDDING", failing: false },
      { vaultId, role: "RERANKER", failing: false },
    ]);
    await setPaidModelCallsLimit(db, { spaceId, limit: 1 });
    sent.length = 0;
    const result = await search();
    expect(sent).toEqual([]);
    expect(found(result).length).toBeGreaterThan(0);
    expect(result.degraded).toBe(true);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        `VECTOR_PROVIDER_UNAVAILABLE:${vaultId}`,
        "RERANKER_FALLBACK:PROVIDER_ERROR",
      ]),
    );
    const { failingModels } = await get("/v1/operator/health");
    expect(
      failingModels.map(({ role, lastError }: any) => [role, lastError]).sort(),
    ).toEqual([
      ["EMBEDDING", "MODEL_LIMIT_REACHED"],
      ["RERANKER", "MODEL_LIMIT_REACHED"],
    ]);
    await setPaidModelCallsLimit(db, { spaceId, limit: null });
  });

  it("sends nothing from the moment the space keeps its texts here", async () => {
    await residency("LOCAL_ONLY");
    sent.length = 0;
    expect(found(await search()).length).toBeGreaterThan(0);
    await expect(
      vaultEmbeddingProvider(db, vaultId).then((provider) =>
        provider!.embed([OPEN], "passage"),
      ),
    ).rejects.toThrow("MODEL_RESIDENCY_FORBIDS_PROVIDER");
    expect(sent).toEqual([]);
    await residency("EXTERNAL_ALLOWED");
  });

  it("keeps the key while the index in use needs it, and then forgets it", async () => {
    expect((await put({})).json()).toMatchObject({
      serviceKeys: [{ baseUrl: VOYAGE }],
      reindexRequired: true,
    });
    sent.length = 0;
    await search();
    expect(sent.map(({ url }) => url)).toEqual([`${VOYAGE}/embeddings`]);
    await buildEmbeddingIndex(db, {
      spaceId,
      vaultId,
      corpusRevision: revision,
      provider: new DeterministicEmbeddingAdapter(),
      activate: true,
    });
    expect((await get(settingsUrl)).serviceKeys).toEqual([]);
    const left = await db.pool.query(
      "select 1 from provider_credentials where space_id=$1",
      [spaceId],
    );
    expect(left.rowCount).toBe(0);
  });
});
