import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Postgres,
  decidedSourceKinds,
  sourceClassification,
} from "@akp/postgres";
import type { JsonModel } from "../src/model-json.js";
import { runSourceClassificationPass } from "../src/source-classification.js";

const databaseUrl = process.env.DATABASE_URL;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

describe.skipIf(!databaseUrl)("source classification pass", () => {
  let db: Postgres;
  const organization = randomUUID();
  const spaceId = randomUUID();
  const vaultId = randomUUID();
  const runbookId = randomUUID();
  const memoId = randomUUID();
  let calls: string[] = [];
  let failNext = false;
  // Proposes "workflow" for step lists, nothing otherwise; the default
  // profile of an unbound vault declares that kind.
  const model: JsonModel = {
    identity: {
      providerKind: "OLLAMA_LOCAL",
      model: "fake-classifier",
      modelDigest: "c".repeat(64),
    },
    complete: async (_system, user) => {
      calls.push(user);
      if (failNext) throw new Error("provider down");
      return /step 1/i.test(user)
        ? {
            labels: [
              {
                kind: "workflow",
                confidence: 0.86,
                evidence: "Step 2: deploy.",
              },
              { kind: "invented", confidence: 0.99, evidence: "Step 1" },
            ],
            language: "en",
          }
        : { labels: [], language: "en" };
    },
  };
  // A hosted provider: it must never receive LOCAL_ONLY, ORG_APPROVED or
  // NO_PAID text.
  let hostedCalls: string[] = [];
  const hosted: JsonModel = {
    identity: { providerKind: "ANTHROPIC", model: "fake-hosted-classifier" },
    complete: async (_system, user) => {
      hostedCalls.push(user);
      return { labels: [], language: "en" };
    },
  };
  const pass = (classifier: JsonModel = model) =>
    runSourceClassificationPass(db, {
      batchSize: 20,
      createModel: () => classifier,
    });
  const insertSource = async (
    id: string,
    title: string,
    markdown: string,
    boundary: { residency?: string; cost?: string } = {},
  ) => {
    await db.pool.query(
      `insert into sources(id,space_id,vault_id,title,source_uri,media_type,sha256,
                           byte_size,object_key,metadata,model_residency,
                           model_cost_policy,status)
       values($1,$2,$3,$4,'akp-upload:test','text/markdown',$5,$6,'k','{}'::jsonb,
              $7,$8,'ACTIVE')`,
      [
        id,
        spaceId,
        vaultId,
        title,
        sha(id + markdown),
        markdown.length,
        boundary.residency ?? "EXTERNAL_ALLOWED",
        boundary.cost ?? "PAID_ALLOWED",
      ],
    );
    const hash = sha(id + markdown);
    await db.pool.query(
      `insert into source_artifacts(
         source_id,kind,object_key,source_hash,extractor,extractor_version,quality,
         metadata,document_artifact,artifact_schema_version,configuration_hash,
         structured_content_hash,source_markdown,source_markdown_hash,
         source_markdown_renderer_version)
       values($1,'document-artifact','k',$2,'test','1','MACHINE_EXTRACTED','{}'::jsonb,
              $3::jsonb,'1.0',$4,$4,$5,$6,'1.0')`,
      [
        id,
        hash,
        JSON.stringify({
          source_id: id,
          source_hash: hash,
          configuration: {},
          media_type: "text/markdown",
          extractor: "test",
          extractor_version: "1",
        }),
        sha("configuration"),
        markdown,
        sha(markdown),
      ],
    );
  };

  beforeAll(async () => {
    db = new Postgres(databaseUrl!);
    await db.pool.query(
      "insert into organizations(id,name,slug) values($1,'classification test',$2)",
      [organization, `classification-${organization}`],
    );
    await db.pool.query(
      `insert into spaces(id,organization_id,name,slug,visibility,knowledge_repo_path)
       values($1,$2,'classification','classification','PRIVATE','')`,
      [spaceId, organization],
    );
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                          vault_key,local_path,visibility,enabled)
       values($1,$2,$3,'Runbooks',true,'r1',$4,$3,'PRIVATE',true)`,
      [
        vaultId,
        spaceId,
        `/tmp/classification-${vaultId}`,
        `cls-${vaultId.slice(0, 8)}`,
      ],
    );
    await insertSource(
      runbookId,
      "Deploy runbook",
      "# Deploy\n\nStep 1: drain traffic. Step 2: deploy. Step 3: verify.",
    );
    await insertSource(memoId, "Lunch menu", "Soup and salad on Friday.");
    await db.pool.query(
      `insert into space_model_roles(space_id,role,provider_kind,model,model_digest,base_url)
       values($1,'DOCUMENT_CLASSIFIER','OLLAMA_LOCAL','fake-classifier',$2,'http://127.0.0.1:11434')`,
      [spaceId, "c".repeat(64)],
    );
  });

  afterAll(async () => {
    await db.pool.query(
      "delete from source_artifacts where source_id in (select id from sources where space_id=$1)",
      [spaceId],
    );
    await db.pool.query("delete from sources where space_id=$1", [spaceId]);
    await db.pool.query("delete from vaults where id=$1", [vaultId]);
    await db.pool.query("delete from spaces where id=$1", [spaceId]);
    await db.pool.query("delete from organizations where id=$1", [
      organization,
    ]);
    await db.close();
  });

  it("proposes declared kinds only, and UNKNOWN when nothing fits", async () => {
    calls = [];
    expect(await pass()).toMatchObject({
      classified: 1,
      unknown: 1,
      failed: 0,
    });
    const runbook = await sourceClassification(db, runbookId);
    expect(runbook).toMatchObject({
      status: "PROPOSED",
      kinds: ["workflow"],
      proposal: {
        outcome: "CLASSIFIED",
        labels: [
          {
            kind: "workflow",
            score: 0.86,
            evidence: { quote: "Step 2: deploy.", start: 33, end: 48 },
          },
        ],
        language: "en",
      },
      withheld: null,
    });
    expect((await sourceClassification(db, memoId)).status).toBe("UNKNOWN");
    expect(calls.join(" ")).toContain("Title: Deploy runbook");
  });

  it("does not classify an unchanged source again, and records failures for a later retry", async () => {
    calls = [];
    expect(await pass()).toMatchObject({ classified: 0, unknown: 0 });
    expect(calls).toEqual([]);
    const otherId = randomUUID();
    await insertSource(otherId, "Rollback", "Step 1: stop. Step 2: restore.");
    failNext = true;
    try {
      expect((await pass()).failed).toBe(1);
    } finally {
      failNext = false;
    }
    expect((await sourceClassification(db, otherId)).status).toBe(
      "NOT_CLASSIFIED",
    );
    expect((await pass()).failed).toBe(0);
  });

  it("lets a reviewer decision win over the proposal", async () => {
    const runbookHash = (
      await db.pool.query<{ sha256: string }>(
        "select sha256 from sources where id=$1",
        [runbookId],
      )
    ).rows[0]!.sha256;
    // A machine proposal alone never yields compiler-binding kinds.
    expect(
      await decidedSourceKinds(db, {
        spaceId,
        sourceId: runbookId,
        sourceHash: runbookHash,
      }),
    ).toBeNull();
    await db.pool.query(
      `insert into source_classification_decisions(source_id,source_hash,kinds,note)
       select id,sha256,'{rule}','Reviewed: it is a team rule' from sources where id=$1`,
      [runbookId],
    );
    expect(await sourceClassification(db, runbookId)).toMatchObject({
      status: "DECIDED",
      kinds: ["rule"],
      proposal: { selected: ["workflow"] },
    });
    expect(
      await decidedSourceKinds(db, {
        spaceId,
        sourceId: runbookId,
        sourceHash: runbookHash,
      }),
    ).toEqual(["rule"]);
    // The decision binds only the decided revision, inside its own space.
    expect(
      await decidedSourceKinds(db, {
        spaceId,
        sourceId: runbookId,
        sourceHash: "f".repeat(64),
      }),
    ).toBeNull();
    expect(
      await decidedSourceKinds(db, {
        spaceId: randomUUID(),
        sourceId: runbookId,
        sourceHash: runbookHash,
      }),
    ).toBeNull();
  });

  it("withholds LOCAL_ONLY, ORG_APPROVED and NO_PAID sources from a hosted classifier and records why", async () => {
    const localOnly = randomUUID();
    const orgApproved = randomUUID();
    const noPaid = randomUUID();
    await insertSource(localOnly, "Private notes", "LOCAL-ONLY-SECRET step 1", {
      residency: "LOCAL_ONLY",
    });
    await insertSource(orgApproved, "Org notes", "ORG-APPROVED-TEXT", {
      residency: "ORG_APPROVED",
    });
    await insertSource(noPaid, "Free only", "NO-PAID-TEXT step 1", {
      cost: "NO_PAID",
    });
    hostedCalls = [];
    const summary = await pass(hosted);
    expect(summary.withheld).toBe(3);
    const sent = hostedCalls.join("\n");
    expect(sent).not.toContain("LOCAL-ONLY-SECRET");
    expect(sent).not.toContain("ORG-APPROVED-TEXT");
    expect(sent).not.toContain("NO-PAID-TEXT");
    expect(sent).toContain("Soup and salad");
    expect(await sourceClassification(db, localOnly)).toMatchObject({
      status: "WITHHELD",
      proposal: null,
      withheld: {
        reason: "SOURCE_LOCAL_ONLY",
        model: "fake-hosted-classifier",
      },
    });
    expect((await sourceClassification(db, orgApproved)).withheld?.reason).toBe(
      "SOURCE_ORG_APPROVED",
    );
    expect((await sourceClassification(db, noPaid)).withheld?.reason).toBe(
      "SOURCE_NO_PAID",
    );

    // A withheld source is not retried by the same classifier.
    hostedCalls = [];
    expect((await pass(hosted)).withheld).toBe(0);
    expect(hostedCalls).toEqual([]);

    // A local classifier may read them; its proposal replaces the notice.
    calls = [];
    await pass(model);
    expect(calls.join("\n")).toContain("LOCAL-ONLY-SECRET");
    expect(await sourceClassification(db, localOnly)).toMatchObject({
      status: "PROPOSED",
      kinds: ["workflow"],
      withheld: null,
    });
  });
});
