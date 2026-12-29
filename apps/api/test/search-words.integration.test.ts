import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { Postgres, grantVaultMembership } from "@akp/postgres";

/**
 * A search with slips finds what the right words would, says what it
 * corrected, and what it offers never comes from a document that whoever
 * asks may not read.
 */

const databaseUrl = process.env.DATABASE_URL;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const organizationId = randomUUID();
const spaceId = randomUUID();
const vaultId = randomUUID();
const revision = `words-${randomUUID()}`;
const documents = {
  returns: {
    id: randomUUID(),
    path: "shared/returns.md",
    title: "Política de devoluciones",
    body: "La política de devoluciones acepta un reembolso durante treinta días. El pedido ERR-4471 fue la excepción.",
  },
  policies: {
    id: randomUUID(),
    path: "shared/billing.md",
    title: "Facturación electrónica",
    body: "La facturación se envía cada noche al organismo tributario y la política de cobros se revisa en enero.",
  },
  secret: {
    id: randomUUID(),
    path: "private/merger.md",
    title: "Proyecto Zarzaparrilla",
    body: "La fusión con Quetzalcorp se firma en marzo. Zarzaparrilla es su nombre reservado.",
  },
} as const;
const tokens = {
  all: randomBytes(32).toString("hex"),
  shared: randomBytes(32).toString("hex"),
};

let db: Postgres;
let app: FastifyInstance;

const post = async (
  url: string,
  payload: Record<string, unknown>,
  who: keyof typeof tokens = "shared",
) => {
  const response = await app.inject({
    method: "POST",
    url,
    headers: { authorization: `Bearer ${tokens[who]}` },
    payload: { spaceId, vaultId, ...payload },
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
};
const search = (
  query: string,
  rest: Record<string, unknown> = {},
  who?: keyof typeof tokens,
) => post("/v1/search", { query, ...rest }, who);
const suggest = async (text: string, who?: keyof typeof tokens) =>
  (
    (await post("/v1/search/suggestions", { text }, who)) as {
      suggestions: Array<{ kind: string; text: string; corrected?: boolean }>;
    }
  ).suggestions;
const found = (response: {
  hits: Array<{ documentId: string }>;
  exploratoryHits: Array<{ documentId: string }>;
}) => [
  ...new Set(
    [...response.hits, ...response.exploratoryHits].map(
      (hit) => hit.documentId,
    ),
  ),
];

beforeAll(async () => {
  if (!databaseUrl) return;
  db = new Postgres(databaseUrl);
  await db.pool.query(
    "insert into organizations(id,slug,name) values($1,$2,'Words')",
    [organizationId, `words-${organizationId.slice(0, 8)}`],
  );
  await db.pool.query(
    `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     values($1,$2,$3,'Words space','PRIVATE',$4)`,
    [
      spaceId,
      organizationId,
      `words-${spaceId.slice(0, 8)}`,
      `C:/akp/words/${spaceId}`,
    ],
  );
  await db.pool.query(
    `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                        vault_key,local_path,visibility,enabled)
     values($1,$2,$3,'Words vault',true,$4,$5,$3,'PRIVATE',true)`,
    [
      vaultId,
      spaceId,
      `C:/akp/words/${vaultId}`,
      revision,
      `words-${vaultId.slice(0, 8)}`,
    ],
  );
  for (const { id, path, title, body } of Object.values(documents)) {
    await db.pool.query(
      `insert into knowledge_documents(
         id,space_id,vault_id,path,external_id,aliases,title,type,lifecycle,
         trust_tier,current_revision,body_cache,frontmatter,layer,
         content_hash,token_estimate,raw_links
       ) values($1,$2,$3,$4,null,'{}',$5,'concept','ACTIVE','HUMAN_REVIEWED',
                $6,$7,'{}'::jsonb,'concept',$8,40,'[]'::jsonb)`,
      [id, spaceId, vaultId, path, title, revision, body, sha(body)],
    );
    await db.pool.query(
      `insert into knowledge_units(
         id,document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
         content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
         token_estimate,parent_unit_id,document_revision,permissions,locator,
         structural_order,container_only,embedding_eligible
       ) values($1,$2,$3,$4,'p-1','PARAGRAPH',$5,$6,$7,$8,'ACTIVE','HUMAN_REVIEWED',
                '{}',20,null,$8,'{}'::jsonb,'{}'::jsonb,1,false,true)`,
      [randomUUID(), id, spaceId, vaultId, [title], body, sha(body), revision],
    );
  }
  await db.pool.query(
    `insert into vault_index_revisions(
       space_id,vault_id,corpus_revision,lexical_revision,vector_revision,
       graph_revision,context_pack_revision,status,warnings
     ) values($1,$2,$3,$3,$3,$3,$3,'CONSISTENT','[]'::jsonb)`,
    [spaceId, vaultId, revision],
  );
  for (const [who, pathPrefix] of [
    ["all", null],
    ["shared", "shared"],
  ] as const) {
    const userId = randomUUID();
    await db.pool.query(
      "insert into users(id,email,display_name) values($1,$2,'Words reader')",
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
      pathPrefix,
      permissions: ["knowledge:read"],
    });
    await db.pool.query(
      "insert into api_tokens(user_id,token_hash,label,scopes) values($1,$2,'words',$3::jsonb)",
      [
        userId,
        sha(tokens[who]),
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
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const describeDb = databaseUrl ? describe : describe.skip;

describeDb("a search with slips", () => {
  it.each([
    ["politica de devoluciones", undefined],
    ["poltica de devoluciones", "política de devoluciones"],
    ["poltica de debolusiones", "política de devoluciones"],
    ["rembolso de un pedido", undefined],
  ])("finds the document asked for as %s", async (query, corrected) => {
    const response = await search(query);
    expect(found(response)[0]).toBe(documents.returns.id);
    if (!corrected) return;
    expect(response.understood).toMatchObject({
      asked: query,
      query: corrected,
    });
    expect(response.understood.corrections.length).toBeGreaterThan(0);
  });

  it("says nothing about a question without slips", async () => {
    expect((await search("política de devoluciones")).understood).toBe(
      undefined,
    );
  });

  it("searches the words as typed when asked to", async () => {
    const response = await search("poltica debolusiones", {
      exactWords: true,
    });
    expect(response.understood).toBe(undefined);
    expect(found(response)).toEqual([]);
  });

  it.each(["ERR-4472", '"poltica"', "`poltica`"])(
    "leaves %s as it is",
    async (query) => {
      expect((await search(query)).understood).toBe(undefined);
    },
  );

  it("says it in the short view and in a context packet too", async () => {
    const brief = await search("poltica de devoluciones", { view: "BRIEF" });
    expect(brief.understood.query).toBe("política de devoluciones");
    const packet = await post("/v1/context", {
      query: "poltica de devoluciones",
    });
    expect(packet).toMatchObject({
      query: "política de devoluciones",
      understood: { asked: "poltica de devoluciones" },
    });
    const compact = await post("/v1/context", {
      query: "poltica de devoluciones",
      packetMode: "COMPACT_AGENT_PACKET",
    });
    expect(compact.identity.understood.asked).toBe("poltica de devoluciones");
  });
});

describeDb("what is offered while somebody writes", () => {
  const texts = async (text: string, who?: keyof typeof tokens) =>
    (await suggest(text, who)).map((suggestion) => suggestion.text);

  it("goes on with the word, as the documents write it", async () => {
    expect(await texts("factur")).toContain("facturación");
  });

  it("corrects what is written before and at the end", async () => {
    expect(await texts("poltica")).toContain("política");
    expect(await texts("poltica de devolu")).toContain(
      "política de devoluciones",
    );
    expect(await suggest("poltica")).toContainEqual({
      kind: "WORDS",
      text: "política",
      corrected: true,
    });
  });

  it("offers a document by its name", async () => {
    expect(await suggest("devoluc")).toContainEqual({
      kind: "DOCUMENT",
      text: "Política de devoluciones",
      documentId: documents.returns.id,
    });
  });

  it("shows nothing of what may not be read", async () => {
    for (const text of ["zarza", "zarzaparrila", "quetzal", "Quetzalcorq"]) {
      expect((await texts(text, "all")).length, text).toBeGreaterThan(0);
      expect(await texts(text), text).toEqual([]);
    }
    const asked = await search("zarzaparrila");
    expect(JSON.stringify(asked)).not.toMatch(/zarzaparrilla/iu);
    expect((await search("zarzaparrila", {}, "all")).understood.query).toBe(
      "zarzaparrilla",
    );
  });

  it("asks for a sign-in and a readable base", async () => {
    const payload = { spaceId, vaultId, text: "poltica" };
    const url = "/v1/search/suggestions";
    expect(
      (await app.inject({ method: "POST", url, payload })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          payload: { ...payload, vaultId: randomUUID() },
          headers: { authorization: `Bearer ${tokens.shared}` },
        })
      ).statusCode,
    ).toBe(404);
  });
});
