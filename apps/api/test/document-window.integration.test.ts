/**
 * Reading a bounded passage around a search hit's unit: the passage holds the
 * unit, honours vault path scope, and a unit of another document is not found.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { Postgres, grantVaultMembership } from "@akp/postgres";

const databaseUrl = process.env.DATABASE_URL;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

const organizationId = randomUUID();
const spaceId = randomUUID();
const vaultId = randomUUID();
const revision = `window-${randomUUID()}`;
const readerId = randomUUID();
const scopedId = randomUUID();
const readerToken = randomBytes(32).toString("hex");
const scopedToken = randomBytes(32).toString("hex");
const reader = { authorization: `Bearer ${readerToken}` };
const scoped = { authorization: `Bearer ${scopedToken}` };

const lines = Array.from(
  { length: 120 },
  (_, index) => `Line ${index + 1}: ${"detail ".repeat(6)}`,
);
const body = lines.join("\n");
const documents = {
  open: { id: randomUUID(), unit: randomUUID(), path: "open/guide.md" },
  closed: { id: randomUUID(), unit: randomUUID(), path: "closed/guide.md" },
};

let db: Postgres;
let app: FastifyInstance;

async function addUser(
  userId: string,
  token: string,
  pathPrefix: string | null,
): Promise<void> {
  const permissions = ["knowledge:read"];
  await db.pool.query(
    "insert into users(id,email,display_name) values($1,$2,'Window user')",
    [userId, `${userId}@example.test`],
  );
  await db.pool.query(
    "insert into memberships(user_id,space_id,role) values($1,$2,'VIEWER')",
    [userId, spaceId],
  );
  await grantVaultMembership(db, {
    userId,
    vaultId,
    role: "VIEWER",
    pathPrefix,
    permissions,
  });
  await db.pool.query(
    `insert into api_tokens(user_id,token_hash,label,scopes)
     values($1,$2,'window',$3::jsonb)`,
    [
      userId,
      sha(token),
      JSON.stringify({ spaces: [{ spaceId, pathPrefix, permissions }] }),
    ],
  );
}

async function seed(): Promise<void> {
  await db.pool.query(
    "insert into organizations(id,slug,name) values($1,$2,'Window')",
    [organizationId, `window-${organizationId.slice(0, 8)}`],
  );
  await db.pool.query(
    `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     values($1,$2,$3,'Window space','TEAM','')`,
    [spaceId, organizationId, `window-${spaceId.slice(0, 8)}`],
  );
  await db.pool.query(
    `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                        vault_key,local_path,visibility,enabled)
     values($1,$2,$3,'Guides',true,$4,$5,$3,'TEAM',true)`,
    [
      vaultId,
      spaceId,
      `/tmp/window-${vaultId}`,
      revision,
      `window-${vaultId.slice(0, 8)}`,
    ],
  );
  for (const document of Object.values(documents)) {
    await db.pool.query(
      `insert into knowledge_documents(
         id,space_id,vault_id,path,external_id,aliases,title,type,lifecycle,
         trust_tier,current_revision,body_cache,frontmatter,layer,
         content_hash,token_estimate,raw_links
       ) values($1,$2,$3,$4,null,'{}','Guide','concept','ACTIVE',
                'HUMAN_REVIEWED',$5,$6,'{}'::jsonb,'concept',$7,900,'[]'::jsonb)`,
      [document.id, spaceId, vaultId, document.path, revision, body, sha(body)],
    );
    const unitBody = lines.slice(59, 61).join("\n");
    await db.pool.query(
      `insert into knowledge_units(
         id,document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
         content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
         token_estimate,parent_unit_id,document_revision,permissions,locator,
         structural_order,container_only,embedding_eligible
       ) values($1,$2,$3,$4,'guide-60','PARAGRAPH',$5,$6,$7,$8,'ACTIVE',
                'HUMAN_REVIEWED','{}',20,null,$8,'{}'::jsonb,
                '{"kind":"markdown","sourceStartLine":60,"sourceEndLine":61}'::jsonb,
                1,false,true)`,
      [
        document.unit,
        document.id,
        spaceId,
        vaultId,
        ["Guide", "Details"],
        unitBody,
        sha(unitBody),
        revision,
      ],
    );
  }
  await addUser(readerId, readerToken, null);
  await addUser(scopedId, scopedToken, "open/");
}

const windowUrl = (documentId: string, unitId: string, query = "") =>
  `/v1/documents/${documentId}/units/${unitId}/window${query}`;

describe.skipIf(!databaseUrl)("document unit window", () => {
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
    for (const userId of [readerId, scopedId]) {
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
    await db.pool.query("delete from vault_memberships where vault_id=$1", [
      vaultId,
    ]);
    await db.pool.query("delete from vaults where id=$1", [vaultId]);
    await db.pool.query("delete from memberships where space_id=$1", [spaceId]);
    await db.pool.query("delete from users where id = any($1::uuid[])", [
      [readerId, scopedId],
    ]);
    await db.pool.query("delete from spaces where id=$1", [spaceId]);
    await db.pool.query("delete from organizations where id=$1", [
      organizationId,
    ]);
    await db.close();
  });

  it("returns whole lines around the unit within the requested size", async () => {
    const response = await app.inject({
      method: "GET",
      url: windowUrl(documents.open.id, documents.open.unit, "?chars=600"),
      headers: reader,
    });
    expect(response.statusCode).toBe(200);
    const window = response.json();
    expect(window.text).toContain(lines[59]);
    expect(window.text).toContain(lines[60]);
    expect(window.text.length).toBeLessThanOrEqual(600);
    expect(window.text.startsWith("Line ")).toBe(true);
    expect(window.startLine).toBeLessThanOrEqual(60);
    expect(window.endLine).toBeGreaterThanOrEqual(61);
    expect(window.truncatedBefore && window.truncatedAfter).toBe(true);
    expect(window.headingPath).toEqual(["Guide", "Details"]);
    expect(window.trust).toBe("HUMAN_REVIEWED");
  });

  it("does not reveal a document outside the reader's path scope", async () => {
    const outside = await app.inject({
      method: "GET",
      url: windowUrl(documents.closed.id, documents.closed.unit),
      headers: scoped,
    });
    expect(outside.statusCode).toBe(404);
    const inside = await app.inject({
      method: "GET",
      url: windowUrl(documents.open.id, documents.open.unit),
      headers: scoped,
    });
    expect(inside.statusCode).toBe(200);
  });

  it("rejects a unit of another document and an invalid size", async () => {
    const mixed = await app.inject({
      method: "GET",
      url: windowUrl(documents.open.id, documents.closed.unit),
      headers: reader,
    });
    expect(mixed.statusCode).toBe(404);
    for (const chars of ["10", "9000", "abc"]) {
      const invalid = await app.inject({
        method: "GET",
        url: windowUrl(
          documents.open.id,
          documents.open.unit,
          `?chars=${chars}`,
        ),
        headers: reader,
      });
      expect(invalid.statusCode).toBe(400);
    }
  });
});
