import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Postgres, readExtractionProviderActivation } from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL;
const describeDb = databaseUrl ? describe : describe.skip;

describeDb("extraction provider activation from the job history", () => {
  let db: Postgres;
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const vaultId = randomUUID();
  const jobIds = [randomUUID(), randomUUID(), randomUUID()];

  const event = (
    jobId: string,
    eventType: string,
    payload: Record<string, unknown>,
  ) =>
    db.pool.query(
      `insert into ingest_job_events(job_id,state,event_type,payload)
       values($1,'EXTRACTING',$2,$3::jsonb)`,
      [jobId, eventType, JSON.stringify(payload)],
    );

  beforeAll(async () => {
    db = new Postgres(databaseUrl!);
    await db.pool.query(
      "insert into organizations(id,slug,name) values($1,$2,$3)",
      [organizationId, `activation-${organizationId.slice(0, 8)}`, "Test"],
    );
    await db.pool.query(
      `insert into spaces(
         id,organization_id,slug,name,visibility,knowledge_repo_path
       ) values($1,$2,$3,'Test','PRIVATE',$4)`,
      [
        spaceId,
        organizationId,
        `activation-${spaceId.slice(0, 8)}`,
        `test/${spaceId}`,
      ],
    );
    await db.pool.query(
      `insert into vaults(
         id,space_id,canonical_path,name,read_only,current_revision,
         vault_key,local_path
       ) values($1,$2,$3,'Test vault',true,'rev-1',$4,$3)`,
      [vaultId, spaceId, `test/activation/${vaultId}`, `activation-${vaultId}`],
    );
    for (const jobId of jobIds)
      await db.pool.query(
        `insert into ingest_jobs(id,space_id,vault_id,source_uri,state,payload)
         values($1,$2,$3,'object://private-source','NORMALIZING','{}'::jsonb)`,
        [jobId, spaceId, vaultId],
      );
    const [pdfDocling, scanFallback, failed] = jobIds as [
      string,
      string,
      string,
    ];
    await event(pdfDocling, "PROVIDER_TASK_STARTED", {
      attempt: 1,
      mediaType: "application/pdf",
      ocrRequested: false,
    });
    await event(pdfDocling, "PROVIDER_TASK_SUCCEEDED", {
      attempt: 1,
      selectedAdapter: "docling",
      fallback: false,
    });
    await event(scanFallback, "PROVIDER_TASK_STARTED", {
      attempt: 1,
      mediaType: "image/png",
      ocrRequested: true,
    });
    await event(scanFallback, "PROVIDER_TASK_SUCCEEDED", {
      attempt: 1,
      selectedAdapter: "deterministic-baseline",
      fallback: true,
    });
    await event(failed, "PROVIDER_TASK_STARTED", {
      attempt: 1,
      mediaType: "application/pdf",
      ocrRequested: false,
    });
    await event(failed, "PROVIDER_TASK_FAILED", {
      attempt: 1,
      mediaType: "application/pdf",
    });
    await event(failed, "PROVIDER_TASK_STARTED", {
      attempt: 2,
      mediaType: "application/pdf",
      ocrRequested: false,
    });
    await event(failed, "PROVIDER_TASK_SUCCEEDED", {
      attempt: 2,
      selectedAdapter: "docling",
      fallback: false,
    });
  });

  afterAll(async () => {
    if (!db) return;
    await db.pool.query("delete from ingest_jobs where id=any($1::uuid[])", [
      jobIds,
    ]);
    await db.pool.query("delete from vaults where id=$1", [vaultId]);
    await db.pool.query("delete from spaces where id=$1", [spaceId]);
    await db.pool.query("delete from organizations where id=$1", [
      organizationId,
    ]);
    await db.close();
  });

  it("counts each extractor attempt per media type and selected adapter", async () => {
    const rows = await readExtractionProviderActivation(db, {
      spaceIds: [spaceId],
      vaultIds: [vaultId],
    });
    expect(rows).toEqual([
      {
        media_type: "application/pdf",
        provider: "docling",
        attempts: 2,
        succeeded: 2,
        failed: 0,
        fallback: 0,
        ocr_requested: 0,
      },
      {
        media_type: "application/pdf",
        provider: null,
        attempts: 1,
        succeeded: 0,
        failed: 1,
        fallback: 0,
        ocr_requested: 0,
      },
      {
        media_type: "image/png",
        provider: "deterministic-baseline",
        attempts: 1,
        succeeded: 1,
        failed: 0,
        fallback: 1,
        ocr_requested: 1,
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain("private-source");
  });

  it("returns nothing outside the authorized scope", async () => {
    await expect(
      readExtractionProviderActivation(db, {
        spaceIds: [spaceId],
        vaultIds: [randomUUID()],
      }),
    ).resolves.toEqual([]);
  });
});
