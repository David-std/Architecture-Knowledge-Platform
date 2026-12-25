import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import type { AnswerWriterProvider } from "../src/answer-writer-ollama.js";

const databaseUrl = process.env.DATABASE_URL;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

const organizationId = randomUUID();
const spaceId = randomUUID();
const vaultId = randomUUID();
const revision = `overview-integration-${randomUUID()}`;
const openId = randomUUID();
const restrictedId = randomUUID();
const readerId = randomUUID();
const limitedId = randomUUID();
const readerToken = randomBytes(32).toString("hex");
const limitedToken = randomBytes(32).toString("hex");

const openPassage =
  "Release trains leave every second Tuesday after the platform review approves them.";
const restrictedPassage =
  "Incident budgets for the payments service are reviewed by the finance council each quarter.";
const restrictedOnlyPassage =
  "Salary bands for the payments service are confidential to the finance council.";
const documents = [
  {
    id: openId,
    path: "notes/releases.md",
    title: "Releases",
    passages: [openPassage],
  },
  {
    id: restrictedId,
    path: "restricted/payments.md",
    title: "Payments",
    passages: [restrictedPassage, restrictedOnlyPassage],
  },
] as const;
const bodyOf = (document: (typeof documents)[number]) =>
  `# ${document.title}\n\n${document.passages.join("\n\n")}`;
const unitKey = (path: string, index: number) => `${path}-${index}`;
const support = (
  documentId: string,
  path: string,
  index: number,
  text: string,
) => ({
  documentId,
  unitKey: unitKey(path, index),
  bodySha256: sha(text),
});

type WriterReply = { statements: { text: string; citationId: string }[] };
let replies: WriterReply[] = [];
let requests: string[] = [];

const writer: AnswerWriterProvider = {
  id: "integration-writer",
  model: "integration-model",
  modelDigestSha256: sha("integration-model"),
  codeCommitSha: "c".repeat(40),
  generate: async (bytes: Uint8Array) => {
    const request = JSON.parse(Buffer.from(bytes).toString("utf8")) as {
      messages: { content: string }[];
    };
    requests.push(request.messages[1]!.content);
    const reply = replies.shift() ?? { statements: [] };
    return new TextEncoder().encode(
      JSON.stringify({
        model: "integration-model",
        message: {
          role: "assistant",
          content: JSON.stringify({
            statements: reply.statements,
            abstained: reply.statements.length === 0,
          }),
        },
        done: true,
        done_reason: "stop",
        prompt_eval_count: 100,
        eval_count: 10,
      }),
    );
  },
};

let db: Postgres;
let app: FastifyInstance;

async function seed(): Promise<void> {
  await db.pool.query(
    "insert into organizations(id,slug,name) values($1,$2,'Overview integration')",
    [organizationId, `overview-${organizationId.slice(0, 8)}`],
  );
  await db.pool.query(
    `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     values($1,$2,$3,'Overview space','PRIVATE',$4)`,
    [
      spaceId,
      organizationId,
      `overview-${spaceId.slice(0, 8)}`,
      `C:/akp/overview/${spaceId}`,
    ],
  );
  await db.pool.query(
    `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                        vault_key,local_path,visibility,enabled)
     values($1,$2,$3,'Overview vault',true,$4,$5,$3,'PRIVATE',true)`,
    [
      vaultId,
      spaceId,
      `C:/akp/overview/${vaultId}`,
      revision,
      `overview-${vaultId.slice(0, 8)}`,
    ],
  );
  for (const document of documents) {
    const body = bodyOf(document);
    await db.pool.query(
      `insert into knowledge_documents(
         id,space_id,vault_id,path,external_id,aliases,title,type,lifecycle,
         trust_tier,current_revision,body_cache,frontmatter,layer,
         content_hash,token_estimate,raw_links
       ) values($1,$2,$3,$4,null,'{}',$5,'concept','ACTIVE','HUMAN_REVIEWED',
                $6,$7,'{}'::jsonb,'concept',$8,40,'[]'::jsonb)`,
      [
        document.id,
        spaceId,
        vaultId,
        document.path,
        document.title,
        revision,
        body,
        sha(body),
      ],
    );
    for (const [index, passage] of document.passages.entries()) {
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
          document.id,
          spaceId,
          vaultId,
          unitKey(document.path, index),
          [document.title],
          passage,
          sha(passage),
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
  // A built entity graph and its themes, with one report each.
  await db.pool.query(
    `insert into knowledge_entity_graph_builds(vault_id,space_id,graph_revision)
     values($1,$2,$3)`,
    [vaultId, spaceId, revision],
  );
  await db.pool.query(
    `insert into knowledge_theme_builds(vault_id,space_id,graph_revision,theme_count)
     values($1,$2,$3,2)`,
    [vaultId, spaceId, revision],
  );
  const reports = [
    {
      themeKey: "theme:mixed",
      title: "Release and payment reviews",
      statements: [
        {
          text: "Release trains leave every second Tuesday.",
          support: [support(openId, "notes/releases.md", 0, openPassage)],
        },
        {
          text: "The finance council reviews payment incident budgets.",
          support: [
            support(
              restrictedId,
              "restricted/payments.md",
              0,
              restrictedPassage,
            ),
          ],
        },
      ],
    },
    {
      themeKey: "theme:restricted",
      title: "Payment salary bands",
      statements: [
        {
          text: "Payment salary bands are confidential.",
          support: [
            support(
              restrictedId,
              "restricted/payments.md",
              1,
              restrictedOnlyPassage,
            ),
          ],
        },
      ],
    },
  ];
  for (const [ordinal, report] of reports.entries()) {
    const contentHash = sha(report.themeKey);
    await db.pool.query(
      `insert into knowledge_entity_themes(
         vault_id,space_id,graph_revision,theme_key,level,parent_key,ordinal,
         entity_keys,content_hash
       ) values($1,$2,$3,$4,'BROAD',null,$5,$6,$7)`,
      [
        vaultId,
        spaceId,
        revision,
        report.themeKey,
        ordinal,
        ["a", "b", "c"],
        contentHash,
      ],
    );
    await db.pool.query(
      `insert into knowledge_theme_reports(
         vault_id,space_id,content_hash,status,title,statements,model,prompt_version
       ) values($1,$2,$3,'READY',$4,$5::jsonb,'summary-model','theme-report-v1')`,
      [
        vaultId,
        spaceId,
        contentHash,
        report.title,
        JSON.stringify(report.statements),
      ],
    );
  }
  // The reader may read the whole vault; the limited reader only notes/.
  for (const [userId, token, pathPrefix] of [
    [readerId, readerToken, null],
    [limitedId, limitedToken, "notes"],
  ] as const) {
    await db.pool.query(
      "insert into users(id,email,display_name) values($1,$2,'Overview reader')",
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
      permissions: ["knowledge:read"],
    });
    await db.pool.query(
      `insert into api_tokens(user_id,token_hash,label,scopes)
       values($1,$2,'overview-integration',$3::jsonb)`,
      [
        userId,
        sha(token),
        JSON.stringify({
          spaces: [{ spaceId, pathPrefix, permissions: ["knowledge:read"] }],
        }),
      ],
    );
  }
}

const setOverview = (enabled: boolean) =>
  db.pool.query(
    `update vaults set retrieval_config=jsonb_build_object(
       'settings',jsonb_build_object('overview',jsonb_build_object('enabled',$2::boolean)))
     where id=$1`,
    [vaultId, enabled],
  );

const ask = (token: string, query: string, language: "en" | "es" = "en") =>
  app.inject({
    method: "POST",
    url: "/v1/answer",
    headers: { authorization: `Bearer ${token}` },
    payload: { spaceId, vaultId, query, language, mode: "OVERVIEW" },
  });

interface OverviewBody {
  status: string;
  reason?: string;
  message?: string;
  alternativeMode?: string;
  mode?: string;
  claims: {
    citation: { path: string; startUtf16: number; endUtf16: number };
  }[];
  overview?: {
    coverage: string;
    themes: {
      themeKey: string;
      title: string | null;
      statementsWithheld: number;
    }[];
    note: string;
  };
}

describe.skipIf(!databaseUrl)("overview answers (beta)", () => {
  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    db = new Postgres(databaseUrl!);
    await seed();
    const module = await import("../src/server.js");
    app = module.buildServer({ answerWriterProvider: writer });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await db.pool.query(
      "delete from api_tokens where user_id=any($1::uuid[])",
      [[readerId, limitedId]],
    );
    for (const table of [
      "knowledge_theme_reports",
      "knowledge_entity_themes",
      "knowledge_theme_builds",
      "knowledge_entity_graph_builds",
      "knowledge_units",
      "knowledge_documents",
      "vault_index_revisions",
    ])
      await db.pool.query(`delete from ${table} where vault_id=$1`, [vaultId]);
    await db.close();
  });

  it("says why when overview answers are off, in the question's language, and never answers another way", async () => {
    await setOverview(false);
    requests = [];
    const response = await ask(readerToken, "¿De qué trata esta base?", "es");
    expect(response.statusCode).toBe(200);
    const body = response.json() as OverviewBody;
    expect(body.status).toBe("OVERVIEW_UNAVAILABLE");
    expect(body.reason).toBe("OVERVIEW_DISABLED");
    expect(body.alternativeMode).toBe("STANDARD");
    expect(body.message).toMatch(/pregunta puntual/u);
    expect(body.claims).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("answers from the reports' supporting passages and cites those passages", async () => {
    await setOverview(true);
    requests = [];
    replies = [
      {
        statements: [
          {
            text: "Release trains leave every second Tuesday.",
            citationId: "SECTION1",
          },
        ],
      },
    ];
    const response = await ask(
      readerToken,
      "What does this knowledge base cover?",
    );
    const body = response.json() as OverviewBody;
    expect(body.status).toBe("ANSWERED");
    expect(body.mode).toBe("OVERVIEW");
    const cited = body.claims[0]!.citation;
    const document = documents.find((item) => item.path === cited.path)!;
    expect(bodyOf(document).slice(cited.startUtf16, cited.endUtf16)).toBe(
      document.passages[0],
    );
    expect(body.overview!.themes.map((theme) => theme.title).sort()).toEqual([
      "Payment salary bands",
      "Release and payment reviews",
    ]);
    expect(body.overview!.coverage).toBe("ALL");
    // A report's text reaches the Writer only as the label of a passage.
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain(openPassage);
    expect(requests[0]).toContain(restrictedOnlyPassage);
  });

  it("withholds every statement, passage and title a restricted document supports", async () => {
    requests = [];
    replies = [
      {
        statements: [
          {
            text: "Release trains leave every second Tuesday.",
            citationId: "SECTION1",
          },
        ],
      },
    ];
    const response = await ask(
      limitedToken,
      "What does this knowledge base cover?",
    );
    const body = response.json() as OverviewBody;
    expect(body.status).toBe("ANSWERED");
    // The theme whose only source is restricted is absent altogether; the
    // mixed theme keeps its readable statement and loses its title.
    expect(body.overview!.themes).toEqual([
      expect.objectContaining({
        themeKey: "theme:mixed",
        title: null,
        statementsWithheld: 1,
      }),
    ]);
    expect(body.overview!.coverage).toBe("PARTIAL");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain(openPassage);
    for (const hidden of [
      restrictedPassage,
      restrictedOnlyPassage,
      "Payment salary bands",
      "Release and payment reviews",
      "finance council",
    ])
      expect(requests[0]).not.toContain(hidden);
    expect(JSON.stringify(body)).not.toContain("finance council");

    const themes = await app.inject({
      method: "GET",
      url: `/v1/vaults/${vaultId}/themes`,
      headers: { authorization: `Bearer ${limitedToken}` },
    });
    expect(themes.statusCode).toBe(200);
    const listed = themes.json() as {
      themes: { title: string | null; statements: { text: string }[] }[];
    };
    expect(listed.themes).toEqual([
      expect.objectContaining({
        title: null,
        statements: [
          expect.objectContaining({
            text: "Release trains leave every second Tuesday.",
          }),
        ],
      }),
    ]);
    expect(JSON.stringify(listed)).not.toContain("finance council");
  });

  it("refuses themes of an older entity graph and a changed passage", async () => {
    await db.pool.query(
      "update knowledge_entity_graph_builds set graph_revision='newer' where vault_id=$1",
      [vaultId],
    );
    const stale = (await ask(readerToken, "Overview?")).json() as OverviewBody;
    expect(stale.status).toBe("OVERVIEW_UNAVAILABLE");
    expect(stale.reason).toBe("OVERVIEW_THEMES_STALE");
    await db.pool.query(
      "update knowledge_entity_graph_builds set graph_revision=$2 where vault_id=$1",
      [vaultId, revision],
    );

    // The open passage changed after the report was written: its statement
    // is no longer supported, for every caller.
    await db.pool.query(
      "update knowledge_units set body=body || ' Amended.' where vault_id=$1 and unit_key=$2",
      [vaultId, unitKey("notes/releases.md", 0)],
    );
    const changed = (
      await ask(limitedToken, "Overview?")
    ).json() as OverviewBody;
    expect(changed.status).toBe("OVERVIEW_UNAVAILABLE");
    expect(changed.reason).toBe("OVERVIEW_NOTHING_READABLE");
    await db.pool.query(
      "update knowledge_units set body=$3 where vault_id=$1 and unit_key=$2",
      [vaultId, unitKey("notes/releases.md", 0), openPassage],
    );

    await db.pool.query(
      "delete from knowledge_theme_builds where vault_id=$1",
      [vaultId],
    );
    const missing = (
      await ask(readerToken, "Overview?")
    ).json() as OverviewBody;
    expect(missing.reason).toBe("OVERVIEW_THEMES_NOT_BUILT");
  });
});
