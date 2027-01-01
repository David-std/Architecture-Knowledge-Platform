import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  Postgres,
  grantVaultMembership,
  registerSourceConnector,
} from "@akp/postgres";

/**
 * An API token may be given for some of the spaces of its person. What the
 * person can do in the others is not for the token.
 */
const admin = "00000000-0000-0000-0000-000000000002";
const token = `space-scope-${randomUUID()}`;
const headers = { authorization: `Bearer ${token}` };
const organizationId = randomUUID();
const inside = { spaceId: randomUUID(), vaultId: randomUUID() };
const outside = { spaceId: randomUUID(), vaultId: randomUUID() };
const documentId = randomUUID();
let connectorId = "";
let app: FastifyInstance;
let db: Postgres;

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  db = new Postgres(process.env.DATABASE_URL!);
  await db.pool.query(
    "insert into organizations(id,slug,name) values($1,$2,'Scope')",
    [organizationId, `scope-${organizationId}`],
  );
  for (const { spaceId, vaultId } of [inside, outside]) {
    await db.pool.query(
      `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
       values($1::uuid,$2,$1::text,'Scope','PRIVATE',$1::text)`,
      [spaceId, organizationId],
    );
    await db.pool.query(
      "insert into memberships(user_id,space_id,role) values($1,$2,'ADMIN')",
      [admin, spaceId],
    );
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,vault_key,local_path,visibility)
       values($1::uuid,$2,$1::text,'Scope',true,'rev-1',$1::text,$1::text,'PRIVATE')`,
      [vaultId, spaceId],
    );
    await grantVaultMembership(db, { userId: admin, vaultId, role: "ADMIN" });
  }
  await db.pool.query(
    `insert into knowledge_documents(
       id,space_id,vault_id,external_id,path,title,type,lifecycle,trust_tier,
       content_hash,current_revision,body_cache,frontmatter
     ) values($1::uuid,$2,$3,$1::text,'rule.md','Rule','rule','active',
              'HUMAN_REVIEWED',$4,'rev-1','Text','{}'::jsonb)`,
    [documentId, outside.spaceId, outside.vaultId, "a".repeat(64)],
  );
  connectorId = String(
    (
      await registerSourceConnector(db, {
        ...outside,
        connectorKey: "github",
        sourceSystem: "github",
        connectorMode: "PROVIDER_PULL",
        credentialRef: "AKP_TEST_TOKEN",
        providerConfig: { repositories: ["acme/one"] },
        descriptor: { sourceSystem: "github" },
      })
    ).id,
  );
  await db.pool.query(
    "insert into api_tokens(user_id,token_hash,label,scopes) values($1,$2,'space scope',$3::jsonb)",
    [
      admin,
      createHash("sha256").update(token).digest("hex"),
      JSON.stringify({
        spaces: [
          {
            spaceId: inside.spaceId,
            pathPrefix: null,
            permissions: [
              "knowledge:read",
              "source:read",
              "knowledge:review",
              "admin",
            ],
          },
        ],
      }),
    ],
  );
  const { buildServer } = await import("../src/server.js");
  app = buildServer();
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db.pool.query("delete from api_tokens where label='space scope'");
  for (const { spaceId, vaultId } of [inside, outside]) {
    await db.pool.query(
      "delete from source_connector_registrations where vault_id=$1",
      [vaultId],
    );
    await db.pool.query("delete from knowledge_documents where vault_id=$1", [
      vaultId,
    ]);
    // The audit is never deleted, nor what it names: nobody reaches it.
    await db.pool.query("delete from memberships where space_id=$1", [spaceId]);
  }
  await db.close();
});

const asked = (vault: typeof inside) =>
  [
    ["GET", `/v1/vaults/${vault.vaultId}/screening`],
    ["GET", `/v1/vaults/${vault.vaultId}/retrieval-settings`],
    ["PUT", `/v1/vaults/${vault.vaultId}/retrieval-settings`, {}],
    [
      "GET",
      `/v1/tool-connections?spaceId=${vault.spaceId}&vaultId=${vault.vaultId}`,
    ],
    [
      "GET",
      `/v1/ticket-write-back/intents?spaceId=${vault.spaceId}&vaultId=${vault.vaultId}`,
    ],
    [
      "GET",
      `/v1/assurance/runs?spaceId=${vault.spaceId}&vaultId=${vault.vaultId}`,
    ],
  ] as const;

const ask = async ([method, url, payload]: readonly [
  "GET" | "PUT" | "POST",
  string,
  object?,
]) =>
  (
    await app.inject({
      method,
      url,
      headers: { ...headers, "idempotency-key": randomUUID() },
      ...(payload ? { payload } : {}),
    })
  ).statusCode;

it("reaches the vaults of the space it is for", async () => {
  for (const request of asked(inside))
    expect(await ask(request), request[1]).toBe(200);
});

it("does not reach those of another space of the same person", async () => {
  const requests = [
    ...asked(outside),
    [
      "POST",
      `/v1/documents/${documentId}/screening-override`,
      { outcome: "CLEAR", note: "not mine" },
    ],
    ["GET", `/v1/source-connectors/${connectorId}/write-back`],
    ["PUT", `/v1/tool-connections/${connectorId}`, { active: false }],
    [
      "POST",
      "/v1/source-connectors/providers",
      {
        ...outside,
        connectorKey: "other",
        provider: "github",
        credentialRef: "AKP_TEST_TOKEN",
        repositories: ["acme/two"],
      },
    ],
  ] as const;
  const reached: string[] = [];
  for (const request of requests) {
    const status = await ask(request);
    if (status !== 403 && status !== 404)
      reached.push(`${status} ${request[0]} ${request[1]}`);
  }
  expect(reached).toEqual([]);
});
