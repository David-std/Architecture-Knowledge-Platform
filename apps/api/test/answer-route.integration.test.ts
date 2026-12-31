import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  Postgres,
  deleteQuestion,
  grantVaultMembership,
  readQuestion,
} from "@akp/postgres";
import type { AnswerWriterProvider } from "../src/answer-writer-ollama.js";

const databaseUrl = process.env.DATABASE_URL;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

const organizationId = randomUUID();
const spaceId = randomUUID();
const vaultId = randomUUID();
const revision = `answer-integration-${randomUUID()}`;
const leadId = randomUUID();
const otherId = randomUUID();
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

type WriterReply = { statements: { text: string; citationId: string }[] };
let replies: WriterReply[] = [];
let requests: string[] = [];
let duringInference: (() => Promise<void>) | undefined;

const writer: AnswerWriterProvider = {
  id: "integration-writer",
  model: "integration-model",
  modelDigestSha256: sha("integration-model"),
  codeCommitSha: "b".repeat(40),
  generate: async (bytes: Uint8Array) => {
    const request = JSON.parse(Buffer.from(bytes).toString("utf8")) as {
      messages: { content: string }[];
    };
    requests.push(request.messages[1]!.content);
    await duringInference?.();
    const reply = replies.shift() ?? { statements: [] };
    const content = JSON.stringify({
      statements: reply.statements,
      abstained: reply.statements.length === 0,
    });
    return new TextEncoder().encode(
      JSON.stringify({
        model: "integration-model",
        message: { role: "assistant", content },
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
    "insert into organizations(id,slug,name) values($1,$2,'Answer integration')",
    [organizationId, `answer-${organizationId.slice(0, 8)}`],
  );
  await db.pool.query(
    `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     values($1,$2,$3,'Answer space','PRIVATE',$4)`,
    [
      spaceId,
      organizationId,
      `answer-${spaceId.slice(0, 8)}`,
      `C:/akp/answer/${spaceId}`,
    ],
  );
  await db.pool.query(
    `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                        vault_key,local_path,visibility,enabled)
     values($1,$2,$3,'Answer vault',true,$4,$5,$3,'PRIVATE',true)`,
    [
      vaultId,
      spaceId,
      `C:/akp/answer/${vaultId}`,
      revision,
      `answer-${vaultId.slice(0, 8)}`,
    ],
  );
  for (const [id, path, title, body] of [
    [leadId, "notes/rollback.md", "Rollback policy", leadBody],
    [otherId, "notes/calendar.md", "Release calendar", otherBody],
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
      "insert into users(id,email,display_name) values($1,$2,'Answer reader')",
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
       values($1,$2,'answer-integration',$3::jsonb)`,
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

const ask = (token: string, query: string) =>
  app.inject({
    method: "POST",
    url: "/v1/answer",
    headers: { authorization: `Bearer ${token}` },
    payload: { spaceId, vaultId, query, language: "en" },
  });

describe.skipIf(!databaseUrl)("POST /v1/answer", () => {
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

  it("answers from the complete leading document with exact cited spans", async () => {
    replies = [
      {
        statements: [
          {
            text: "The platform team approves every production rollback.",
            citationId: "SECTION1",
          },
        ],
      },
    ];
    requests = [];
    const response = await ask(
      readerToken,
      "Which team approves a production rollback after the incident?",
    );
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      status: string;
      claims: {
        citation: {
          path: string;
          revision: string;
          startUtf16: number;
          endUtf16: number;
          passageSha256: string;
        };
      }[];
    };
    expect(body.status).toBe("ANSWERED");
    expect(requests).toHaveLength(1);
    const timings = (response.json() as { timings: Record<string, number> })
      .timings;
    expect(timings.writerCalls).toBe(1);
    expect(timings.totalMs).toBeGreaterThanOrEqual(timings.searchMs);
    expect(requests[0]).toContain(
      '"source":"notes/rollback.md (complete document',
    );
    expect(requests[0]).not.toContain("Source-faithful answerability check");
    const citation = body.claims[0]!.citation;
    expect(citation.path).toBe("notes/rollback.md");
    expect(citation.revision).toBe(revision);
    const cited = leadBody.slice(citation.startUtf16, citation.endUtf16);
    expect(cited).toContain("The platform team approves");
    expect(citation.passageSha256).toBe(sha(cited));
  });

  it("asks once more with the leading document alone when the Writer abstains", async () => {
    replies = [
      { statements: [] },
      {
        statements: [
          {
            text: "Approved rollbacks are recorded in the operations log.",
            citationId: "SECTION1",
          },
        ],
      },
    ];
    requests = [];
    const response = await ask(
      readerToken,
      "Where are approved rollbacks recorded, and when are release calendars published?",
    );
    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe("ANSWERED");
    expect(requests).toHaveLength(2);
    expect(response.json().timings.writerCalls).toBe(2);
    const paths = ["notes/rollback.md", "notes/calendar.md"];
    // First request mixes both documents; the retry holds only the leading one.
    expect(paths.every((path) => requests[0]!.includes(path))).toBe(true);
    expect(paths.filter((path) => requests[1]!.includes(path))).toHaveLength(1);
    expect(requests[1]).toContain("(complete document");
  });

  it("expands as many documents as the knowledge base asks for", async () => {
    const question =
      "Where are approved rollbacks recorded, and when are release calendars published?";
    const complete = async (answer: Record<string, unknown>) => {
      await db.pool.query(
        "update vaults set retrieval_config=jsonb_build_object('settings',$2::jsonb) where id=$1",
        [vaultId, JSON.stringify({ answer })],
      );
      replies = [{ statements: [] }];
      requests = [];
      expect((await ask(readerToken, question)).statusCode).toBe(200);
      return ["notes/rollback.md", "notes/calendar.md"].filter((path) =>
        requests[0]!.includes(`"source":"${path} (complete document`),
      );
    };
    try {
      expect(await complete({ focusedRetry: false })).toHaveLength(1);
      expect(
        await complete({ focusedRetry: false, expandedDocuments: 2 }),
      ).toHaveLength(2);
    } finally {
      await db.pool.query(
        "update vaults set retrieval_config='{}'::jsonb where id=$1",
        [vaultId],
      );
    }
  });

  it("does not call complete a document that the prompt had to cut", async () => {
    const long = `${leadBody}\n\n${Array.from(
      { length: 12 },
      (_, n) => `## Annex ${n}\n\n${`Annex ${n} lists hosts. `.repeat(170)}`,
    ).join("\n\n")}`;
    const set = (body: string, settings: unknown) =>
      Promise.all([
        db.pool.query(
          "update knowledge_documents set body_cache=$2 where id=$1",
          [leadId, body],
        ),
        db.pool.query(
          "update vaults set retrieval_config=$2::jsonb where id=$1",
          [vaultId, JSON.stringify(settings)],
        ),
      ]);
    await set(long, {
      settings: { answer: { focusedRetry: false, contextChars: 48_000 } },
    });
    try {
      replies = [{ statements: [] }];
      requests = [];
      const response = await ask(
        readerToken,
        "Which team approves a production rollback after the incident?",
      );
      expect(response.statusCode).toBe(200);
      expect(requests[0]).toContain('"source":"notes/rollback.md (');
      expect(requests[0]).not.toContain("Annex 11 lists hosts");
      expect(requests[0]).not.toContain("notes/rollback.md (complete");
    } finally {
      await set(leadBody, {});
    }
  });

  it("adds the configured answerability guidance to the Writer prompt", async () => {
    process.env.AKP_ANSWER_PROMPT_GUIDANCE = "SOURCE_ATOMIC_V2";
    const module = await import("../src/server.js");
    const guided = module.buildServer({ answerWriterProvider: writer });
    try {
      await guided.ready();
      replies = [{ statements: [] }, { statements: [] }];
      requests = [];
      const response = await guided.inject({
        method: "POST",
        url: "/v1/answer",
        headers: { authorization: `Bearer ${readerToken}` },
        payload: {
          spaceId,
          vaultId,
          query: "Which team approves a production rollback?",
          language: "en",
        },
      });
      expect(response.statusCode).toBe(200);
      expect(requests[0]).toContain("Source-faithful answerability check");
    } finally {
      delete process.env.AKP_ANSWER_PROMPT_GUIDANCE;
      await guided.close();
    }
  });

  it("rejects an unknown answerability guidance", async () => {
    process.env.AKP_ANSWER_PROMPT_GUIDANCE = "LENIENT";
    try {
      const module = await import("../src/server.js");
      expect(() =>
        module.buildServer({ answerWriterProvider: writer }),
      ).toThrow("AKP_ANSWER_PROMPT_GUIDANCE");
    } finally {
      delete process.env.AKP_ANSWER_PROMPT_GUIDANCE;
    }
  });

  it("lists a vault's readable documents for browsing, filtered and paged", async () => {
    const list = (token: string, query = "") =>
      app.inject({
        method: "GET",
        url: `/v1/vaults/${vaultId}/documents${query}`,
        headers: { authorization: `Bearer ${token}` },
      });
    const all = await list(readerToken);
    expect(all.statusCode).toBe(200);
    const body = all.json() as {
      documents: { path: string; trust_tier: string }[];
      total: number;
    };
    expect(body.total).toBe(2);
    expect(body.documents.map((doc) => doc.path)).toEqual([
      "notes/calendar.md",
      "notes/rollback.md",
    ]);
    const filtered = await list(readerToken, "?q=ROLLBACK&limit=1");
    expect(
      (filtered.json() as { documents: { path: string }[] }).documents.map(
        (doc) => doc.path,
      ),
    ).toEqual(["notes/rollback.md"]);
    const outsider = await list(outsiderToken);
    expect([403, 404]).toContain(outsider.statusCode);
    expect(outsider.body).not.toContain("notes/");
  });

  it("gives a caller without vault access no evidence and no Writer call", async () => {
    replies = [];
    requests = [];
    const response = await ask(
      outsiderToken,
      "Which team approves a production rollback after the incident?",
    );
    expect([200, 403]).toContain(response.statusCode);
    if (response.statusCode === 200)
      expect(response.json()).toMatchObject({
        status: "NO_CANDIDATES",
        evidence: [],
      });
    expect(requests).toHaveLength(0);
  });

  it("returns 409 and no text when a cited revision changes during inference", async () => {
    replies = [
      {
        statements: [
          {
            text: "The platform team approves every production rollback.",
            citationId: "SECTION1",
          },
        ],
      },
    ];
    requests = [];
    duringInference = async () => {
      await db.pool.query(
        "update knowledge_documents set current_revision=$2 where id=$1",
        [leadId, `${revision}-changed`],
      );
    };
    try {
      const response = await ask(
        readerToken,
        "Which team approves a production rollback after the incident?",
      );
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        code: "ANSWER_AUTHORIZATION_CHANGED_AFTER_INFERENCE",
      });
    } finally {
      duringInference = undefined;
      await db.pool.query(
        "update knowledge_documents set current_revision=$2 where id=$1",
        [leadId, revision],
      );
    }
  });

  it("keeps every answer: whoever was cut gets it without paying again", async () => {
    const questionId = randomUUID();
    const question = (token: string, query: string, id = questionId) =>
      app.inject({
        method: "POST",
        url: "/v1/answer",
        headers: { authorization: `Bearer ${token}` },
        payload: { questionId: id, spaceId, vaultId, query, language: "en" },
      });
    const get = (token: string, path = "") =>
      app.inject({
        url: `/v1/questions${path}`,
        headers: { authorization: `Bearer ${token}` },
      });
    const query = "Who approves a production rollback?";
    requests = [];
    replies = [
      {
        statements: [
          {
            text: "The platform team approves every rollback.",
            citationId: "SECTION1",
          },
        ],
      },
    ];
    // While it is being written, asking again does not write another.
    let meanwhile: Awaited<ReturnType<typeof question>> | undefined;
    duringInference = async () => {
      meanwhile ??= await question(readerToken, query);
    };
    const first = await question(readerToken, query);
    duringInference = undefined;
    expect(meanwhile!.statusCode).toBe(202);
    expect(meanwhile!.json()).toEqual({ status: "RUNNING", questionId });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ status: "ANSWERED", questionId });

    const again = await question(readerToken, query);
    expect(again.json()).toEqual(first.json());
    expect(requests).toHaveLength(1);
    expect((await question(readerToken, "Something else?")).statusCode).toBe(
      409,
    );

    const { questions } = (await get(readerToken)).json();
    expect(questions[0]).toMatchObject({
      id: questionId,
      question: query,
      state: "DONE",
    });
    const about = async (words: string) =>
      (await get(readerToken, `?q=${encodeURIComponent(words)}`)).json()
        .questions.length;
    expect(await about("rollback approves")).toBeGreaterThan(0);
    expect(await about("rollback zebra")).toBe(0);
    const kept = (await get(readerToken, `/${questionId}`)).json().question;
    expect(kept.response).toEqual(first.json());

    // An assistant of the person and the person share one history, of
    // searches too, each marked with who made it.
    const {
      rows: [person],
    } = await db.pool.query<{ id: string }>(
      "select id from principals where user_id=$1 and kind='HUMAN'",
      [readerId],
    );
    const search = await app.inject({
      method: "POST",
      url: "/v1/search",
      headers: { authorization: `Bearer ${readerToken}` },
      payload: { spaceId, vaultId, query: "rollback records", limit: 5 },
    });
    expect(search.statusCode, search.body).toBe(200);
    let searched: Record<string, unknown> | undefined;
    for (let tries = 0; tries < 40 && !searched; tries += 1) {
      await new Promise((done) => setTimeout(done, 50));
      searched = (await get(readerToken, "?q=records&by=PERSON")).json()
        .questions[0];
    }
    expect(searched).toMatchObject({
      kind: "SEARCH",
      question: "rollback records",
      askedBy: { kind: "PERSON" },
      changedSince: false,
    });
    // The one the server makes to answer is not somebody's search.
    expect(
      (await get(readerToken, "?limit=100"))
        .json()
        .questions.filter(
          (one: { kind: string; question: string }) =>
            one.kind === "SEARCH" && one.question === query,
        ),
    ).toEqual([]);
    expect((await get(readerToken, "?by=AGENT")).json().questions).toEqual([]);
    expect(person?.id).toBeTruthy();

    // Nobody else's, and closed again when what it cites is.
    expect((await get(outsiderToken, `/${questionId}`)).statusCode).not.toBe(
      200,
    );
    const seen = (enabled: boolean) =>
      db.pool.query(
        "update vault_memberships set enabled=$3 where user_id=$1 and vault_id=$2",
        [readerId, vaultId, enabled],
      );
    await seen(false);
    const closed = await get(readerToken, `/${questionId}`);
    await seen(true);
    expect(closed.statusCode).not.toBe(200);
    expect(closed.body).not.toContain("platform team");

    // The server stopped while it was writing one.
    await db.pool.query(
      `update asked_questions set state='RUNNING',response=null,
              alive_at=now()-interval '10 minutes' where id=$1`,
      [questionId],
    );
    expect(
      (await get(readerToken, `/${questionId}`)).json().question.state,
    ).toBe("INTERRUPTED");
    // An assistant reads what its person asked and cannot make it disappear.
    const {
      rows: [helper],
    } = await db.pool.query<{ id: string }>(
      `insert into principals(kind,user_id,parent_principal_id,vault_id,
         display_name,allowed_actions)
       values('MAINTENANCE_JOB',$1,$2,$3,'Helper',array['knowledge:read'])
       returning id`,
      [readerId, person!.id, vaultId],
    );
    const asHelper = { id: questionId, principalId: helper!.id };
    expect(await readQuestion(db, asHelper)).toBeTruthy();
    expect(await deleteQuestion(db, asHelper)).toBe(false);
    await db.pool.query("delete from principals where id=$1", [helper!.id]);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/v1/questions/${questionId}`,
          headers: { authorization: `Bearer ${readerToken}` },
        })
      ).statusCode,
    ).toBe(200);
    expect((await get(readerToken, `/${questionId}`)).statusCode).toBe(404);
  });
});
