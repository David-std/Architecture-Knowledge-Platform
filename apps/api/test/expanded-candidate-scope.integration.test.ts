/**
 * S2.11: permission, freshness and trust filters constrain every candidate
 * that enters beyond the base exact/lexical/vector channels (graph traversal,
 * associative PPR, community routing, material-conflict counterparts and
 * context continuations), and a document the caller cannot see never
 * influences ranking or leaks its identity through a relation.
 *
 * One vault holds a seed with typed edges to: a visible neighbour (control),
 * a neighbour outside the caller's path prefix, an INVALID and a
 * STALE_BLOCKED neighbour, a below-floor neighbour, and a neighbour in a
 * vault the caller has no grant for. Each hidden neighbour bridges to an
 * otherwise visible tail, so a tail that appears would prove inference
 * through a hidden node.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  Postgres,
  grantVaultMembership,
  recordSourceScreening,
} from "@akp/postgres";
import { planQuery } from "@akp/retrieval";
import type { SearchHit } from "@akp/contracts";
import { queryKnowledge } from "../src/retrieval/query-knowledge.js";

const databaseUrl = process.env.DATABASE_URL;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const hex = () => randomBytes(5).toString("hex");

const organizationId = randomUUID();
const spaceId = randomUUID();
const vaultId = randomUUID();
const foreignVaultId = randomUUID();
const revision = `expanded-scope-${randomUUID()}`;
const humanId = randomUUID();
const otherId = randomUUID();
const fullToken = randomBytes(32).toString("hex");
const sharedToken = randomBytes(32).toString("hex");
const otherToken = randomBytes(32).toString("hex");
const fullHeaders = { authorization: `Bearer ${fullToken}` };
const sharedHeaders = { authorization: `Bearer ${sharedToken}` };
const otherHeaders = { authorization: `Bearer ${otherToken}` };
const PERMISSIONS = [
  "knowledge:read",
  "source:read",
  "source:write",
  "knowledge:propose",
  "knowledge:review",
  "eval:run",
  "admin",
];

interface FixtureDocument {
  id: string;
  vaultId: string;
  path: string;
  externalId: string;
  title: string;
  trust: "MACHINE_SUPPORTED" | "HUMAN_REVIEWED";
  refresh: "CURRENT" | "INVALID" | "STALE_BLOCKED";
  layer: "concept" | "source";
  body: string;
}

function documentFixture(
  key: string,
  path: string,
  options: Partial<
    Pick<FixtureDocument, "vaultId" | "trust" | "refresh" | "layer" | "body">
  > = {},
): FixtureDocument {
  const token = hex();
  return {
    id: randomUUID(),
    vaultId: options.vaultId ?? vaultId,
    path: path.replace("{t}", token),
    externalId: `EXP${key.toUpperCase()}${token}`,
    title: `Fixture ${key} ${token}`,
    trust: options.trust ?? "HUMAN_REVIEWED",
    refresh: options.refresh ?? "CURRENT",
    layer: options.layer ?? "concept",
    body: options.body ?? `Fixture narrative ${token} for node ${key}.`,
  };
}

const seedToken = hex();
const docs = {
  seed: {
    ...documentFixture("seed", "shared/seed-{t}.md"),
    externalId: `EXPSEED${seedToken}`,
  },
  visible: documentFixture("visible", "shared/visible-{t}.md"),
  visibleTail: documentFixture("visibletail", "shared/visible-tail-{t}.md"),
  hiddenPath: documentFixture("hiddenpath", "private/hidden-{t}.md"),
  viaHiddenPath: documentFixture("viahiddenpath", "shared/via-hidden-{t}.md"),
  hiddenIncoming: documentFixture("hiddenincoming", "private/incoming-{t}.md"),
  invalid: documentFixture("invalid", "shared/invalid-{t}.md", {
    refresh: "INVALID",
  }),
  viaInvalid: documentFixture("viainvalid", "shared/via-invalid-{t}.md"),
  stale: documentFixture("stale", "shared/stale-{t}.md", {
    refresh: "STALE_BLOCKED",
  }),
  viaStale: documentFixture("viastale", "shared/via-stale-{t}.md"),
  untrusted: documentFixture("untrusted", "shared/untrusted-{t}.md", {
    trust: "MACHINE_SUPPORTED",
  }),
  viaUntrusted: documentFixture("viauntrusted", "shared/via-untrusted-{t}.md"),
  foreign: documentFixture("foreign", "shared/foreign-{t}.md", {
    vaultId: foreignVaultId,
  }),
  viaForeign: documentFixture("viaforeign", "shared/via-foreign-{t}.md", {
    vaultId: foreignVaultId,
  }),
  hiddenSource: documentFixture("hiddensource", "private/source-{t}.md", {
    layer: "source",
  }),
  invalidSource: documentFixture("invalidsource", "shared/source-{t}.md", {
    layer: "source",
    refresh: "INVALID",
  }),
  foreignSource: documentFixture("foreignsource", "shared/fsource-{t}.md", {
    vaultId: foreignVaultId,
    layer: "source",
  }),
  // A visible source cited by the visible neighbour, so a reasoning plan's
  // citation check has something legitimate to keep.
  visibleSource: documentFixture("visiblesource", "shared/vsource-{t}.md", {
    layer: "source",
  }),
} satisfies Record<string, FixtureDocument>;

const relations: Array<[keyof typeof docs, keyof typeof docs, string]> = [
  ["seed", "visible", "requires"],
  ["visible", "visibleTail", "requires"],
  ["seed", "hiddenPath", "requires"],
  ["hiddenPath", "viaHiddenPath", "requires"],
  ["hiddenIncoming", "seed", "requires"],
  ["seed", "invalid", "requires"],
  ["invalid", "viaInvalid", "requires"],
  ["seed", "stale", "requires"],
  ["stale", "viaStale", "requires"],
  ["seed", "untrusted", "requires"],
  ["untrusted", "viaUntrusted", "requires"],
  ["seed", "foreign", "requires"],
  ["foreign", "viaForeign", "requires"],
  ["seed", "hiddenSource", "supports"],
  ["seed", "invalidSource", "supports"],
  ["seed", "foreignSource", "supports"],
  ["visible", "visibleSource", "supports"],
];

/** Documents whose identity must never reach a path-scoped caller. */
const hiddenKeys = [
  "hiddenPath",
  "hiddenIncoming",
  "invalid",
  "stale",
  "foreign",
  "viaForeign",
  "hiddenSource",
  "invalidSource",
  "foreignSource",
] as const satisfies ReadonlyArray<keyof typeof docs>;
/** Visible documents reachable only through a hidden or blocked bridge. */
const bridgedKeys = ["viaHiddenPath", "viaInvalid", "viaStale"] as const;

let db: Postgres;
let app: FastifyInstance;
let agentHeaders: Record<string, string> = {};

function expectNoIdentity(
  payload: unknown,
  keys: ReadonlyArray<keyof typeof docs>,
): void {
  const text = JSON.stringify(payload);
  for (const key of keys) {
    const document = docs[key];
    for (const value of [
      document.id,
      document.externalId,
      document.title,
      document.path,
    ]) {
      expect(text, `${key} leaked ${value}`).not.toContain(value);
    }
  }
}

function searchHits(body: {
  hits?: SearchHit[];
  exploratoryHits?: SearchHit[];
}): SearchHit[] {
  return [...(body.hits ?? []), ...(body.exploratoryHits ?? [])];
}

async function insertDocument(document: FixtureDocument): Promise<void> {
  await db.pool.query(
    `insert into knowledge_documents(
       id,space_id,vault_id,path,external_id,title,type,lifecycle,trust_tier,
       current_revision,body_cache,frontmatter,aliases,layer,content_hash,
       token_estimate,raw_links,refresh_status
     ) values($1,$2,$3,$4,$5,$6,$7,'ACTIVE',$8,$9,$10,$11::jsonb,'{}',$12,
              $13,$14,'[]'::jsonb,$15)`,
    [
      document.id,
      spaceId,
      document.vaultId,
      document.path,
      document.externalId,
      document.title,
      document.layer === "source" ? "source" : "concept",
      document.trust,
      revision,
      document.body,
      JSON.stringify({ id: document.externalId, title: document.title }),
      document.layer,
      sha(document.body),
      document.body.split(/\s+/u).length,
      document.refresh,
    ],
  );
}

async function seed(): Promise<void> {
  await db.pool.query(
    "insert into organizations(id,slug,name) values($1,$2,'Expanded scope')",
    [organizationId, `expanded-scope-${organizationId.slice(0, 8)}`],
  );
  await db.pool.query(
    `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     values($1,$2,$3,'Expanded scope space','TEAM','')`,
    [spaceId, organizationId, `expanded-scope-${spaceId.slice(0, 8)}`],
  );
  for (const [id, name] of [
    [vaultId, "Expanded scope vault"],
    [foreignVaultId, "Expanded scope foreign vault"],
  ] as const) {
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                          vault_key,local_path,visibility,enabled)
       values($1,$2,$3,$4,true,$5,$6,$3,'PRIVATE',true)`,
      [
        id,
        spaceId,
        `/tmp/expanded-scope-${id}`,
        name,
        revision,
        `expanded-scope-${id.slice(0, 8)}`,
      ],
    );
    await db.pool.query(
      `insert into vault_index_revisions(
         space_id,vault_id,corpus_revision,lexical_revision,vector_revision,
         graph_revision,context_pack_revision,status,warnings
       ) values($1,$2,$3,$3,$3,$3,$3,'CONSISTENT','[]'::jsonb)`,
      [spaceId, id, revision],
    );
  }
  for (const document of Object.values(docs)) await insertDocument(document);
  for (const [from, to, relationType] of relations) {
    await db.pool.query(
      `insert into knowledge_relations(
         space_id,from_document_id,to_document_id,relation_type,weight,provenance
       ) values($1,$2,$3,$4,1,'expanded-scope-integration')`,
      [spaceId, docs[from].id, docs[to].id, relationType],
    );
  }

  // A derived community over the whole vault, including members the caller
  // cannot see and a member from the foreign vault.
  const communityRevisionId = randomUUID();
  await db.pool.query(
    `insert into community_index_revisions(
       id,space_id,vault_id,scope_id,community_revision,graph_revision,
       algorithm,algorithm_version,objective,resolution,random_seed,quality,
       hierarchy,lifecycle,status,stale,activated_at,error
     ) values($1,$2,$3,'expanded-scope',$4,$5,'TEST_CONTROLLED','1','CPM',1,7,1,
              '{}'::jsonb,'DERIVED_INDEX','ACTIVE',false,now(),null)`,
    [
      communityRevisionId,
      spaceId,
      vaultId,
      `${revision}:expanded-scope`,
      revision,
    ],
  );
  const communityMembers = [
    "seed",
    "visible",
    "hiddenPath",
    "invalid",
    "stale",
    "untrusted",
    "foreign",
  ] as const;
  await db.pool.query(
    `insert into community_index_communities(
       revision_id,community_key,ordinal,member_count,summary,
       summary_lifecycle,citable,support_set,hierarchy
     ) values($1,'expanded-scope',0,$2,
              'Panorama community for scope verification.',
              'DERIVED_INDEX',false,$3::jsonb,'{}'::jsonb)`,
    [
      communityRevisionId,
      communityMembers.length,
      JSON.stringify({
        documentIds: communityMembers.map((key) => docs[key].id),
        relationKeys: [],
      }),
    ],
  );
  for (const key of communityMembers) {
    await db.pool.query(
      `insert into community_index_memberships(
         revision_id,document_id,community_key,hierarchy
       ) values($1,$2,'expanded-scope','{}'::jsonb)`,
      [communityRevisionId, docs[key].id],
    );
  }

  for (const [id, email] of [
    [humanId, `${humanId}@example.test`],
    [otherId, `${otherId}@example.test`],
  ] as const) {
    await db.pool.query(
      "insert into users(id,email,display_name) values($1,$2,'Scope fixture')",
      [id, email],
    );
  }
  await db.pool.query(
    "insert into memberships(user_id,space_id,role) values($1,$2,'ADMIN'),($3,$2,'VIEWER')",
    [humanId, spaceId, otherId],
  );
  // The human reads the vault, never the foreign one; the other user has no
  // grant for either PRIVATE vault.
  await grantVaultMembership(db, {
    userId: humanId,
    vaultId,
    role: "ADMIN",
    pathPrefix: null,
    permissions: PERMISSIONS,
  });
  for (const [userId, token, scopes] of [
    [
      humanId,
      fullToken,
      [{ spaceId, pathPrefix: null, permissions: PERMISSIONS }],
    ],
    [
      humanId,
      sharedToken,
      [{ spaceId, pathPrefix: "shared", permissions: ["knowledge:read"] }],
    ],
    [
      otherId,
      otherToken,
      [{ spaceId, pathPrefix: null, permissions: ["knowledge:read"] }],
    ],
  ] as const) {
    await db.pool.query(
      `insert into api_tokens(user_id,token_hash,label,scopes)
       values($1,$2,'expanded-scope fixture',$3::jsonb)`,
      [userId, sha(token), JSON.stringify({ spaces: scopes })],
    );
  }
}

const graphRequest = () => ({
  spaceId,
  vaultId,
  query: docs.seed.externalId,
  intent: "IMPACT_ANALYSIS" as const,
});

describe.skipIf(!databaseUrl)("expanded candidate scope (S2.11)", () => {
  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    db = new Postgres(databaseUrl!);
    await seed();
    const module = await import("../src/server.js");
    app = module.buildServer();
    await app.ready();
    const session = await app.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: fullHeaders,
      payload: {
        purpose: "Expanded candidate scope",
        contextBudget: 2048,
        spaceId,
        vaultId,
      },
    });
    expect(session.statusCode, session.body).toBe(201);
    const issued = await app.inject({
      method: "POST",
      url: `/v1/sessions/${String(session.json().id)}/agent-processes`,
      headers: fullHeaders,
      payload: {
        label: "Scope agent",
        allowedActions: ["workspace:read", "knowledge:read"],
      },
    });
    expect(issued.statusCode, issued.body).toBe(201);
    agentHeaders = { authorization: `Bearer ${String(issued.json().token)}` };
  });

  afterAll(async () => {
    await app?.close();
    if (!db) return;
    const vaults = [vaultId, foreignVaultId];
    await db.pool.query("delete from context_packets where space_id=$1", [
      spaceId,
    ]);
    await db.pool.query(
      "delete from contradiction_clusters where space_id=$1",
      [spaceId],
    );
    await db.pool.query(
      "delete from community_index_revisions where space_id=$1",
      [spaceId],
    );
    await db.pool.query("delete from knowledge_relations where space_id=$1", [
      spaceId,
    ]);
    await db.pool.query("delete from source_screenings where space_id=$1", [
      spaceId,
    ]);
    await db.pool.query("delete from knowledge_documents where space_id=$1", [
      spaceId,
    ]);
    await db.pool.query(
      "delete from vault_index_revisions where vault_id=any($1::uuid[])",
      [vaults],
    );
    await db.pool.query(
      "delete from audit_events where actor_id=any($1::uuid[]) or principal_id in (select id from principals where user_id=any($1::uuid[]))",
      [[humanId, otherId]],
    );
    await db.pool.query("delete from agent_sessions where actor_id=$1", [
      humanId,
    ]);
    await db.pool.query(
      "delete from principals where user_id=any($1::uuid[])",
      [[humanId, otherId]],
    );
    await db.pool.query(
      "delete from api_tokens where user_id=any($1::uuid[])",
      [[humanId, otherId]],
    );
    await db.close();
  });

  it("denies the foreign vault to the caller outright", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/search",
      headers: fullHeaders,
      payload: { ...graphRequest(), vaultId: foreignVaultId },
    });
    expect(response.statusCode).toBe(403);
  });

  it("keeps graph expansion on Search and Context to visible, current, in-scope neighbours without leaking hidden relations", async () => {
    const search = await app.inject({
      method: "POST",
      url: "/v1/search",
      headers: sharedHeaders,
      payload: { ...graphRequest(), minimumTrust: "MACHINE_SUPPORTED" },
    });
    expect(search.statusCode, search.body).toBe(200);
    const hits = searchHits(search.json());
    const ids = hits.map((hit) => hit.documentId);
    // Controls: the traversal ran and followed visible edges at 1 and 2 hops,
    // and a lower-trust neighbour is legitimate for a person at this floor.
    const visible = hits.find((hit) => hit.documentId === docs.visible.id);
    expect(visible?.reasons).toContain("graph:bounded-path");
    expect(ids).toContain(docs.visibleTail.id);
    expect(ids).toContain(docs.untrusted.id);
    for (const key of [...hiddenKeys, ...bridgedKeys]) {
      expect(ids, key).not.toContain(docs[key].id);
    }
    expectNoIdentity(search.json(), hiddenKeys);
    for (const hit of hits) {
      for (const route of hit.graphProvenance ?? []) {
        for (const node of route.path) {
          expect(
            hiddenKeys.some((key) => docs[key].id === node.documentId),
          ).toBe(false);
        }
      }
    }

    const context = await app.inject({
      method: "POST",
      url: "/v1/context",
      headers: sharedHeaders,
      payload: {
        ...graphRequest(),
        minimumTrust: "MACHINE_SUPPORTED",
        maxTokens: 8_000,
      },
    });
    expect(context.statusCode, context.body).toBe(200);
    const sectionIds = (
      context.json().sections as Array<{ documentId: string }>
    ).map((section) => section.documentId);
    for (const key of [...hiddenKeys, ...bridgedKeys]) {
      expect(sectionIds, key).not.toContain(docs[key].id);
    }
    expectNoIdentity(context.json(), hiddenKeys);
  });

  it("keeps a reasoning plan's entity resolution and typed traversal to the same visible, current, in-scope neighbours", async () => {
    const context = await app.inject({
      method: "POST",
      url: "/v1/context",
      headers: sharedHeaders,
      payload: {
        ...graphRequest(),
        minimumTrust: "MACHINE_SUPPORTED",
        reasoningMode: "PLAN",
        maxTokens: 8_000,
      },
    });
    expect(context.statusCode, context.body).toBe(200);
    const body = context.json() as {
      sections: Array<{ documentId: string }>;
      retrievalConfiguration: {
        reasoning: {
          execution: string;
          trace: {
            steps: Array<{ operator: string; resultRefs: string[] }>;
          };
        };
      };
    };
    // Control: the plan really ran and traversed the graph, rather than
    // falling back to direct retrieval.
    const reasoning = body.retrievalConfiguration.reasoning;
    expect(reasoning.execution).toBe("PLAN");
    const stepRefs = new Map(
      reasoning.trace.steps.map((step) => [step.operator, step.resultRefs]),
    );
    // The traversal follows every relation type to visible neighbours at one
    // and two hops, and never reaches a hidden, foreign, invalid or stale
    // node or anything bridged only through one.
    const traversed = stepRefs.get("TRAVERSE_TYPED") ?? [];
    expect(traversed).toContain(docs.visible.id);
    expect(traversed).toContain(docs.visibleTail.id);
    // The citation check keeps the visible neighbour, which cites a visible
    // source, and withholds the seed, whose only cited sources are hidden,
    // invalid or foreign and so must not count as support.
    const verified = stepRefs.get("VERIFY_SUPPORT") ?? [];
    expect(verified).toContain(docs.visible.id);
    expect(verified).not.toContain(docs.seed.id);
    for (const key of [...hiddenKeys, ...bridgedKeys]) {
      expect(traversed, key).not.toContain(docs[key].id);
      expect(verified, key).not.toContain(docs[key].id);
    }
    const sectionIds = body.sections.map((section) => section.documentId);
    for (const key of [...hiddenKeys, ...bridgedKeys]) {
      expect(sectionIds, key).not.toContain(docs[key].id);
    }
    // The trace and every other field carry no hidden identity either.
    expectNoIdentity(body, hiddenKeys);
  });

  it("rejects an as-of reasoning plan instead of mixing history with current truth", async () => {
    const context = await app.inject({
      method: "POST",
      url: "/v1/context",
      headers: sharedHeaders,
      payload: {
        ...graphRequest(),
        reasoningMode: "PLAN",
        asOf: new Date(Date.now() - 60_000).toISOString(),
      },
    });
    expect(context.statusCode, context.body).toBe(400);
    expect(context.json().code).toBe("AS_OF_PLAN_UNSUPPORTED");
  });

  it("applies the agent trust floor to graph-expanded neighbours and their tails", async () => {
    const saved = await app.inject({
      method: "PUT",
      url: `/v1/vaults/${vaultId}/retrieval-settings`,
      headers: fullHeaders,
      payload: { agents: { minimumTrust: "HUMAN_REVIEWED" } },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    try {
      const search = await app.inject({
        method: "POST",
        url: "/v1/search",
        headers: agentHeaders,
        payload: { ...graphRequest(), minimumTrust: "UNVERIFIED" },
      });
      expect(search.statusCode, search.body).toBe(200);
      expect(search.json().warnings).toContain("AGENT_TRUST_FLOOR_APPLIED");
      const ids = searchHits(search.json()).map((hit) => hit.documentId);
      expect(ids).toContain(docs.visible.id);
      for (const key of [
        "untrusted",
        "viaUntrusted",
        "invalid",
        "viaInvalid",
        "stale",
        "viaStale",
        "foreign",
        "viaForeign",
      ] as const) {
        expect(ids, key).not.toContain(docs[key].id);
      }
      expectNoIdentity(search.json(), [
        "untrusted",
        "invalid",
        "stale",
        "foreign",
        "viaForeign",
        "invalidSource",
        "foreignSource",
      ]);

      const context = await app.inject({
        method: "POST",
        url: "/v1/context",
        headers: agentHeaders,
        payload: {
          ...graphRequest(),
          minimumTrust: "UNVERIFIED",
          maxTokens: 8_000,
        },
      });
      expect(context.statusCode, context.body).toBe(200);
      expectNoIdentity(context.json(), [
        "untrusted",
        "viaUntrusted",
        "invalid",
        "stale",
        "foreign",
        "viaForeign",
      ]);
    } finally {
      await app.inject({
        method: "PUT",
        url: `/v1/vaults/${vaultId}/retrieval-settings`,
        headers: fullHeaders,
        payload: {},
      });
    }
  });

  it("builds associative PPR and community candidates only from visible, current, trusted members", async () => {
    const base = {
      query: docs.seed.externalId,
      spaceId,
      vaultId,
      vaultIds: [],
      federated: false,
      types: [],
      minimumTrust: "HUMAN_REVIEWED" as const,
      mode: "SOURCE_BACKED" as const,
      limit: 20,
    };
    const scope = {
      vaultIds: [vaultId],
      graphScopes: [{ vaultId, pathPrefix: "shared" }],
      pathAuthorizer: (path: string, candidateVaultId?: string) =>
        candidateVaultId === vaultId && path.startsWith("shared/"),
    };
    const forbidden = [
      ...hiddenKeys,
      ...bridgedKeys,
      "untrusted",
      "viaUntrusted",
    ] as const;

    const associative = await queryKnowledge(db, base, {
      ...scope,
      channels: ["exact", "graph"],
      plan: planQuery(base.query, {
        requestedIntent: "IMPACT_ANALYSIS",
        capabilities: { graphConsistent: true },
      }),
      graphPolicy: { maxHops: 3, directionPolicy: "both" },
      retrievalPolicy: {
        graphMode: "ASSOCIATIVE",
        channels: { GRAPH_PPR: { enabled: true, weight: 1.1 } },
      },
      pprPolicy: {
        restartProbability: 0.2,
        maxIterations: 100,
        maxNodes: 100,
        minimumScore: 0,
        perScopeCap: 20,
      },
    });
    const pprIds = associative
      .filter((hit) =>
        (hit.fusionContributions ?? []).some(
          (contribution) => contribution.channel === "graph-ppr",
        ),
      )
      .map((hit) => hit.documentId);
    expect(pprIds).toContain(docs.visibleTail.id);
    for (const key of forbidden) {
      expect(pprIds, key).not.toContain(docs[key].id);
      expect(
        associative.map((hit) => hit.documentId),
        key,
      ).not.toContain(docs[key].id);
    }
    expectNoIdentity(associative, hiddenKeys);

    for (const [intent, query] of [
      ["CONCEPTUAL", docs.seed.externalId],
      ["GLOBAL_SYNTHESIS", "panorama community scope verification"],
    ] as const) {
      const routed = await queryKnowledge(
        db,
        { ...base, query },
        {
          ...scope,
          plan: planQuery(query, {
            requestedIntent: intent,
            capabilities: {
              vectorAvailable: false,
              graphConsistent: true,
              communityAvailable: true,
            },
          }),
          retrievalPolicy: {
            channels: { COMMUNITY: { enabled: true, weight: 1.1 } },
          },
        },
      );
      const communityIds = routed
        .filter((hit) =>
          (hit.fusionContributions ?? []).some(
            (contribution) => contribution.channel === "community",
          ),
        )
        .map((hit) => hit.documentId);
      expect(communityIds, intent).toContain(docs.visible.id);
      for (const key of forbidden) {
        expect(communityIds, `${intent}:${key}`).not.toContain(docs[key].id);
      }
      expectNoIdentity(routed, hiddenKeys);
    }
  });

  it("admits material-conflict counterparts only under the caller's path, freshness, vault, trust and screening policy", async () => {
    const side = documentFixture("conflictside", "shared/conflict-a-{t}.md", {
      body: "Side A states retries stop after three failures.",
    });
    const counterpart = documentFixture(
      "conflictcounterpart",
      "shared/conflict-b-{t}.md",
      { body: "Side B states retries continue through five failures." },
    );
    const flagged = documentFixture(
      "conflictflagged",
      "shared/conflict-f-{t}.md",
      { body: "Side F states retries never stop at all." },
    );
    const clusterId = randomUUID();
    await insertDocument(side);
    await insertDocument(counterpart);
    await insertDocument(flagged);
    await recordSourceScreening(db, {
      documentId: flagged.id,
      contentHash: sha(flagged.body),
      spaceId,
      screener: {
        providerKind: "OLLAMA_LOCAL",
        model: "test-screener",
        modelDigest: "d".repeat(64),
        promptVersion: "test",
      },
      outcome: "FLAGGED",
      findings: [{ start: 0, end: 10, reason: "instruction override" }],
    });
    await db.pool.query(
      `insert into contradiction_clusters(id,space_id,vault_id,topic,status)
       values($1,$2,$3,'scope verification conflict','OPEN')`,
      [clusterId, spaceId, vaultId],
    );
    for (const documentId of [
      side.id,
      counterpart.id,
      flagged.id,
      docs.hiddenPath.id,
      docs.invalid.id,
      docs.stale.id,
      docs.foreign.id,
      docs.untrusted.id,
    ]) {
      await db.pool.query(
        `insert into contradiction_members(cluster_id,document_id,authority,scope)
         values($1,$2,'integration','context')`,
        [clusterId, documentId],
      );
    }
    const request = {
      spaceId,
      vaultId,
      query: side.externalId,
      intent: "EXACT_LOOKUP",
      maxTokens: 8_000,
    };
    const sectionIds = (body: { sections: Array<{ documentId: string }> }) =>
      body.sections.map((section) => section.documentId);
    try {
      const person = await app.inject({
        method: "POST",
        url: "/v1/context",
        headers: sharedHeaders,
        payload: request,
      });
      expect(person.statusCode, person.body).toBe(200);
      const personSections = sectionIds(person.json());
      expect(personSections).toContain(side.id);
      expect(personSections).toContain(counterpart.id);
      // A person sees lower-trust and flagged counterparts with their labels.
      expect(personSections).toContain(docs.untrusted.id);
      expect(personSections).toContain(flagged.id);
      expect(person.json().gaps).toContainEqual(
        expect.stringContaining("authorization/truth policy"),
      );
      expectNoIdentity(person.json(), [
        "hiddenPath",
        "invalid",
        "stale",
        "foreign",
      ]);
      expect(
        (person.json().materialConflicts ?? []).flatMap(
          (conflict: { documentIds: string[] }) => conflict.documentIds,
        ),
      ).not.toContain(docs.hiddenPath.id);

      const agent = await app.inject({
        method: "POST",
        url: "/v1/context",
        headers: agentHeaders,
        payload: request,
      });
      expect(agent.statusCode, agent.body).toBe(200);
      const agentSections = sectionIds(agent.json());
      expect(agentSections).toContain(side.id);
      expect(agentSections).toContain(counterpart.id);
      // Agents never receive flagged documents by default, counterparts
      // included.
      expect(agentSections).not.toContain(flagged.id);
      expect(JSON.stringify(agent.json())).toContain(
        "FLAGGED_SOURCES_EXCLUDED",
      );
      expect(JSON.stringify(agent.json())).not.toContain(
        "retries never stop at all",
      );
      // The agent's grant covers the whole vault, so only the blocked and
      // foreign-vault counterparts stay hidden from it.
      expectNoIdentity(agent.json(), ["invalid", "stale", "foreign"]);
    } finally {
      await db.pool.query("delete from contradiction_clusters where id=$1", [
        clusterId,
      ]);
    }
  });

  it("re-authorizes continuation handles for the redeeming principal and current freshness", async () => {
    const marker = `continuationscope${hex()}`;
    const fillers = Array.from({ length: 6 }, (_, index) =>
      documentFixture(`cont${index}`, `shared/cont-${index}-{t}.md`, {
        body: `${marker} evidence ${index} `.repeat(80),
      }),
    );
    for (const filler of fillers) await insertDocument(filler);
    const built = await app.inject({
      method: "POST",
      url: "/v1/context",
      headers: sharedHeaders,
      payload: {
        query: marker,
        intent: "CONCEPTUAL",
        spaceId,
        vaultId,
        packetMode: "COMPACT_AGENT_PACKET",
        maxTokens: 1_500,
      },
    });
    expect(built.statusCode, built.body).toBe(200);
    const packetId = built.json().identity.packetId as string;
    const handle = (built.json().continuations as Array<{ handle: string }>).at(
      -1,
    )?.handle;
    if (!handle) throw new Error("Continuation handle is missing");
    const url = `/v1/generated-context-packets/${packetId}/continuations/${handle}`;
    const redeem = (headers: Record<string, string>) =>
      app.inject({ method: "GET", url, headers });

    const owner = await redeem(sharedHeaders);
    expect(owner.statusCode, owner.body).toBe(200);
    const continuedId = owner.json().sections[0]?.documentId as string;
    expect(fillers.map((filler) => filler.id)).toContain(continuedId);

    // Another user of the same space without a grant for the PRIVATE vault.
    const other = await redeem(otherHeaders);
    expect(other.statusCode).toBe(404);
    expect(JSON.stringify(other.json())).not.toContain(marker);
    const otherDetail = await app.inject({
      method: "GET",
      url: `/v1/generated-context-packets/${packetId}`,
      headers: otherHeaders,
    });
    expect(otherDetail.statusCode).toBe(404);

    // An agent principal cannot redeem packet handles at all.
    const agent = await redeem(agentHeaders);
    expect(agent.statusCode).toBe(403);
    expect(JSON.stringify(agent.json())).not.toContain(marker);

    for (const [column, value] of [
      ["refresh_status", "INVALID"],
      ["refresh_status", "STALE_BLOCKED"],
      ["path", `private/moved-${hex()}.md`],
    ] as const) {
      const previous = await db.pool.query<{ value: string }>(
        `select ${column} as value from knowledge_documents where id=$1`,
        [continuedId],
      );
      await db.pool.query(
        `update knowledge_documents set ${column}=$2 where id=$1`,
        [continuedId, value],
      );
      try {
        const blocked = await redeem(fullHeaders);
        expect(blocked.statusCode, `${column}=${value}`).toBe(404);
        expect(JSON.stringify(blocked.json())).not.toContain(marker);
      } finally {
        await db.pool.query(
          `update knowledge_documents set ${column}=$2 where id=$1`,
          [continuedId, previous.rows[0]?.value],
        );
      }
    }
    const restored = await redeem(sharedHeaders);
    expect(restored.statusCode, restored.body).toBe(200);
  });
});
