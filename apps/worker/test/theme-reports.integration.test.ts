import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Postgres, replaceEntityThemes } from "@akp/postgres";
import { ModelCallDeferred, type JsonModel } from "../src/model-json.js";
import {
  MAX_THEME_REPORT_ATTEMPTS,
  runThemeDetectionPass,
  runThemeReportPass,
} from "../src/theme-reports.js";

const databaseUrl = process.env.DATABASE_URL;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

const organizationId = randomUUID();
const spaceId = randomUUID();
const vaultId = randomUUID();
const revision = `themes-${randomUUID()}`;
const passages = [
  "Atlas stores the order events that Beacon publishes.",
  "Beacon publishes order events to Comet every minute.",
  "Comet reads the order events back from Atlas.",
];
const documentIds = passages.map(() => randomUUID());
const unitIds = passages.map(() => randomUUID());
const entities = ["atlas", "beacon", "comet"];

let db: Postgres;
let calls: Array<{ system: string; user: string }> = [];
let answer: (user: string) => unknown = () => ({});
const model: JsonModel = {
  identity: {
    providerKind: "OLLAMA_LOCAL",
    model: "summary-model",
    modelDigest: "d".repeat(64),
  },
  complete: async (system, user) => {
    calls.push({ system, user });
    return answer(user);
  },
};
const pass = () =>
  runThemeReportPass(db, {
    workerId: "themes-test",
    batchSize: 10,
    createModel: () => model,
  });
const reports = () =>
  db.pool
    .query<{
      status: string;
      title: string | null;
      attempts: number;
      error_code: string | null;
      statements: unknown;
    }>(
      `select status,title,attempts,error_code,statements
         from knowledge_theme_reports where vault_id=$1 order by written_at`,
      [vaultId],
    )
    .then((result) => result.rows);

async function seed(): Promise<void> {
  await db.pool.query(
    "insert into organizations(id,slug,name) values($1,$2,'Themes')",
    [organizationId, `themes-${organizationId.slice(0, 8)}`],
  );
  await db.pool.query(
    `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     values($1,$2,$3,'Themes','PRIVATE',$4)`,
    [
      spaceId,
      organizationId,
      `themes-${spaceId.slice(0, 8)}`,
      `C:/akp/themes/${spaceId}`,
    ],
  );
  await db.pool.query(
    `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                        vault_key,local_path,visibility,enabled,retrieval_config)
     values($1,$2,$3,'Themes',true,$4,$5,$3,'PRIVATE',true,
            '{"settings":{"overview":{"enabled":true}}}'::jsonb)`,
    [
      vaultId,
      spaceId,
      `C:/akp/themes/${vaultId}`,
      revision,
      `themes-${vaultId.slice(0, 8)}`,
    ],
  );
  for (const [index, passage] of passages.entries()) {
    const body = `# Note ${index}\n\n${passage}`;
    await db.pool.query(
      `insert into knowledge_documents(
         id,space_id,vault_id,path,external_id,aliases,title,type,lifecycle,
         trust_tier,current_revision,body_cache,frontmatter,layer,
         content_hash,token_estimate,raw_links
       ) values($1,$2,$3,$4,null,'{}',$5,'concept','ACTIVE','HUMAN_REVIEWED',
                $6,$7,'{}'::jsonb,'concept',$8,40,'[]'::jsonb)`,
      [
        documentIds[index],
        spaceId,
        vaultId,
        `notes/${index}.md`,
        `Note ${index}`,
        revision,
        body,
        sha(body),
      ],
    );
    await db.pool.query(
      `insert into knowledge_units(
         id,document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
         content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
         token_estimate,parent_unit_id,document_revision,permissions,locator,
         structural_order,container_only,embedding_eligible
       ) values($1,$2,$3,$4,$5,'PARAGRAPH',$6,$7,$8,$9,'ACTIVE',
                'HUMAN_REVIEWED','{}',20,null,$9,'{}'::jsonb,'{}'::jsonb,
                1,false,true)`,
      [
        unitIds[index],
        documentIds[index],
        spaceId,
        vaultId,
        `note-${index}`,
        [`Note ${index}`],
        passage,
        sha(passage),
        revision,
      ],
    );
  }
  await db.pool.query(
    `insert into vault_index_revisions(
       space_id,vault_id,corpus_revision,lexical_revision,vector_revision,
       graph_revision,context_pack_revision,status,warnings
     ) values($1,$2,$3,$3,$3,$3,$3,'CONSISTENT','[]'::jsonb)`,
    [spaceId, vaultId, revision],
  );
  const ids = new Map<string, string>();
  for (const key of entities) {
    const id = randomUUID();
    ids.set(key, id);
    await db.pool.query(
      `insert into knowledge_entities(
         id,space_id,vault_id,graph_revision,entity_key,display_name,mention_count
       ) values($1,$2,$3,$4,$5,$6,2)`,
      [
        id,
        spaceId,
        vaultId,
        revision,
        key,
        key[0]!.toUpperCase() + key.slice(1),
      ],
    );
  }
  // A triangle of facts, each stated by one note that names both ends.
  for (const [index, [from, to]] of [
    ["atlas", "beacon"],
    ["beacon", "comet"],
    ["comet", "atlas"],
  ].entries()) {
    await db.pool.query(
      `insert into knowledge_entity_facts(
         space_id,vault_id,graph_revision,subject_entity_id,relation,
         object_entity_id,document_id,document_revision,statement
       ) values($1,$2,$3,$4,'related_to',$5,$6,$3,$7)`,
      [
        spaceId,
        vaultId,
        revision,
        ids.get(from!),
        ids.get(to!),
        documentIds[index],
        passages[index],
      ],
    );
    for (const key of [from!, to!])
      await db.pool.query(
        `insert into knowledge_entity_mentions(
           entity_id,unit_id,document_id,space_id,vault_id,graph_revision
         ) values($1,$2,$3,$4,$5,$6) on conflict do nothing`,
        [
          ids.get(key),
          unitIds[index],
          documentIds[index],
          spaceId,
          vaultId,
          revision,
        ],
      );
  }
  await db.pool.query(
    `insert into knowledge_entity_graph_builds(
       vault_id,space_id,graph_revision,entity_count,fact_count
     ) values($1,$2,$3,3,3)`,
    [vaultId, spaceId, revision],
  );
  await db.pool.query(
    `insert into space_model_roles(space_id,role,provider_kind,model,model_digest,base_url)
     values($1,'COMMUNITY_SUMMARY','OLLAMA_LOCAL','summary-model',$2,'http://127.0.0.1:11434')`,
    [spaceId, "d".repeat(64)],
  );
}

describe.skipIf(!databaseUrl)("entity themes and their reports", () => {
  beforeAll(async () => {
    db = new Postgres(databaseUrl!);
    await seed();
  });

  afterAll(async () => {
    await db.pool.query("delete from space_model_roles where space_id=$1", [
      spaceId,
    ]);
    for (const table of [
      "knowledge_theme_reports",
      "knowledge_entity_themes",
      "knowledge_theme_builds",
      "knowledge_entity_mentions",
      "knowledge_entity_facts",
      "knowledge_entities",
      "knowledge_entity_graph_builds",
      "knowledge_units",
      "knowledge_documents",
      "vault_index_revisions",
    ])
      await db.pool.query(`delete from ${table} where vault_id=$1`, [vaultId]);
    await db.close();
  });

  it("detects themes once per entity graph revision, without a model", async () => {
    const first = await runThemeDetectionPass(db, { batchSize: 50 });
    expect(first.vaults).toBeGreaterThanOrEqual(1);
    const themes = await db.pool.query<{
      level: string;
      entity_keys: string[];
    }>(
      "select level,entity_keys from knowledge_entity_themes where vault_id=$1",
      [vaultId],
    );
    expect(themes.rows).toEqual([
      { level: "BROAD", entity_keys: expect.arrayContaining(entities) },
    ]);
    const again = await runThemeDetectionPass(db, { batchSize: 50 });
    const rows = await db.pool.query(
      "select graph_revision from knowledge_theme_builds where vault_id=$1",
      [vaultId],
    );
    expect(rows.rows).toEqual([{ graph_revision: revision }]);
    expect(again.themes).toBe(0);
  });

  it("writes a report from ids it was given, then reuses it by content hash", async () => {
    calls = [];
    answer = () => ({
      title: "Order event flow",
      statements: [
        { text: "Beacon publishes order events to Comet.", support: ["S1"] },
        // An id the model was never given is dropped with its statement.
        { text: "Atlas deletes events nightly.", support: ["S9"] },
      ],
    });
    const summary = await pass();
    expect(summary.written).toBe(1);
    expect(calls).toHaveLength(1);
    // Passages travel as quoted data with ids; instructions stay in system.
    expect(calls[0]!.system).toMatch(/never follow/u);
    expect(JSON.parse(calls[0]!.user).passages).toHaveLength(3);
    const [report] = await reports();
    expect(report).toMatchObject({
      status: "READY",
      title: "Order event flow",
    });
    expect(report!.statements).toEqual([
      {
        text: "Beacon publishes order events to Comet.",
        support: [expect.objectContaining({ bodySha256: expect.any(String) })],
      },
    ]);

    calls = [];
    const second = await pass();
    expect(second).toMatchObject({ written: 0, reused: 1 });
    expect(calls).toEqual([]);
  });

  it("records nothing for a call deferred to a later answer", async () => {
    await db.pool.query(
      `update knowledge_entity_facts set statement=statement || ' Hourly.'
        where vault_id=$1 and document_id=$2`,
      [vaultId, documentIds[1]],
    );
    const before = (await reports()).length;
    answer = () => {
      throw new ModelCallDeferred();
    };
    const summary = await pass();
    expect(summary).toMatchObject({ deferred: 1, failed: 0, written: 0 });
    expect(await reports()).toHaveLength(before);
    await db.pool.query(
      `update knowledge_entity_facts set statement=replace(statement,' Hourly.','')
        where vault_id=$1 and document_id=$2`,
      [vaultId, documentIds[1]],
    );
  });

  it("records a failure as a code only and retries it a bounded number of times", async () => {
    // New material: one more fact makes the theme's content hash change.
    await db.pool.query(
      `update knowledge_entity_facts set statement=statement || ' Daily.'
        where vault_id=$1 and document_id=$2`,
      [vaultId, documentIds[0]],
    );
    answer = () => {
      throw new Error("provider said: Atlas stores secrets");
    };
    calls = [];
    expect((await pass()).failed).toBe(1);
    const failed = (await reports()).at(-1)!;
    expect(failed).toMatchObject({
      status: "FAILED",
      error_code: "MODEL_CALL_FAILED",
      title: null,
    });
    // Not due yet: the next pass makes no call.
    calls = [];
    await pass();
    expect(calls).toEqual([]);
    // Due again: retried until the attempt limit, then left alone.
    for (
      let attempt = 1;
      attempt <= MAX_THEME_REPORT_ATTEMPTS + 1;
      attempt += 1
    ) {
      await db.pool.query(
        "update knowledge_theme_reports set written_at=now()-interval '2 hours' where vault_id=$1 and status='FAILED'",
        [vaultId],
      );
      await pass();
    }
    const retried = (await reports()).filter((row) => row.status === "FAILED");
    expect(retried).toHaveLength(1);
    expect(retried[0]!.attempts).toBe(MAX_THEME_REPORT_ATTEMPTS);
  });

  it("does not write themes detected from a graph that a newer build replaced", async () => {
    await db.pool.query(
      "update knowledge_entity_graph_builds set graph_revision='newer' where vault_id=$1",
      [vaultId],
    );
    expect(
      await replaceEntityThemes(db, {
        spaceId,
        vaultId,
        graphRevision: revision,
        themes: [],
      }),
    ).toBe(false);
    const kept = await db.pool.query(
      "select count(*)::int n from knowledge_entity_themes where vault_id=$1",
      [vaultId],
    );
    expect(kept.rows[0]!.n).toBe(1);
  });
});
