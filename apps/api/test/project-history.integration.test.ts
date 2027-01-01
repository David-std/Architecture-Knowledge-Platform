import { createHash, randomUUID } from "node:crypto";
import { Postgres } from "@akp/postgres";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  callApi,
  createAccount,
  signInAtConsole,
  type ConsoleSession,
} from "./console-session.js";

const run = randomUUID().slice(0, 8);
const password = `correct horse ${run}`;

let db: Postgres;
let app: FastifyInstance;
let owner: ConsoleSession;
let mate: ConsoleSession;
let mateId: string;
let agent: string;
let spaceId: string;
let vaultId: string;
let approvedId: string;

const call = (
  who: ConsoleSession | string | null,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  body?: object | Buffer,
) => callApi(app, who, method, url, body);

const entry = (change: object = {}, content: object = {}) => ({
  vaultId,
  title: "Backoff of the payment queue",
  content: {
    asked: "Payments must not be lost when the bank is down.",
    done: "Three backoff strategies were measured against a simulated outage.",
    results: "Exponential backoff with jitter recovered 100 of 100 payments.",
    decisions: [
      {
        decision: "Retry payments with exponential backoff and jitter",
        why: "It recovered every payment and did not flood the bank.",
        decidedBy: "PERSON",
        leftAside: [
          { option: "A fixed wait", why: "All the retries arrived together." },
        ],
      },
    ],
    pending: "Measure it with two banks.",
    references: [{ kind: "COMMIT", value: "abc1234" }],
    ...content,
  },
  ...change,
});

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  db = new Postgres(process.env.DATABASE_URL!);
  const { buildServer } = await import("../src/server.js");
  app = buildServer();
  const person = async (name: string) => {
    const email = `${name}-${run}@example.test`;
    const id = await createAccount(db, { email, name, password });
    return { id, session: await signInAtConsole(app, { email, password }) };
  };
  const first = await person("lead");
  owner = first.session;
  await db.pool.query(
    `insert into organization_memberships(organization_id,user_id,role)
     select id,$1,'OWNER' from organizations where slug='local'`,
    [first.id],
  );
  const { organization } = (
    await call(owner, "POST", "/v1/organizations", { name: `Team ${run}` })
  ).body;
  spaceId = (
    await call(owner, "POST", `/v1/organizations/${organization.id}/spaces`, {
      name: "Payments",
    })
  ).body.space.id;
  vaultId = (
    await call(owner, "POST", `/v1/spaces/${spaceId}/bases`, {
      name: `Notes ${run}`,
    })
  ).body.base.id;
  const second = await person("mate");
  mateId = second.id;
  await db.pool.query(
    "insert into organization_memberships(organization_id,user_id,role) values($1,$2,'MEMBER')",
    [organization.id, mateId],
  );
  await db.pool.query(
    "insert into memberships(user_id,space_id,role,path_prefix) values($1,$2,'CONTRIBUTOR',null)",
    [mateId, spaceId],
  );
  await db.pool.query(
    `insert into vault_memberships(user_id,vault_id,role,path_prefix)
     values($1,$2,'CONTRIBUTOR',null) on conflict do nothing`,
    [mateId, vaultId],
  );

  // Signed in with what they may read now.
  mate = await signInAtConsole(app, {
    email: `mate-${run}@example.test`,
    password,
  });

  const revision = `history-${run}`;
  const text = "Payments are retried with a fixed backoff of one minute.";
  approvedId = (
    await db.pool.query<{ id: string }>(
      `insert into knowledge_documents(
         space_id,vault_id,path,external_id,title,type,lifecycle,trust_tier,
         current_revision,body_cache,frontmatter,aliases,layer,content_hash,
         token_estimate,raw_links)
       values($1,$2,'rules/backoff.md',$3,'Backoff of payments','rule','ACTIVE',
              'HUMAN_REVIEWED',$4,$5,'{}'::jsonb,'{}','rules',$6,10,'[]'::jsonb)
       returning id`,
      [
        spaceId,
        vaultId,
        `RULE-${run}`,
        revision,
        text,
        createHash("sha256").update(text).digest("hex"),
      ],
    )
  ).rows[0]!.id;
  await db.pool.query(
    `insert into knowledge_units(
       document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
       content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
       token_estimate,document_revision,permissions,locator,structural_order,
       container_only,embedding_eligible)
     values($1,$2,$3,'one','PARAGRAPH','{"Backoff of payments"}',$4,$5,$6,
            'ACTIVE','HUMAN_REVIEWED','{}',20,$6,'{}'::jsonb,'{}'::jsonb,1,
            false,true)`,
    [
      approvedId,
      spaceId,
      vaultId,
      text,
      createHash("sha256").update(text).digest("hex"),
      revision,
    ],
  );
  await db.pool.query("delete from vault_index_revisions where vault_id=$1", [
    vaultId,
  ]);
  await db.pool.query(
    `insert into vault_index_revisions(
       space_id,vault_id,corpus_revision,lexical_revision,vector_revision,
       graph_revision,context_pack_revision,status,warnings)
     values($1,$2,$3,$3,$3,$3,$3,'CONSISTENT','[]'::jsonb)`,
    [spaceId, vaultId, revision],
  );

  const started = await call(null, "POST", "/v1/connections/device", {
    clientName: "Assistant",
  });
  await call(
    owner,
    "POST",
    `/v1/connections/device/${started.body.userCode}/decision`,
    { approve: true },
  );
  const { token } = (
    await call(null, "POST", "/v1/connections/device/token", {
      deviceCode: started.body.deviceCode,
    })
  ).body;
  agent = (await call(token, "POST", "/v1/connections/token", { vaultId })).body
    .token;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.pool.end().catch(() => undefined);
});

describe("the history of a project", () => {
  let id: string;

  it("is written by an assistant and read at once by the team", async () => {
    const written = await call(agent, "POST", "/v1/history", entry());
    expect(written.status, JSON.stringify(written.body)).toBe(201);
    expect(written.body.reviewed).toBe(false);
    id = written.body.id;
    const { entries } = (await call(mate, "GET", "/v1/history")).body;
    expect(entries).toEqual([
      expect.objectContaining({
        id,
        mine: false,
        decisions: 1,
        writtenBy: expect.objectContaining({ kind: "AGENT", person: "lead" }),
      }),
    ]);
    const whole = await call(mate, "GET", `/v1/history/${id}`);
    expect(whole.body.entry.content.results).toContain("100 of 100");
  });

  it("is found by what it speaks of, whatever the ending of its words", async () => {
    const found = async (q: string) =>
      (await call(mate, "GET", `/v1/history?${new URLSearchParams({ q })}`))
        .body.entries;
    expect(await found("retry payment jitters")).toEqual([
      expect.objectContaining({
        id,
        reviewed: false,
        excerpt: expect.stringContaining("jitter"),
      }),
    ]);
    expect(await found("holiday calendar of the office")).toEqual([]);
  });

  it("comes with a search, apart from what is approved", async () => {
    const search = (who: ConsoleSession | string, body: object = {}) =>
      call(who, "POST", "/v1/search", {
        query: "backoff of payments with jitter",
        spaceId,
        vaultId,
        view: "BRIEF",
        ...body,
      });
    const { body } = await search(agent);
    expect(body.history).toEqual([expect.objectContaining({ id })]);
    const approved = [...body.hits, ...body.exploratoryHits];
    expect(
      approved.map((hit: { documentId: string }) => hit.documentId),
    ).toEqual([approvedId]);
  });

  it("carries what its writer asked AKP on the way, noted by AKP", async () => {
    // It is noted right after the search is answered.
    await vi.waitFor(async () => {
      const { rowCount } = await db.pool.query(
        "select 1 from asked_questions where vault_id=$1 and question=$2",
        [vaultId, "backoff of payments with jitter"],
      );
      expect(rowCount).toBeGreaterThan(0);
    }, 10_000);
    const noted = await call(agent, "POST", "/v1/history", {
      ...entry({ title: "With what was looked at" }),
    });
    const url = `/v1/history/${noted.body.id}`;
    const { consulted } = (await call(owner, "GET", url)).body.entry;
    expect(consulted).toEqual([
      expect.objectContaining({
        question: "backoff of payments with jitter",
        kind: "SEARCH",
        found: [expect.objectContaining({ documentId: approvedId })],
      }),
    ]);
    // Once told, it is not told again.
    const next = await call(agent, "POST", "/v1/history", {
      ...entry({ title: "Nothing looked at" }),
    });
    const nextUrl = `/v1/history/${next.body.id}`;
    expect((await call(owner, "GET", nextUrl)).body.entry.consulted).toEqual(
      [],
    );
    await call(owner, "DELETE", url);
    await call(owner, "DELETE", nextUrl);
  });

  it("tells each person once what is new, whichever of their agents asks", async () => {
    const news = async (who: ConsoleSession | string) =>
      (await call(who, "GET", `/v1/history-news?vaultId=${vaultId}`)).body;
    const first = await news(mate);
    expect(first.entries.map((one: { id: string }) => one.id)).toEqual([id]);
    // Its own is no news.
    expect((await news(owner)).entries).toEqual([]);
    expect(
      (
        await call(mate, "POST", "/v1/history-news/seen", {
          vaultId,
          until: first.until,
        })
      ).status,
    ).toBe(200);
    expect((await news(mate)).entries).toEqual([]);
    const theirs = await call(mate, "POST", "/v1/history", {
      ...entry({ title: "Seen from the other side" }),
    });
    // The agent asks, and its person is up to date too.
    const forAgent = await news(agent);
    expect(forAgent.entries).toEqual([
      expect.objectContaining({ id: theirs.body.id }),
    ]);
    await call(agent, "POST", "/v1/history-news/seen", {
      vaultId,
      until: forAgent.until,
    });
    expect((await news(owner)).entries).toEqual([]);
    await call(mate, "DELETE", `/v1/history/${theirs.body.id}`);
  });

  it("brings what was approved, and leaves for later what cannot be read yet", async () => {
    const approve = async (path: string, minutesAgo: number) => {
      await db.pool.query(
        `insert into reviews(space_id,vault_id,branch_name,base_commit,
           head_commit,status,impact_manifest,validation_report,updated_at)
         values($1,$2,'b','c','d','APPROVED',$3::jsonb,'{}'::jsonb,
                now()-make_interval(mins=>$4))`,
        [
          spaceId,
          vaultId,
          JSON.stringify({ summary: path, proposedChanges: [{ path }] }),
          minutesAgo,
        ],
      );
    };
    // As it is published: under managed/.
    await db.pool.query(
      "update knowledge_documents set path='managed/'||path where id=$1",
      [approvedId],
    );
    await approve("rules/backoff.md", 5);
    await approve("rules/not-indexed-yet.md", 2);
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const { body } = await call(
      agent,
      "GET",
      `/v1/history-news?${new URLSearchParams({ vaultId, since })}`,
    );
    expect(body.approved).toEqual([
      expect.objectContaining({
        documents: [expect.objectContaining({ id: approvedId, type: "rule" })],
      }),
    ]);
    expect(body.onItsWay).toBe(1);
    expect(Date.now() - Date.parse(body.until)).toBeGreaterThan(100_000);
    // What was replaced since is no news, and nobody waits for it.
    await db.pool.query(
      "update knowledge_documents set lifecycle='SUPERSEDED' where id=$1",
      [approvedId],
    );
    await db.pool.query(
      `delete from reviews where vault_id=$1
          and impact_manifest->>'summary'='rules/not-indexed-yet.md'`,
      [vaultId],
    );
    const after = await call(
      agent,
      "GET",
      `/v1/history-news?${new URLSearchParams({ vaultId, since })}`,
    );
    expect(after.body).toMatchObject({ approved: [], onItsWay: 0 });
    await db.pool.query(
      "update knowledge_documents set lifecycle='ACTIVE' where id=$1",
      [approvedId],
    );
    await db.pool.query("delete from reviews where vault_id=$1", [vaultId]);
  });

  it("is corrected only by its own people, and keeps what it said", async () => {
    const change = { title: "Backoff of the payments, measured" };
    expect(
      (await call(mate, "PATCH", `/v1/history/${id}`, change)).status,
    ).toBe(404);
    expect(
      (await call(owner, "PATCH", `/v1/history/${id}`, change)).status,
    ).toBe(200);
    const { rows } = await db.pool.query(
      "select title from history_entry_versions where entry_id=$1",
      [id],
    );
    expect(rows).toEqual([{ title: "Backoff of the payment queue" }]);
    expect(
      (await call(mate, "GET", `/v1/history/${id}`)).body.entry,
    ).toMatchObject({ title: change.title, corrections: 1 });
  });

  it("keeps to its writer what is not for the team", async () => {
    const own = await call(agent, "POST", "/v1/history", {
      ...entry({ title: "Doubts about jitter", visibility: "ME" }),
    });
    const url = `/v1/history/${own.body.id}`;
    expect((await call(owner, "GET", url)).status).toBe(200);
    expect((await call(mate, "GET", url)).status).toBe(404);
    expect(
      (await call(mate, "GET", "/v1/history?q=doubts+jitter")).body.entries.map(
        (one: { id: string }) => one.id,
      ),
    ).not.toContain(own.body.id);
    // Written with mistakes it is found too, by whoever may read it.
    const misspelt = "/v1/history?q=duobts+jittr";
    const foundBy = async (who: ConsoleSession | string) =>
      (await call(who, "GET", misspelt)).body.entries.map(
        (one: { id: string }) => one.id,
      );
    expect(await foundBy(owner)).toContain(own.body.id);
    expect(await foundBy(mate)).not.toContain(own.body.id);
    expect((await call(agent, "DELETE", url)).status).toBe(403);
    expect((await call(mate, "DELETE", url)).status).toBe(404);
    expect((await call(owner, "DELETE", url)).status).toBe(200);
  });

  it("keeps from agents what others wrote when the base sets a floor", async () => {
    const theirs = await call(mate, "POST", "/v1/history", {
      ...entry({ title: "Backoff seen by a colleague" }),
    });
    expect(theirs.status, JSON.stringify(theirs.body)).toBe(201);
    const url = `/v1/history/${theirs.body.id}`;
    expect((await call(agent, "GET", url)).status).toBe(200);
    const settings = `/v1/vaults/${vaultId}/retrieval-settings`;
    expect(
      (
        await call(owner, "PUT", settings, {
          agents: { minimumTrust: "HUMAN_REVIEWED" },
        })
      ).status,
    ).toBe(200);
    expect((await call(agent, "GET", url)).status).toBe(404);
    expect((await call(agent, "GET", `/v1/history/${id}`)).status).toBe(200);
    expect((await call(owner, "GET", url)).status).toBe(200);
    expect((await call(owner, "PUT", settings, {})).status).toBe(200);
    await call(mate, "DELETE", url);
  });

  it("refuses credentials, and whoever reads only a folder", async () => {
    const secret = await call(owner, "POST", "/v1/history", {
      ...entry({}, { done: `Used ghp_${"a1".repeat(20)}` }),
    });
    expect(secret.status).toBe(422);
    expect(secret.body.code).toBe("HISTORY_HAS_CREDENTIALS");
    expect(JSON.stringify(secret.body)).not.toContain("ghp_");
    await db.pool.query(
      "update vault_memberships set path_prefix='rules' where user_id=$1 and vault_id=$2",
      [mateId, vaultId],
    );
    expect((await call(mate, "GET", "/v1/history")).body.entries).toEqual([]);
    expect((await call(mate, "GET", `/v1/history/${id}`)).status).toBe(404);
    await db.pool.query(
      "update vault_memberships set path_prefix=null where user_id=$1 and vault_id=$2",
      [mateId, vaultId],
    );
  });

  it("goes out whole, or only what is of one", async () => {
    const page = async (who: ConsoleSession, more = "") =>
      (
        await app.inject({
          url: `/v1/history-export?vaultId=${vaultId}${more}`,
          headers: { cookie: who.cookie },
        })
      ).body;
    expect(await page(mate)).toContain("## Backoff of the payments, measured");
    expect(await page(mate, "&mine=true")).toBe("# Historial del proyecto");
    expect(await page(owner, "&mine=true")).toContain("Se dejó de lado");
  });

  it("goes out as a page of its own", async () => {
    const response = await app.inject({
      url: `/v1/history/${id}/export?language=en`,
      headers: { authorization: `Bearer ${agent}` },
    });
    expect(response.headers["content-type"]).toContain("text/markdown");
    expect(response.body).toContain("- A fixed wait: All the retries");
  });

  it("goes to review only compared with what is approved, and is a decision before a policy", async () => {
    const propose = (body: object) =>
      call(agent, "POST", `/v1/history/${id}/proposals`, body);
    const { body: compared } = await call(
      agent,
      "GET",
      `/v1/history/${id}/related`,
    );
    expect(compared).toMatchObject({
      decisions: [{ decision: 0, proposed: [] }],
      related: [{ documentId: approvedId, decisions: [0] }],
    });
    // As the console reads a page: without the code that a change needs.
    const page = await app.inject({
      url: `/v1/history/${id}/related`,
      headers: { cookie: owner.cookie },
    });
    expect(page.statusCode, page.body).toBe(200);
    expect(page.json().related).toHaveLength(1);
    const missing = await propose({});
    expect(missing.status).toBe(409);
    expect(missing.body).toMatchObject({
      code: "HISTORY_NOT_COMPARED",
      related: [{ documentId: approvedId }],
    });
    const judged = (verdict: string, more: object = {}) => [
      {
        documentId: approvedId,
        verdict,
        why: "The wait is no longer fixed.",
        ...more,
      },
    ];
    const early = await propose({
      kind: "policy",
      evaluation: judged("REPLACES"),
    });
    expect(early.body.code).toBe("HISTORY_DECISION_NOT_APPROVED");
    // Two rules that say the opposite are never in force together.
    const against = await propose({ evaluation: judged("CONTRADICTS") });
    expect(against.body).toMatchObject({
      code: "HISTORY_CONTRADICTS",
      documentIds: [approvedId],
    });
    expect((await propose({ evaluation: judged("AMENDS") })).status).toBe(400);
    const amended = await propose({
      evaluation: judged("AMENDS", {
        newText: "Payments are retried with a growing backoff.",
      }),
    });
    expect(amended.status, JSON.stringify(amended.body)).toBe(201);
    const { reviewId, changes } = amended.body;
    expect(changes).toHaveLength(2);
    expect(changes[1]).toEqual({
      path: "rules/backoff.md",
      content: expect.stringMatching(
        /^---\ntype: "rule"\n[^]*\n---\n\nPayments are retried with a growing backoff\.\n$/u,
      ),
    });
    const again = await propose({ evaluation: judged("REPLACES") });
    expect(again.body).toMatchObject({
      code: "HISTORY_ALREADY_PROPOSED",
      reviewId,
    });
    await db.pool.query("update reviews set status='REJECTED' where id=$1", [
      reviewId,
    ]);
    const replaced = await propose({ evaluation: judged("REPLACES") });
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(201);
    expect(replaced.body.changes).toHaveLength(1);
    expect(replaced.body.changes[0].content).toContain(
      `supersedes: ["RULE-${run}"]`,
    );
    const { entry: after } = (await call(owner, "GET", `/v1/history/${id}`))
      .body;
    expect(after.proposals).toHaveLength(2);
    expect(after.proposals[1]).toMatchObject({
      reviewId: replaced.body.reviewId,
      kind: "decision",
      status: "PENDING",
      evaluation: judged("REPLACES"),
    });
    // Who may propose takes part in the review of another, without deciding.
    const review = `/v1/reviews/${replaced.body.reviewId}`;
    const said = await call(mate, "POST", `${review}/comments`, {
      body: "Does it also hold for refunds?",
    });
    expect(said.status, JSON.stringify(said.body)).toBe(201);
    const decided = await call(mate, "POST", `${review}/decision`, {
      decision: "APPROVE",
      reason: "I may not",
    });
    expect(decided.status).toBe(403);
    await db.pool.query("update reviews set status='APPROVED' where id=$1", [
      replaced.body.reviewId,
    ]);
    const policy = await propose({
      kind: "policy",
      evaluation: judged("REPLACES"),
    });
    // A policy is a rule kept with the policies: every base takes it.
    expect(policy.status, JSON.stringify(policy.body)).toBe(201);
    expect(policy.body.changes[0]).toMatchObject({
      path: expect.stringMatching(/^policies\//u),
      content: expect.stringContaining('type: "rule"'),
    });
    // What the team approved has to be readable where it came from.
    const hidden = await call(owner, "PATCH", `/v1/history/${id}`, {
      visibility: "ME",
    });
    expect(hidden.body.code).toBe("HISTORY_BEHIND_A_DECISION");
  });
});

describe("what comes after a proposal", () => {
  const two = (first: string, second: string) => ({
    decisions: [first, second].map((decision) => ({
      decision,
      why: "Because.",
      decidedBy: "PERSON",
      leftAside: [],
    })),
  });
  const unrelated = async (id: string) =>
    (await call(agent, "GET", `/v1/history/${id}/related`)).body.related.map(
      ({ documentId }: { documentId: string }) => ({
        documentId,
        verdict: "UNRELATED",
        why: "It speaks of something else.",
      }),
    );
  const setStatus = (reviewId: string, status: string, reason = "") =>
    db.pool.query(
      "update reviews set status=$2,decision_reason=$3,updated_at=now() where id=$1",
      [reviewId, status, reason],
    );

  it("comes back with its reason, is corrected and takes the place of the first", async () => {
    const { id } = (
      await call(agent, "POST", "/v1/history", {
        ...entry(
          { title: "Two decisions" },
          two("Use one queue", "Keep a log"),
        ),
      })
    ).body;
    const url = `/v1/history/${id}`;
    // Without saying which, both of them.
    const first = await call(agent, "POST", `${url}/proposals`, {
      evaluation: await unrelated(id),
    });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.decisions).toEqual([0, 1]);
    await setStatus(
      first.body.reviewId,
      "CHANGES_REQUESTED",
      "Say which queue",
    );
    const news = (
      await call(agent, "GET", `/v1/history-news?vaultId=${vaultId}`)
    ).body;
    expect(news.toCorrect).toEqual([
      expect.objectContaining({ entryId: id, reason: "Say which queue" }),
    ]);
    const { proposals } = (await call(agent, "GET", url)).body.entry;
    expect(proposals[0].reason).toBe("Say which queue");
    // What was asked to change is changed, in the entry too.
    const told = (await call(agent, "GET", url)).body.entry.content;
    const rewritten = await call(agent, "PATCH", url, {
      content: { ...told, ...two("Use one queue of payments", "Keep a log") },
    });
    expect(rewritten.status, JSON.stringify(rewritten.body)).toBe(200);
    const second = await call(agent, "POST", `${url}/proposals`, {
      evaluation: await unrelated(id),
    });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    const { rows } = await db.pool.query(
      "select status from reviews where id=$1",
      [first.body.reviewId],
    );
    expect(rows[0].status).toBe("REJECTED");
    await setStatus(second.body.reviewId, "APPROVED");
    const content = (await call(agent, "GET", url)).body.entry.content;
    // While it is being reviewed or once approved, its text is what was read.
    const changed = await call(agent, "PATCH", url, {
      content: { ...content, ...two("Use two queues", "Keep a log") },
    });
    expect(changed.body).toMatchObject({
      code: "HISTORY_DECISION_PROPOSED",
      decision: "Use one queue of payments",
    });
    // One more in front: each approval stays with its own decision.
    const more = two("Use one queue of payments", "Keep a log").decisions;
    const moved = await call(agent, "PATCH", url, {
      content: {
        ...content,
        decisions: [{ ...more[0], decision: "Write it down" }, ...more],
      },
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const after = (await call(agent, "GET", url)).body.entry.proposals.filter(
      (one: { status: string }) => one.status === "APPROVED",
    );
    expect(
      after.map((one: { decision: number }) => one.decision).sort(),
    ).toEqual([1, 2]);
    const policy = await call(agent, "POST", `${url}/proposals`, {
      kind: "policy",
      decisions: [0],
      evaluation: await unrelated(id),
    });
    expect(policy.body.code).toBe("HISTORY_DECISION_NOT_APPROVED");
    const versions = (await call(mate, "GET", `${url}/versions`)).body.versions;
    expect(versions).toHaveLength(2);
    expect(versions[0].content.decisions).toHaveLength(2);
    await call(owner, "DELETE", url);
  });

  it("does not take for read what it did not give, and says what stopped holding", async () => {
    const news = async (more = "") =>
      (
        await call(
          agent,
          "GET",
          `/v1/history-news?vaultId=${vaultId}&limit=2${more}`,
        )
      ).body;
    const seen = (until: string) =>
      call(agent, "POST", "/v1/history-news/seen", { vaultId, until });
    await seen(new Date().toISOString());
    const ids: string[] = [];
    for (const title of ["One", "Two", "Three"])
      ids.push(
        (await call(mate, "POST", "/v1/history", entry({ title }))).body.id,
      );
    const first = await news();
    expect(first.entries.map((one: { title: string }) => one.title)).toEqual([
      "One",
      "Two",
    ]);
    expect(first.more).toBe(true);
    await seen(first.until);
    const rest = await news();
    expect(rest.entries.map((one: { title: string }) => one.title)).toEqual([
      "Three",
    ]);
    expect(rest.more).toBe(false);
    // The rules that hold come each time: a new conversation knows none.
    expect(rest.inForce).toEqual([expect.objectContaining({ id: approvedId })]);
    await seen(rest.until);
    await db.pool.query(
      "update knowledge_documents set lifecycle='ARCHIVED',updated_at=now() where id=$1",
      [approvedId],
    );
    const gone = await news();
    expect(gone.withdrawn).toEqual([
      expect.objectContaining({ title: "Backoff of payments" }),
    ]);
    expect(gone.inForce).toEqual([]);
    await db.pool.query(
      "update knowledge_documents set lifecycle='ACTIVE' where id=$1",
      [approvedId],
    );
    // Whoever administers the base takes out what somebody shared by mistake;
    // what is only of its writer is not even seen.
    const url = `/v1/history/${ids[0]}`;
    expect((await call(owner, "GET", url)).body.mayDelete).toBe(true);
    expect((await call(owner, "DELETE", url)).status).toBe(200);
    for (const id of ids.slice(1))
      await call(mate, "DELETE", `/v1/history/${id}`);
  });
});

describe("a whole conversation", () => {
  it("is brought up to date when it goes on, and never written over by another", async () => {
    const say = (...texts: string[]) =>
      texts.map((text, index) => ({
        by: index % 2 ? "AGENT" : "PERSON",
        text,
      }));
    const keep = (messages: object[], who: ConsoleSession | string = agent) =>
      call(who, "POST", "/v1/history-conversations", {
        vaultId,
        title: "chat",
        messages,
      });
    const first = await keep(say("Hello", "Hi", "One"));
    expect(first.body).toMatchObject({ state: "NEW", added: 3 });
    const url = `/v1/history-conversations/${first.body.id}`;
    await call(owner, "PATCH", url, { visibility: "TEAM" });
    // The same one later, brought by the person of that assistant.
    const later = await keep(say("Hello", "Hi", "One and more", "Two"), owner);
    expect(later.status).toBe(200);
    expect(later.body).toMatchObject({
      id: first.body.id,
      state: "UPDATED",
      added: 1,
    });
    expect((await call(mate, "GET", url)).body.conversation).toMatchObject({
      visibility: "TEAM",
      messageCount: 4,
    });
    // Asked to be shared the next time, it is.
    await call(owner, "PATCH", url, { visibility: "ME" });
    const shared = await call(agent, "POST", "/v1/history-conversations", {
      vaultId,
      title: "chat",
      visibility: "TEAM",
      messages: say("Hello", "Hi", "One and more", "Two"),
    });
    expect(shared.body.state).toBe("UP_TO_DATE");
    expect((await call(mate, "GET", url)).status).toBe(200);
    expect(
      (await call(mate, "GET", "/v1/history-conversations?q=one+more")).body
        .conversations,
    ).toHaveLength(1);
    expect(
      (await call(mate, "GET", "/v1/history-conversations?q=nowhere")).body
        .conversations,
    ).toEqual([]);
    // An older copy of it takes nothing away.
    expect((await keep(say("Hello", "Hi"))).body).toMatchObject({
      id: first.body.id,
      state: "UP_TO_DATE",
    });
    // Known by the code of its client, although somebody went back in it.
    const coded = async (session: string, ...texts: string[]) =>
      (
        await call(agent, "POST", "/v1/history-conversations", {
          vaultId,
          title: "export",
          messages: say(...texts),
          session,
        })
      ).body;
    const s1 = await coded("s-1", "Start", "First answer");
    const s2 = await coded("s-2", "Start", "First answer");
    expect([s1.state, s2.state]).toEqual(["NEW", "NEW"]);
    expect(await coded("s-1", "Start", "Another answer", "More")).toMatchObject(
      {
        id: s1.id,
        state: "UPDATED",
      },
    );
    expect(await coded("s-1", "Start")).toMatchObject({
      id: s1.id,
      state: "UP_TO_DATE",
    });
    for (const { id } of [s1, s2])
      await call(owner, "DELETE", `/v1/history-conversations/${id}`);
    // Another that begins the same, and the same one of somebody else.
    const another = await keep(say("Hello", "What do you need?"));
    expect(another.body.state).toBe("NEW");
    const theirs = await keep(say("Hello", "Hi", "One and more", "Two"), mate);
    expect(theirs.body.state).toBe("NEW");
    expect((await call(owner, "GET", url)).body.conversation.messageCount).toBe(
      4,
    );
    for (const [id, who] of [
      [first.body.id, owner],
      [another.body.id, owner],
      [theirs.body.id, mate],
    ] as const)
      await call(who, "DELETE", `/v1/history-conversations/${id}`);
  });

  it("goes straight to a page to share, and nothing is kept", async () => {
    const response = await app.inject({
      method: "POST",
      url: `/v1/history-conversations/file?${new URLSearchParams({ vaultId, title: "Apart", onlyRead: "true", language: "en" })}`,
      headers: {
        authorization: `Bearer ${agent}`,
        "content-type": "application/octet-stream",
      },
      payload: Buffer.from(
        JSON.stringify([
          { role: "user", content: `Hello\nghp_${"d4".repeat(20)}` },
          { role: "assistant", content: "Hi" },
        ]),
      ),
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).toBe(
      "# Apart\n\n## Person\n\nHello\n[…]\n\n## Agent\n\nHi",
    );
    expect(
      (await call(owner, "GET", "/v1/history-conversations")).body
        .conversations,
    ).toEqual([]);
  });

  it("is taken from the file its client keeps, without what the tools did", async () => {
    const line = (value: object) => JSON.stringify(value);
    const log = [
      line({ type: "user", message: { role: "user", content: "Why slow?" } }),
      line({
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", content: "x".repeat(3_000_000) }],
        },
      }),
      line({
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "text", text: `Used ghp_${"c3".repeat(20)}` }],
        },
      }),
    ].join("\n");
    const send = (body: string) =>
      call(
        agent,
        "POST",
        `/v1/history-conversations/file?${new URLSearchParams({ vaultId, title: "A log" })}`,
        Buffer.from(body),
      );
    const kept = await send(log);
    expect(kept.status, JSON.stringify(kept.body)).toBe(201);
    const url = `/v1/history-conversations/${kept.body.id}`;
    expect((await call(owner, "GET", url)).body.conversation).toMatchObject({
      visibility: "ME",
      messageCount: 2,
      messages: [
        { by: "PERSON", text: "Why slow?" },
        { by: "AGENT", text: "[…]" },
      ],
    });
    expect((await send("only some notes")).body.code).toBe(
      "NOT_A_CONVERSATION",
    );
    const one = { messages: [{ role: "user", content: "Hi" }] };
    expect((await send(JSON.stringify([one, one]))).body).toEqual({
      code: "SEVERAL_CONVERSATIONS",
      conversations: 2,
    });
    await call(owner, "DELETE", url);
  });

  it("is of whoever had it until they share it, without credentials", async () => {
    const kept = await call(agent, "POST", "/v1/history-conversations", {
      vaultId,
      title: "Payments",
      messages: [
        { by: "PERSON", text: `Look\nkey ghp_${"b2".repeat(20)}\nthanks` },
        { by: "AGENT", text: "Seen." },
      ],
    });
    expect(kept.status, JSON.stringify(kept.body)).toBe(201);
    expect(kept.body.linesLeftOut).toBe(1);
    const url = `/v1/history-conversations/${kept.body.id}`;
    const { conversation } = (await call(owner, "GET", url)).body;
    expect(conversation.messages[0].text).toBe("Look\n[…]\nthanks");
    expect((await call(mate, "GET", url)).status).toBe(404);
    const share = { visibility: "TEAM" };
    expect((await call(agent, "PATCH", url, share)).status).toBe(403);
    expect((await call(mate, "PATCH", url, share)).status).toBe(404);
    expect((await call(owner, "PATCH", url, share)).status).toBe(200);
    expect((await call(mate, "GET", url)).status).toBe(200);
    const page = await app.inject({
      url: `${url}/export`,
      headers: { authorization: `Bearer ${agent}` },
    });
    expect(page.body).toContain("## Persona");

    const linked = await call(agent, "POST", "/v1/history", {
      ...entry({ title: "From the talk", conversationId: kept.body.id }),
    });
    expect(linked.status).toBe(201);
    expect(
      (
        await call(mate, "POST", "/v1/history", {
          ...entry({ conversationId: kept.body.id }),
        })
      ).status,
    ).toBe(404);
    expect((await call(owner, "DELETE", url)).status).toBe(200);
    expect(
      (await call(owner, "GET", `/v1/history/${linked.body.id}`)).body.entry
        .conversationId,
    ).toBeNull();
  });

  it("lets whoever only reads keep notes of their own, and not write for the team", async () => {
    const role = (name: string) =>
      Promise.all(
        ["memberships", "vault_memberships"].map((table) =>
          db.pool.query(`update ${table} set role=$2 where user_id=$1`, [
            mateId,
            name,
          ]),
        ),
      );
    await role("VIEWER");
    try {
      const reader = await signInAtConsole(app, {
        email: `mate-${run}@example.test`,
        password,
      });
      const refused = await call(reader, "POST", "/v1/history", entry());
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe("HISTORY_TEAM_NEEDS_PROPOSE");
      const own = await call(
        reader,
        "POST",
        "/v1/history",
        entry({ visibility: "ME" }),
      );
      expect(own.status).toBe(201);
      // Nor by sharing it afterwards.
      const shared = await call(reader, "PATCH", `/v1/history/${own.body.id}`, {
        visibility: "TEAM",
      });
      expect(shared.body.code).toBe("HISTORY_TEAM_NEEDS_PROPOSE");
    } finally {
      await role("CONTRIBUTOR");
    }
  });
});
