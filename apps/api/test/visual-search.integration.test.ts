import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { Postgres, grantVaultMembership } from "@akp/postgres";

/**
 * Visual channel (ADR 0008): a question whose words appear nowhere in the
 * extracted text still finds the document whose rendered page looks like it,
 * within the caller's scope, and the channel is off unless enabled.
 */

const databaseUrl = process.env.DATABASE_URL;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const organizationId = randomUUID();
const spaceId = randomUUID();
const vaultId = randomUUID();
const sourceId = randomUUID();
const documentId = randomUUID();
const revision = `visual-${randomUUID()}`;
const readerId = randomUUID();
const scopedId = randomUUID();
const readerToken = randomBytes(32).toString("hex");
const scopedToken = randomBytes(32).toString("hex");
const documentPath = "sources/network-design.md";
const pageText = [
  "Figure 3 shows the edge layer in front of the services.",
  "Requests from partners enter through a single gateway.",
];
// The query names what the picture shows; the extracted text never does.
const query = "topology picture with load balancer boxes";

let db: Postgres;
let app: FastifyInstance;
let extractor: Server;
const previous = {
  enabled: process.env.AKP_VISUAL_ENABLED,
  url: process.env.AKP_EXTRACTOR_URL,
};

beforeAll(async () => {
  if (!databaseUrl) return;
  db = new Postgres(databaseUrl);
  extractor = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const texts = (JSON.parse(body) as { texts: string[] }).texts;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          descriptor: {
            provider: "test",
            model: "visual-test",
            modelRevision: "1",
            dimensions: 3,
          },
          // Queries about diagrams point at page 1's image vector.
          vectors: texts.map((text) =>
            /topology|diagram|picture/u.test(text) ? [1, 0, 0] : [0, 0, 1],
          ),
          plainLikeness: texts.map(() => 0),
        }),
      );
    });
  });
  await new Promise<void>((resolve) =>
    extractor.listen(0, "127.0.0.1", resolve),
  );
  process.env.AKP_EXTRACTOR_URL = `http://127.0.0.1:${(extractor.address() as AddressInfo).port}`;

  await db.pool.query(
    "insert into organizations(id,slug,name) values($1,$2,'Visual')",
    [organizationId, `visual-${organizationId.slice(0, 8)}`],
  );
  await db.pool.query(
    `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     values($1,$2,$3,'Visual space','PRIVATE',$4)`,
    [
      spaceId,
      organizationId,
      `visual-${spaceId.slice(0, 8)}`,
      `C:/akp/visual/${spaceId}`,
    ],
  );
  await db.pool.query(
    `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                        vault_key,local_path,visibility,enabled)
     values($1,$2,$3,'Visual vault',true,$4,$5,$3,'PRIVATE',true)`,
    [
      vaultId,
      spaceId,
      `C:/akp/visual/${vaultId}`,
      revision,
      `visual-${vaultId.slice(0, 8)}`,
    ],
  );
  await db.pool.query(
    `insert into sources(id,space_id,vault_id,title,source_uri,media_type,sha256,
                         byte_size,object_key,metadata,model_residency,status)
     values($1,$2,$3,'network-design.pdf','akp-upload:x','application/pdf',$4,10,$5,
            '{}'::jsonb,'EXTERNAL_ALLOWED','STAGED')`,
    [sourceId, spaceId, vaultId, sha(sourceId), `sha256/${sha(sourceId)}`],
  );
  const body = `# Network design\n\n${pageText.join("\n\n")}`;
  await db.pool.query(
    `insert into knowledge_documents(
       id,space_id,vault_id,path,external_id,aliases,title,type,lifecycle,
       trust_tier,current_revision,body_cache,frontmatter,layer,
       content_hash,token_estimate,raw_links
     ) values($1,$2,$3,$4,null,'{}','Network design','concept','ACTIVE','HUMAN_REVIEWED',
              $5,$6,'{}'::jsonb,'source',$7,40,'[]'::jsonb)`,
    [documentId, spaceId, vaultId, documentPath, revision, body, sha(body)],
  );
  for (const [index, paragraph] of pageText.entries())
    await db.pool.query(
      `insert into knowledge_units(
         id,document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
         content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
         token_estimate,parent_unit_id,document_revision,permissions,locator,
         structural_order,container_only,embedding_eligible
       ) values($1,$2,$3,$4,$5,'PARAGRAPH',$6,$7,$8,$9,'ACTIVE','HUMAN_REVIEWED',
                $10,20,null,$9,'{}'::jsonb,$11::jsonb,$12,false,true)`,
      [
        randomUUID(),
        documentId,
        spaceId,
        vaultId,
        `p-${index}`,
        ["Network design"],
        paragraph,
        sha(paragraph),
        revision,
        [sourceId],
        JSON.stringify({ page: 1 }),
        index + 1,
      ],
    );
  for (const [page, vector] of [
    [1, "[1,0,0]"],
    [2, "[0,1,0]"],
    [3, "[0.9,0.1,0]"],
  ] as const)
    await db.pool.query(
      `insert into visual_page_embeddings(
         space_id,vault_id,source_id,source_sha256,page,width,height,image_sha256,
         image_object_key,provider,model,model_revision,dimensions,embedding)
       values($1,$2,$3,$4,$5,1240,1754,$6,$7,'test','visual-test','1',3,$8::vector)`,
      [
        spaceId,
        vaultId,
        sourceId,
        sha(sourceId),
        page,
        sha(`${page}`),
        `img/${page}`,
        vector,
      ],
    );
  await db.pool.query(
    `insert into vault_index_revisions(
       space_id,vault_id,corpus_revision,lexical_revision,vector_revision,
       graph_revision,context_pack_revision,status,warnings
     ) values($1,$2,$3,$3,$3,$3,$3,'CONSISTENT','[]'::jsonb)`,
    [spaceId, vaultId, revision],
  );
  for (const [userId, token, prefix] of [
    [readerId, readerToken, null],
    [scopedId, scopedToken, "other"],
  ] as const) {
    await db.pool.query(
      "insert into users(id,email,display_name) values($1,$2,'Visual reader')",
      [userId, `${userId}@example.test`],
    );
    await db.pool.query(
      "insert into memberships(user_id,space_id,role,path_prefix) values($1,$2,'VIEWER',null)",
      [userId, spaceId],
    );
    await grantVaultMembership(db, {
      userId,
      vaultId,
      role: "VIEWER",
      pathPrefix: prefix,
      permissions: ["knowledge:read"],
    });
    await db.pool.query(
      `insert into api_tokens(user_id,token_hash,label,scopes) values($1,$2,'visual',$3::jsonb)`,
      [
        userId,
        sha(token),
        JSON.stringify({
          spaces: [
            { spaceId, pathPrefix: null, permissions: ["knowledge:read"] },
          ],
        }),
      ],
    );
  }
  const module = await import("../src/server.js");
  app = module.buildServer();
});

afterAll(async () => {
  await app?.close();
  extractor?.close();
  if (db) {
    await db.pool.query(
      "delete from visual_page_embeddings where vault_id=$1",
      [vaultId],
    );
    await db.pool.query("update vaults set enabled=false where id=$1", [
      vaultId,
    ]);
    await db.close();
  }
  for (const [key, value] of [
    ["AKP_VISUAL_ENABLED", previous.enabled],
    ["AKP_EXTRACTOR_URL", previous.url],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const search = (token: string) =>
  app.inject({
    method: "POST",
    url: "/v1/search",
    headers: { authorization: `Bearer ${token}` },
    payload: { spaceId, vaultId, query, limit: 5 },
  });

type Body = {
  hits: Array<{ documentId: string; excerpt: string; warnings?: string[] }>;
  exploratoryHits: Array<{ documentId: string; warnings?: string[] }>;
};
const all = (body: Body) => [...body.hits, ...body.exploratoryHits];

describe.skipIf(!databaseUrl)("visual search channel", () => {
  it("is off unless enabled", async () => {
    delete process.env.AKP_VISUAL_ENABLED;
    const response = await search(readerToken);
    expect(response.statusCode, response.body).toBe(200);
    expect(
      all(response.json() as Body).some((hit) =>
        hit.warnings?.some((warning) =>
          warning.startsWith("VISUAL_PAGE_MATCH"),
        ),
      ),
    ).toBe(false);
  });

  it("finds a page by what it shows, as a hit on its extracted document", async () => {
    process.env.AKP_VISUAL_ENABLED = "true";
    const response = await search(readerToken);
    expect(response.statusCode, response.body).toBe(200);
    const hit = all(response.json() as Body).find((entry) =>
      entry.warnings?.includes(`VISUAL_PAGE_MATCH:${sourceId}:1`),
    );
    expect(hit, response.body).toMatchObject({
      documentId,
      sourceLocation: { page: 1 },
      lookAtOriginal: "PICTURE",
    });
    // Another page of it that looks alike too, though nothing was read there.
    const second = all(response.json() as Body).find((entry) =>
      entry.warnings?.includes(`VISUAL_PAGE_MATCH:${sourceId}:3`),
    );
    expect(second, response.body).toMatchObject({
      documentId,
      sourceLocation: { page: 3 },
      excerpt: expect.stringContaining("Page 3 has nothing written"),
    });
  });

  it("never returns a page outside the caller's scope", async () => {
    process.env.AKP_VISUAL_ENABLED = "true";
    const response = await search(scopedToken);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toContain(documentId);
  });
});
