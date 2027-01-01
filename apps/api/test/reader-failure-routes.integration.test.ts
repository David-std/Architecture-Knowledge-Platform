import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import type {
  QueryConditionedEvidenceVerifier,
  QueryConditionedEvidenceVerifierMode,
} from "@akp/retrieval";

/**
 * S2.7: when the evidence Reader fails, Search and Context fail closed at the
 * route: nothing is admitted as supported, the degradation is reported, and
 * unverified candidates appear only where the route allows exploration.
 */
const databaseUrl = process.env.DATABASE_URL;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

const organizationId = randomUUID();
const spaceId = randomUUID();
const vaultId = randomUUID();
const revision = `reader-failure-${randomUUID()}`;
const leadId = randomUUID();
const otherId = randomUUID();
const archiveId = randomUUID();
const readerId = randomUUID();
const outsiderId = randomUUID();
const readerToken = randomBytes(32).toString("hex");
const outsiderToken = randomBytes(32).toString("hex");

const leadBody = [
  "# Rollback policy",
  "",
  "The platform team approves every production rollback once the incident review has ended.",
  "",
  "## Records",
  "",
  "Each approved rollback is recorded in the operations log with its incident identifier.",
].join("\n");
const otherBody =
  "# Release calendar\n\nRelease calendars are published every quarter by the documentation group.";

const archiveBody = `# Quarterly archive

The quarterly archive opens every morning. ${"Visitors sign the book at the door and leave their bags in the hall. ".repeat(12)}Past minutes have a custodian: the records office.`;

let db: Postgres;
let app: FastifyInstance;

async function seed(): Promise<void> {
  await db.pool.query(
    "insert into organizations(id,slug,name) values($1,$2,'Reader failure')",
    [organizationId, `reader-failure-${organizationId.slice(0, 8)}`],
  );
  await db.pool.query(
    `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     values($1,$2,$3,'Reader failure space','PRIVATE',$4)`,
    [
      spaceId,
      organizationId,
      `reader-failure-${spaceId.slice(0, 8)}`,
      `C:/akp/reader-failure/${spaceId}`,
    ],
  );
  await db.pool.query(
    `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                        vault_key,local_path,visibility,enabled)
     values($1,$2,$3,'Reader failure vault',true,$4,$5,$3,'PRIVATE',true)`,
    [
      vaultId,
      spaceId,
      `C:/akp/reader-failure/${vaultId}`,
      revision,
      `reader-failure-${vaultId.slice(0, 8)}`,
    ],
  );
  for (const [id, path, title, body] of [
    [leadId, "notes/rollback.md", "Rollback policy", leadBody],
    [otherId, "notes/calendar.md", "Release calendar", otherBody],
    [archiveId, "notes/archive.md", "Quarterly archive", archiveBody],
  ] as const) {
    await db.pool.query(
      `insert into knowledge_documents(
         id,space_id,vault_id,path,external_id,aliases,title,type,lifecycle,
         trust_tier,current_revision,body_cache,frontmatter,layer,
         content_hash,token_estimate,raw_links
       ) values($1,$2,$3,$4,$5,'{}',$6,'concept','ACTIVE','HUMAN_REVIEWED',
                $7,$8,'{}'::jsonb,'concept',$9,40,'[]'::jsonb)`,
      [id, spaceId, vaultId, path, null, title, revision, body, sha(body)],
    );
    const paragraphs = body
      .split("\n\n")
      .filter((part) => !part.startsWith("#"));
    for (const [index, paragraph] of paragraphs.entries()) {
      await db.pool.query(
        `insert into knowledge_units(
           id,document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
           content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
           token_estimate,parent_unit_id,document_revision,permissions,locator,
           structural_order,container_only,embedding_eligible
         ) values($1,$2,$3,$4,$5,'PARAGRAPH',$6,$7,$8,$9,'ACTIVE',
                  'HUMAN_REVIEWED','{}',20,null,$9,'{}'::jsonb,'{}'::jsonb,
                  $10,false,true)`,
        [
          randomUUID(),
          id,
          spaceId,
          vaultId,
          `${path}-${index}`,
          [title],
          paragraph,
          sha(paragraph),
          revision,
          index + 1,
        ],
      );
    }
  }
  await db.pool.query(
    `insert into vault_index_revisions(
       space_id,vault_id,corpus_revision,lexical_revision,vector_revision,
       graph_revision,context_pack_revision,status,warnings
     ) values($1,$2,$3,$3,$3,$3,$3,'CONSISTENT','[]'::jsonb)`,
    [spaceId, vaultId, revision],
  );
  for (const [userId, token, member] of [
    [readerId, readerToken, true],
    [outsiderId, outsiderToken, false],
  ] as const) {
    await db.pool.query(
      "insert into users(id,email,display_name) values($1,$2,'Reader failure user')",
      [userId, `${userId}@example.test`],
    );
    if (member) {
      await db.pool.query(
        "insert into memberships(user_id,space_id,role,path_prefix) values($1,$2,'VIEWER',null)",
        [userId, spaceId],
      );
      await grantVaultMembership(db, {
        userId,
        vaultId,
        role: "VIEWER",
        pathPrefix: null,
        permissions: ["knowledge:read"],
      });
    }
    await db.pool.query(
      `insert into api_tokens(user_id,token_hash,label,scopes)
       values($1,$2,'reader-failure',$3::jsonb)`,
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
}

const QUERY = "Which team approves a production rollback after the incident?";
const SECRET = "secret-reader.local";
const DEGRADED = "EVIDENCE_VERIFIER_DEGRADED:VERIFIER_ERROR";

let verifierCalls = 0;
const failingReader: QueryConditionedEvidenceVerifier = {
  id: "failing-reader",
  async verify() {
    verifierCalls += 1;
    throw new Error(`https://${SECRET}/v1 timeout token=do-not-leak`);
  },
  async verifyBatch(inputs) {
    verifierCalls += inputs.length;
    throw new Error(`https://${SECRET}/v1 timeout token=do-not-leak`);
  },
};

const servers = new Map<string, FastifyInstance>();

async function server(
  mode: QueryConditionedEvidenceVerifierMode | "NONE",
): Promise<FastifyInstance> {
  const existing = servers.get(mode);
  if (existing) return existing;
  const module = await import("../src/server.js");
  const app =
    mode === "NONE"
      ? module.buildServer()
      : module.buildServer({
          evidenceVerifier: failingReader,
          evidenceVerifierMode: mode,
        });
  await app.ready();
  servers.set(mode, app);
  return app;
}

const post = (app: FastifyInstance, url: string, payload: object) =>
  app.inject({
    method: "POST",
    url,
    headers: { authorization: `Bearer ${readerToken}` },
    payload: { spaceId, vaultId, query: QUERY, ...payload },
  });

type SearchBody = {
  hits: Array<{ documentId: string }>;
  exploratoryHits?: Array<{ documentId: string }>;
  retrievalOutcome?: string;
};
type ContextBody = {
  status: string;
  sections: Array<{ documentId: string }>;
  gaps: string[];
  retrievalConfiguration: { warnings: string[] };
};

describe.skipIf(!databaseUrl)("Reader failure at the route (S2.7)", () => {
  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    db = new Postgres(databaseUrl!);
    await seed();
  });

  afterAll(async () => {
    for (const app of servers.values()) await app.close();
    await db.pool.query(
      "delete from api_tokens where user_id=any($1::uuid[])",
      [[readerId, outsiderId]],
    );
    await db.pool.query("delete from knowledge_units where vault_id=$1", [
      vaultId,
    ]);
    await db.pool.query("delete from knowledge_documents where vault_id=$1", [
      vaultId,
    ]);
    await db.pool.query("delete from vault_index_revisions where vault_id=$1", [
      vaultId,
    ]);
    await db.close();
  });

  it("admits the leading document without a Reader (control)", async () => {
    const app = await server("NONE");
    const search = await post(app, "/v1/search", {});
    expect(search.statusCode, search.body).toBe(200);
    const body = search.json() as SearchBody;
    expect(body.hits.map((hit) => hit.documentId)).toContain(leadId);
    expect(search.body).not.toContain(DEGRADED);
  });

  it("keeps the shadow baseline and reports the outage", async () => {
    const app = await server("SHADOW");
    const search = await post(app, "/v1/search", {});
    expect(search.statusCode, search.body).toBe(200);
    expect(
      (search.json() as SearchBody).hits.map((h) => h.documentId),
    ).toContain(leadId);
    expect(search.body).toContain(DEGRADED);
    expect(search.body).not.toContain(SECRET);
  });

  it("confirms what the reader of passages answers only where it is allowed to, and never without the figure asked for", async () => {
    const module = await import("../src/server.js");
    const passageReader = {
      id: "reads-the-log",
      read: async (_question: string, passages: readonly string[]) =>
        passages.map((text) => (text.includes("operations log") ? 9 : -20)),
    };
    const confirmed = async (
      passageReaderConfirms: boolean,
      url: string,
      query: string,
    ) => {
      const key = `reads-${passageReaderConfirms}`;
      const app =
        servers.get(key) ??
        module.buildServer({ passageReader, passageReaderConfirms });
      await app.ready();
      servers.set(key, app);
      const response = await post(app, url, { query, maxTokens: 4_000 });
      expect(response.statusCode, response.body).toBe(200);
      const body = response.json() as SearchBody & ContextBody;
      return {
        found: (body.hits ?? body.sections).map((hit) => hit.documentId),
        rejected: response.body.includes("ANSWERABILITY_GATE_REJECTED"),
        outcome: body.retrievalOutcome,
      };
    };
    const where = "Where does one look up past rollback approvals?";
    const howMany = "How many rollback approvals were there?";
    expect(await confirmed(false, "/v1/search", where)).toEqual({
      found: [],
      rejected: true,
      outcome: "EXPLORATORY_ONLY",
    });
    expect(await confirmed(true, "/v1/search", where)).toEqual({
      found: [leadId],
      rejected: false,
      outcome: "SUPPORTED",
    });
    expect((await confirmed(true, "/v1/search", howMany)).found).toEqual([]);
    expect((await confirmed(false, "/v1/context", where)).found).toEqual([]);
    expect((await confirmed(true, "/v1/context", where)).found).toEqual([
      leadId,
    ]);
    expect((await confirmed(true, "/v1/context", howMany)).found).toEqual([]);
  });

  it("reads the stretch that the question in other words points at, in both routes", async () => {
    const module = await import("../src/server.js");
    let passages: readonly string[] = [];
    const app = module.buildServer({
      passageReader: {
        id: "keeps-what-it-reads",
        read: async (_question: string, given: readonly string[]) => {
          passages = given;
          return given.map(() => 0);
        },
      },
      passageReaderConfirms: true,
    });
    await app.ready();
    servers.set("keeps", app);
    for (const url of ["/v1/search", "/v1/context"]) {
      passages = [];
      const response = await post(app, url, {
        query: "Who looks after the quarterly archive?",
        alsoAs: ["custodian of past minutes"],
        maxTokens: 4_000,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(passages.join("\n"), url).toContain("the records office");
    }
  });

  for (const mode of ["ENFORCE", "LAYERED"] as const) {
    it(`admits nothing, reports the outage and keeps candidates exploratory in ${mode}`, async () => {
      const app = await server(mode);
      verifierCalls = 0;
      const search = await post(app, "/v1/search", {});
      expect(search.statusCode, search.body).toBe(200);
      const body = search.json() as SearchBody;
      // The Reader was really consulted and failed.
      expect(verifierCalls).toBeGreaterThan(0);
      // Nothing is presented as supported; Search may still show the
      // authorized, unverified candidates as exploration.
      expect(body.hits).toEqual([]);
      expect(body.retrievalOutcome).toBe("EXPLORATORY_ONLY");
      expect((body.exploratoryHits ?? []).map((h) => h.documentId)).toContain(
        leadId,
      );
      expect(search.body).toContain(DEGRADED);
      expect(search.body).not.toContain(SECRET);
      expect(search.body).not.toContain("do-not-leak");

      // Context does not admit exploration: no section, an explicit gap.
      const context = await post(app, "/v1/context", { maxTokens: 4_000 });
      expect(context.statusCode, context.body).toBe(200);
      const packet = context.json() as ContextBody;
      expect(packet.sections.map((s) => s.documentId)).not.toContain(leadId);
      expect(packet.status).not.toBe("SUPPORTED");
      expect(packet.gaps.length).toBeGreaterThan(0);
      expect(packet.retrievalConfiguration.warnings).toContain(DEGRADED);
      expect(context.body).not.toContain(SECRET);
      expect(context.body).not.toContain("do-not-leak");
    });
  }
});
