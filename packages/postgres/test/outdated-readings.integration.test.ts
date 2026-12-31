import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assertTestDatabaseSafety,
  Postgres,
  readTheSameBefore,
  requestOutdatedReadings,
} from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL ?? "";
const describeDb = databaseUrl ? describe : describe.skip;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

interface Added {
  sourceId: string;
  jobId: string;
  artifactId: string;
}

describeDb("files read by an earlier version", () => {
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const vaultId = randomUUID();
  let db: Postgres;

  const artifact = async (
    sourceId: string,
    sourceHash: string,
    extractor: string,
    version: string,
    markdown: string,
  ): Promise<string> => {
    const stored = await db.pool.query<{ id: string }>(
      `insert into source_artifacts(
         source_id,kind,object_key,source_hash,extractor,extractor_version,
         quality,artifact_schema_version,configuration_hash,
         structured_content_hash,document_artifact,source_markdown,
         source_markdown_hash,source_markdown_renderer_version)
       values($1,'document-artifact','k',$2,$3,$4,'HIGH','1.0',$2,$2,$5,$6,$7,
              '1.0') returning id`,
      [
        sourceId,
        sourceHash,
        extractor,
        version,
        JSON.stringify({
          source_id: sourceId,
          source_hash: sourceHash,
          configuration: {},
          media_type: "text/html",
          extractor,
          extractor_version: version,
        }),
        markdown,
        sha(markdown),
      ],
    );
    return stored.rows[0]!.id;
  };

  /** A file added, read and approved, as each case says otherwise. */
  const add = async (
    name: string,
    how: {
      extractor?: string;
      version?: string;
      body?: string;
      lifecycle?: string;
      upload?: boolean;
      state?: string;
    } = {},
  ): Promise<Added> => {
    const sourceId = randomUUID();
    const jobId = randomUUID();
    const hash = sha(`${name}${vaultId}`);
    const draft = `# ${name}\n\nThe text of ${name}.`;
    await db.pool.query(
      `insert into sources(id,space_id,vault_id,source_uri,sha256,byte_size,object_key)
       values($1,$2,$3,$4,$5,1,'o')`,
      [sourceId, spaceId, vaultId, name, hash],
    );
    const artifactId = await artifact(
      sourceId,
      hash,
      how.extractor ?? "python-docx",
      how.version ?? "0.3.2",
      draft,
    );
    await db.pool.query(
      `insert into ingest_jobs(id,space_id,vault_id,source_uri,state,payload,stage_outputs)
       values($1,$2,$3,$4,$5,$6,jsonb_build_object('sourceId',$7::text))`,
      [
        jobId,
        spaceId,
        vaultId,
        name,
        how.state ?? "COMPLETED",
        JSON.stringify({
          title: name,
          ...(how.upload === false ? {} : { upload: { sha256: hash } }),
        }),
        sourceId,
      ],
    );
    await db.pool.query(
      "insert into compilation_plans(job_id,source_id,plan) values($1,$2,$3)",
      [
        jobId,
        sourceId,
        JSON.stringify({
          proposedChanges: [{ content: `---\nid: x\n---\n${draft}\n` }],
        }),
      ],
    );
    await db.pool.query(
      `insert into knowledge_documents(
         space_id,vault_id,path,title,type,lifecycle,trust_tier,
         current_revision,body_cache,frontmatter,layer,content_hash,
         token_estimate,raw_links)
       values($1,$2,$3,$3,'source-summary',$4,'HUMAN_REVIEWED','r1',$5,$6,
              'source',$7,20,'[]')`,
      [
        spaceId,
        vaultId,
        name,
        how.lifecycle ?? "ACTIVE",
        `\n${how.body ?? draft}\n`,
        JSON.stringify({ source_sha256: hash }),
        hash,
      ],
    );
    return { sourceId, jobId, artifactId };
  };
  const asked = async () =>
    (
      await db.pool.query<{ source_uri: string; payload: object }>(
        `select source_uri,payload from ingest_jobs
          where vault_id=$1 and state='RECEIVED' order by source_uri`,
        [vaultId],
      )
    ).rows;

  beforeAll(async () => {
    assertTestDatabaseSafety(databaseUrl);
    db = new Postgres(databaseUrl);
    await db.pool.query(
      "insert into organizations(id,slug,name) values($1,$2,'Readings')",
      [organizationId, `readings-${organizationId.slice(0, 8)}`],
    );
    await db.pool.query(
      `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
       values($1,$2,'readings','Readings','PRIVATE','')`,
      [spaceId, organizationId],
    );
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,vault_key,local_path,visibility)
       values($1,$2,$3,'Readings',$3,$3,'PRIVATE')`,
      [vaultId, spaceId, `readings-${vaultId}`],
    );
  });

  afterAll(async () => {
    for (const statement of [
      "delete from compilation_plans where job_id in (select id from ingest_jobs where vault_id=$1)",
      "delete from ingest_jobs where vault_id=$1",
      "delete from knowledge_documents where vault_id=$1",
      "delete from source_artifacts where source_id in (select id from sources where vault_id=$1)",
      "delete from sources where vault_id=$1",
      "delete from vaults where id=$1",
    ])
      await db.pool.query(statement, [vaultId]);
    await db.pool.query("delete from spaces where id=$1", [spaceId]);
    await db.pool.query("delete from organizations where id=$1", [
      organizationId,
    ]);
    await db.close();
  });

  it("are asked for once, and only those that nobody touched since", async () => {
    await add("a-word");
    await add("b-web", { extractor: "deterministic-html", version: "0.3" });
    await add("c-current", { version: "0.3.3" });
    await add("d-later", { version: "0.10.0" });
    await add("e-pdf", { extractor: "deterministic-pypdf" });
    await add("e-scan", { extractor: "tesseract-ocr", version: "local-cli" });
    await add("e-scan-now", {
      extractor: "tesseract-ocr",
      version: "local-cli-2",
    });
    await add("f-edited", { body: "# Edited by a person" });
    await add("g-removed", { lifecycle: "ARCHIVED" });
    await add("h-on-disk", { upload: false });
    await add("i-being-read", { state: "ANALYZING" });

    expect(await requestOutdatedReadings(db, 1)).toBe(1);
    expect(await requestOutdatedReadings(db, 25)).toBe(2);
    expect(await requestOutdatedReadings(db, 25)).toBe(0);
    const jobs = await asked();
    expect(jobs.map((job) => job.source_uri)).toEqual([
      "a-word",
      "b-web",
      "e-scan",
    ]);
    expect(jobs[0]!.payload).toMatchObject({
      title: "a-word",
      upload: {},
      readAgain: true,
      readAgainFor: "0.3.3",
    });
  });

  it("go on only when the new reading is another one", async () => {
    const { sourceId, artifactId } = await add("j-compared");
    expect(await readTheSameBefore(db, { sourceId, artifactId })).toBe(true);
    const hash = sha(`j-compared${vaultId}`);
    const same = await artifact(
      sourceId,
      hash,
      "python-docx",
      "0.3.3",
      "# j-compared\n\nThe text of j-compared.",
    );
    expect(await readTheSameBefore(db, { sourceId, artifactId: same })).toBe(
      true,
    );
    const whole = await artifact(sourceId, hash, "python-docx", "0.3.4", "All");
    expect(await readTheSameBefore(db, { sourceId, artifactId: whole })).toBe(
      false,
    );
  });
});
