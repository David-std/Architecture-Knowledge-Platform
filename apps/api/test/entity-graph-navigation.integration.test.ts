/**
 * Read-only entity graph navigation over HTTP: node search and node detail
 * return only what the caller's vault and path grant can read.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import { rebuildEntityGraph } from "@akp/indexing";

const databaseUrl = process.env.DATABASE_URL;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

const organizationId = randomUUID();
const spaceId = randomUUID();
const vaultId = randomUUID();
const revision = `entity-nav-${randomUUID()}`;
const fullId = randomUUID();
const scopedId = randomUUID();
const fullToken = randomBytes(32).toString("hex");
const scopedToken = randomBytes(32).toString("hex");
const full = { authorization: `Bearer ${fullToken}` };
const scoped = { authorization: `Bearer ${scopedToken}` };
const base = `/v1/vaults/${vaultId}/entity-graph/nodes`;

let db: Postgres;
let app: FastifyInstance;

async function addUser(
  userId: string,
  token: string,
  pathPrefix: string | null,
): Promise<void> {
  const permissions = ["knowledge:read"];
  await db.pool.query(
    "insert into users(id,email,display_name) values($1,$2,'Graph user')",
    [userId, `${userId}@example.test`],
  );
  await db.pool.query(
    "insert into memberships(user_id,space_id,role,path_prefix) values($1,$2,'VIEWER',$3)",
    [userId, spaceId, pathPrefix],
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
     values($1,$2,'graph',$3::jsonb)`,
    [
      userId,
      sha(token),
      JSON.stringify({ spaces: [{ spaceId, pathPrefix, permissions }] }),
    ],
  );
}

async function addDocument(
  docPath: string,
  title: string,
  frontmatter: Record<string, unknown>,
  body: string,
): Promise<void> {
  const documentId = randomUUID();
  await db.pool.query(
    `insert into knowledge_documents(
       id,space_id,vault_id,path,external_id,aliases,title,type,lifecycle,
       trust_tier,current_revision,body_cache,frontmatter,layer,
       content_hash,token_estimate,raw_links
     ) values($1,$2,$3,$4,null,'{}',$5,'concept','ACTIVE','HUMAN_REVIEWED',
              $6,$7,$8::jsonb,'concept',$9,30,'[]'::jsonb)`,
    [
      documentId,
      spaceId,
      vaultId,
      docPath,
      title,
      revision,
      body,
      JSON.stringify(frontmatter),
      sha(body),
    ],
  );
  await db.pool.query(
    `insert into knowledge_units(
       id,document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
       content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
       token_estimate,parent_unit_id,document_revision,permissions,locator,
       structural_order,container_only,embedding_eligible
     ) values($1,$2,$3,$4,'p-0','PARAGRAPH',$5,$6,$7,$8,'ACTIVE',
              'HUMAN_REVIEWED','{}',20,null,$8,'{}'::jsonb,
              '{"kind":"markdown","startChar":0}'::jsonb,1,false,true)`,
    [
      randomUUID(),
      documentId,
      spaceId,
      vaultId,
      [title],
      body,
      sha(body),
      revision,
    ],
  );
}

describe.skipIf(!databaseUrl)("entity graph navigation", () => {
  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    db = new Postgres(databaseUrl!);
    await db.pool.query(
      "insert into organizations(id,slug,name) values($1,$2,'Graph nav')",
      [organizationId, `egn-${organizationId.slice(0, 8)}`],
    );
    await db.pool.query(
      `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
       values($1,$2,$3,'Graph nav','TEAM','')`,
      [spaceId, organizationId, `egn-${spaceId.slice(0, 8)}`],
    );
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                          vault_key,local_path,visibility,enabled)
       values($1,$2,$3,'Graph nav',true,$4,$5,$3,'TEAM',true)`,
      [
        vaultId,
        spaceId,
        `/tmp/entity-nav-${vaultId}`,
        revision,
        `egn-${vaultId.slice(0, 8)}`,
      ],
    );
    await addDocument(
      "managed/public/theory.md",
      "Signal theory",
      {
        entity_relations: [
          "Damping | is_a | Control principle",
          "Damping | depends_on | Feedback Loop",
        ],
        entity_concepts: ["Damping", "Control principle"],
        entity_definitions: [
          "Damping | Damping reduces the amplitude of an oscillation.",
        ],
      },
      "Damping reduces the amplitude of an oscillation. A Feedback Loop measures it.",
    );
    await addDocument(
      "managed/restricted/lab.md",
      "Lab notes",
      { entity_relations: ["Damping | example_of | Rig Seven"] },
      "Rig Seven shows damping under load.",
    );
    await db.pool.query(
      `insert into vault_index_revisions(
         space_id,vault_id,corpus_revision,lexical_revision,vector_revision,
         graph_revision,context_pack_revision,status,warnings
       ) values($1,$2,$3,$3,$3,$3,$3,'CONSISTENT','[]'::jsonb)`,
      [spaceId, vaultId, revision],
    );
    await rebuildEntityGraph(db, { spaceId, vaultId, graphRevision: revision });
    await addUser(fullId, fullToken, null);
    await addUser(scopedId, scopedToken, "managed/public");
    const module = await import("../src/server.js");
    app = module.buildServer({});
    await app.ready();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    for (const userId of [fullId, scopedId]) {
      await db.pool.query("delete from api_tokens where user_id=$1", [userId]);
    }
    for (const table of [
      "knowledge_entities",
      "knowledge_entity_graph_builds",
      "knowledge_units",
      "knowledge_documents",
      "vault_index_revisions",
      "vault_memberships",
    ])
      await db.pool.query(`delete from ${table} where vault_id=$1`, [vaultId]);
    await db.pool.query("delete from vaults where id=$1", [vaultId]);
    await db.pool.query("delete from memberships where space_id=$1", [spaceId]);
    await db.pool.query("delete from users where id = any($1::uuid[])", [
      [fullId, scopedId],
    ]);
    await db.pool.query("delete from spaces where id=$1", [spaceId]);
    await db.pool.query("delete from organizations where id=$1", [
      organizationId,
    ]);
    await db.close();
  });

  it("finds nodes and reads a concept with its located definition", async () => {
    const found = await app.inject({
      method: "GET",
      url: `${base}?q=${encodeURIComponent("what is damping")}`,
      headers: scoped,
    });
    expect(found.statusCode).toBe(200);
    const nodes = found.json().nodes as Array<{
      id: string;
      name: string;
      kind: string;
    }>;
    expect(nodes.map((node) => [node.name, node.kind])).toEqual([
      ["Damping", "CONCEPT"],
    ]);
    const detail = await app.inject({
      method: "GET",
      url: `${base}/${nodes[0]!.id}`,
      headers: scoped,
    });
    expect(detail.statusCode).toBe(200);
    const body = detail.json();
    expect(body.node.kind).toBe("CONCEPT");
    expect(body.derivedIndex).toBe(true);
    expect(body.definition.quote).toBe(
      "Damping reduces the amplitude of an oscillation.",
    );
    expect(body.definition.source.path).toBe("managed/public/theory.md");
    expect(
      body.neighbours.map((n: { relation: string; name: string }) => [
        n.relation,
        n.name,
      ]),
    ).toEqual([
      ["depends_on", "Feedback Loop"],
      ["is_a", "Control principle"],
    ]);
    expect(body.passages.map((p: { path: string }) => p.path)).toEqual([
      "managed/public/theory.md",
    ]);

    const unrestricted = await app.inject({
      method: "GET",
      url: `${base}/${nodes[0]!.id}`,
      headers: full,
    });
    expect(
      unrestricted.json().neighbours.map((n: { name: string }) => n.name),
    ).toContain("Rig Seven");
  });

  it("hides nodes reachable only through a path the caller cannot read", async () => {
    const hidden = await app.inject({
      method: "GET",
      url: `${base}?q=${encodeURIComponent("rig seven")}`,
      headers: scoped,
    });
    expect(hidden.json().nodes).toEqual([]);
    const visible = await app.inject({
      method: "GET",
      url: `${base}?q=${encodeURIComponent("rig seven")}`,
      headers: full,
    });
    const rig = visible.json().nodes[0];
    expect(rig.name).toBe("Rig Seven");
    const denied = await app.inject({
      method: "GET",
      url: `${base}/${rig.id}`,
      headers: scoped,
    });
    expect(denied.statusCode).toBe(404);
    const invalid = await app.inject({
      method: "GET",
      url: `${base}?q=`,
      headers: scoped,
    });
    expect(invalid.statusCode).toBe(400);
  });
});
