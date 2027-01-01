import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { Postgres } from "@akp/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { retryVisualPages } from "../src/visual-pages.js";

const databaseUrl = process.env.DATABASE_URL;
const db = new Postgres(databaseUrl ?? "postgres://unused.invalid/akp_it_test");
const [spaceId, vaultId, sourceId, jobId] = Array.from({ length: 4 }, () =>
  randomUUID(),
) as [string, string, string, string];
const file = Buffer.from("%PDF retry " + sourceId);
const sha256 = createHash("sha256").update(file).digest("hex");
const jpeg = Buffer.from("a page of " + sourceId);
const imageSha256 = createHash("sha256").update(jpeg).digest("hex");

const objects = {
  exists: async (hash: string) =>
    hash === sha256 ? { bucket: "b", key: hash, sha256: hash, bytes: 1 } : null,
  get: async () => Readable.from(file),
  putImmutable: async () => ({
    bucket: "b",
    key: imageSha256,
    sha256: imageSha256,
    bytes: jpeg.length,
  }),
};
const vector = Array.from({ length: 768 }, (_, index) => (index ? 0 : 1));
let loading = true;
const fetchImpl = (async () =>
  loading
    ? new Response("{}", { status: 503 })
    : new Response(
        JSON.stringify({
          descriptor: {
            provider: "siglip",
            model: "m",
            modelRevision: "r",
            dimensions: 768,
          },
          pageCount: 1,
          pages: [
            {
              page: 1,
              regionIndex: 0,
              region: null,
              width: 10,
              height: 20,
              imageSha256,
              imageJpegBase64: jpeg.toString("base64"),
              vector,
            },
          ],
        }),
      )) as unknown as typeof fetch;

const again = () =>
  retryVisualPages(db, objects, {
    extractorUrl: "http://extractor",
    extractorToken: "t",
    fetchImpl,
  });
const failed = (minutesAgo: number) =>
  db.pool.query(
    `insert into ingest_job_events(job_id,state,event_type,payload,created_at)
     values($1,'NORMALIZING','VISUAL_PAGES_FAILED','{}',now()-make_interval(mins => $2))`,
    [jobId, minutesAgo],
  );

describe.skipIf(!databaseUrl)("images that could not be prepared", () => {
  beforeAll(async () => {
    await db.pool.query(
      `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
       select $1,id,$2,'Images','PRIVATE',$2 from organizations
        where slug='local'`,
      [spaceId, `images-${spaceId}`],
    );
    await db.pool.query(
      `insert into vaults(
         id,space_id,canonical_path,name,read_only,current_revision,vault_key,
         local_path)
       values($1,$2,$3,$4,true,'rev-1',$4,$3)`,
      [vaultId, spaceId, `/images/${vaultId}`, `images-${vaultId}`],
    );
    await db.pool.query(
      `insert into sources(id,space_id,vault_id,title,source_uri,media_type,sha256,byte_size,object_key)
       values($1,$2,$3,'Book',$4,'application/pdf',$5,1,$5)`,
      [sourceId, spaceId, vaultId, "akp-upload:" + sha256, sha256],
    );
    await db.pool.query(
      `insert into ingest_jobs(id,space_id,vault_id,source_uri,state,payload,stage_outputs)
       values($1,$2,$3,'akp-upload:x','COMPLETED','{}',$4::jsonb)`,
      [jobId, spaceId, vaultId, JSON.stringify({ sourceId })],
    );
  });
  afterAll(async () => {
    await db.pool.query("delete from ingest_jobs where id=$1", [jobId]);
    await db.close();
  });

  it("waits, tries again, and prepares them once the model is there", async () => {
    await failed(1);
    expect(await again()).toEqual({ embedded: 0, failed: 0 });
    await db.pool.query("delete from ingest_job_events where job_id=$1", [
      jobId,
    ]);
    await failed(3);
    // The model is still on its way: ten minutes more.
    expect(await again()).toEqual({ embedded: 0, failed: 1 });
    expect(await again()).toEqual({ embedded: 0, failed: 0 });
    loading = false;
    await db.pool.query(
      "update ingest_job_events set created_at=now()-interval '11 minutes' where job_id=$1",
      [jobId],
    );
    expect(await again()).toEqual({ embedded: 1, failed: 0 });
    expect(await again()).toEqual({ embedded: 0, failed: 0 });
    const kept = await db.pool.query(
      "select page from visual_page_embeddings where source_id=$1",
      [sourceId],
    );
    expect(kept.rows).toEqual([{ page: 1 }]);
  });

  it("leaves the document with its words after the last wait", async () => {
    loading = true;
    await db.pool.query("delete from ingest_job_events where job_id=$1", [
      jobId,
    ]);
    for (let each = 0; each < 5; each++) await failed(1000);
    expect(await again()).toEqual({ embedded: 0, failed: 0 });
  });
});
