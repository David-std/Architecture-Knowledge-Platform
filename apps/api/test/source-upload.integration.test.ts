/**
 * Browser uploads enter the same governed pipeline as captured local files:
 * bytes go to the immutable raw store under their hash, and the ingest job
 * names that hash. Files whose content does not match their type are refused
 * before anything is stored, and the original is served back only to readers
 * of the vault, inline only for PDF and images.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  Postgres,
  grantVaultMembership,
  recordSourceClassification,
} from "@akp/postgres";
import { MemoryObjectStore } from "./support/memory-object-store.js";
import { personWebSessionHeaders } from "./support/person-web-session.js";

const databaseUrl = process.env.DATABASE_URL;
const sha = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

const organizationId = randomUUID();
const spaceId = randomUUID();
const vaultId = randomUUID();
const writerId = randomUUID();
const readerId = randomUUID();
const writerToken = randomBytes(32).toString("hex");
const readerToken = randomBytes(32).toString("hex");
const outsiderToken = randomBytes(32).toString("hex");
const outsiderId = randomUUID();
const otherSpaceId = randomUUID();

const store = new MemoryObjectStore();
const pdf = Buffer.from(
  "%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n",
  "utf8",
);
let db: Postgres;
let app: FastifyInstance;

// Uploads come from a person in the Web console: a person's API token may not
// submit sources.
const upload = async (
  token: string,
  body: Buffer,
  fileName: string,
  extra = "",
) =>
  app.inject({
    method: "POST",
    url: `/v1/ingest/upload?spaceId=${spaceId}&vaultId=${vaultId}&fileName=${encodeURIComponent(fileName)}${extra}`,
    headers: {
      ...(await personWebSessionHeaders(app, {
        authorization: `Bearer ${token}`,
      })),
      "content-type": "application/octet-stream",
    },
    payload: body,
  });

async function seedUser(
  id: string,
  token: string,
  role: string,
  permissions: string[],
  space = spaceId,
): Promise<void> {
  await db.pool.query(
    "insert into users(id,email,display_name) values($1,$2,'Upload test')",
    [id, `${id}@example.test`],
  );
  await db.pool.query(
    "insert into memberships(user_id,space_id,role) values($1,$2,$3)",
    [id, space, role],
  );
  if (space === spaceId)
    await grantVaultMembership(db, {
      userId: id,
      vaultId,
      role,
      pathPrefix: null,
      permissions,
    });
  await db.pool.query(
    `insert into api_tokens(user_id,token_hash,label,scopes)
     values($1,$2,'upload test',$3::jsonb)`,
    [
      id,
      sha(token),
      JSON.stringify({
        spaces: [{ spaceId: space, pathPrefix: null, permissions }],
      }),
    ],
  );
}

describe.skipIf(!databaseUrl)("source upload and original", () => {
  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.AKP_UPLOAD_MAX_BYTES = "4096";
    db = new Postgres(databaseUrl!);
    await db.pool.query(
      "insert into organizations(id,slug,name) values($1,$2,'Upload test')",
      [organizationId, `upload-${organizationId.slice(0, 8)}`],
    );
    for (const id of [spaceId, otherSpaceId])
      await db.pool.query(
        `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
         values($1,$2,$3,'Upload space','TEAM','')`,
        [id, organizationId, `upload-${id.slice(0, 8)}`],
      );
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                          vault_key,local_path,visibility,enabled)
       values($1,$2,$3,'Upload vault',true,'r1',$4,$3,'TEAM',true)`,
      [
        vaultId,
        spaceId,
        `/tmp/upload-${vaultId}`,
        `upload-${vaultId.slice(0, 8)}`,
      ],
    );
    await seedUser(writerId, writerToken, "ADMIN", [
      "knowledge:read",
      "source:read",
      "source:write",
      "knowledge:review",
    ]);
    await seedUser(readerId, readerToken, "VIEWER", [
      "knowledge:read",
      "source:read",
    ]);
    await seedUser(
      outsiderId,
      outsiderToken,
      "ADMIN",
      ["knowledge:read", "source:read", "source:write"],
      otherSpaceId,
    );
    const module = await import("../src/server.js");
    app = module.buildServer({ rawObjectStore: store });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    delete process.env.AKP_UPLOAD_MAX_BYTES;
    const users = [writerId, readerId, outsiderId];
    await db.pool.query(
      "delete from audit_events where actor_id=any($1::uuid[])",
      [users],
    );
    await db.pool
      .query("delete from outbox_events where space_id=any($1::uuid[])", [
        [spaceId, otherSpaceId],
      ])
      .catch(() => undefined);
    await db.pool.query(
      "delete from ingest_job_events where job_id in (select id from ingest_jobs where vault_id=$1)",
      [vaultId],
    );
    await db.pool.query("delete from ingest_jobs where vault_id=$1", [vaultId]);
    await db.pool.query(
      "delete from source_classification_decisions where source_id in (select id from sources where vault_id=$1)",
      [vaultId],
    );
    await db.pool.query(
      "delete from source_classifications where source_id in (select id from sources where vault_id=$1)",
      [vaultId],
    );
    await db.pool.query("delete from sources where vault_id=$1", [vaultId]);
    await db.pool.query(
      "delete from api_tokens where user_id=any($1::uuid[])",
      [users],
    );
    await db.close();
  });

  it("stores an uploaded PDF by hash and queues the governed ingest job", async () => {
    const response = await upload(writerToken, pdf, "Design review.pdf");
    expect(response.statusCode).toBe(202);
    const body = response.json();
    expect(body).toMatchObject({
      state: "RECEIVED",
      sha256: sha(pdf),
      mediaType: "application/pdf",
    });
    expect(store.objects.get(sha(pdf))?.equals(pdf)).toBe(true);
    const job = await db.pool.query<{
      source_uri: string;
      payload: {
        upload: { sha256: string; originalName: string };
        title: string;
      };
    }>("select source_uri,payload from ingest_jobs where id=$1", [body.jobId]);
    expect(job.rows[0]!.source_uri).toBe(`akp-upload:${sha(pdf)}`);
    expect(job.rows[0]!.payload.upload).toMatchObject({
      sha256: sha(pdf),
      originalName: "Design review.pdf",
    });
    expect(job.rows[0]!.payload.title).toBe("Design review.pdf");
  });

  it("does not queue again what the vault has, when asked not to", async () => {
    const file = Buffer.concat([pdf, Buffer.from("% once\n")]);
    const send = (query: string) =>
      upload(writerToken, file, "once.pdf", query);
    const first = (await send("&skipExisting=true")).json();
    expect(first.alreadyAdded).toBe(false);
    const again = await send("&skipExisting=true");
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({
      jobId: first.jobId,
      alreadyAdded: true,
    });
    // One that ended badly does not stand in the way.
    await db.pool.query("update ingest_jobs set state='FAILED' where id=$1", [
      first.jobId,
    ]);
    const retried = (await send("&skipExisting=true")).json();
    expect(retried.jobId).not.toBe(first.jobId);
    // Without asking, it is a new job, as always.
    const forced = (await send("")).json();
    expect(forced.jobId).not.toBe(retried.jobId);
    const read = await app.inject({
      method: "GET",
      url: `/v1/ingest/${forced.jobId}`,
      headers: { authorization: `Bearer ${writerToken}` },
    });
    expect(Date.parse(read.json().created_at)).not.toBeNaN();
  });

  it("reads a source again from its original, one reading at a time", async () => {
    const file = Buffer.concat([pdf, Buffer.from("% again\n")]);
    const first = (await upload(writerToken, file, "again.pdf")).json();
    const sourceId = randomUUID();
    await db.pool.query(
      `insert into sources(id,space_id,vault_id,title,source_uri,media_type,sha256,byte_size,object_key)
       values($1,$2,$3,'again.pdf',$4,'application/pdf',$5,$6,$7)`,
      [
        sourceId,
        spaceId,
        vaultId,
        `akp-upload:${sha(file)}`,
        sha(file),
        file.length,
        `sha256/${sha(file).slice(0, 2)}/${sha(file)}`,
      ],
    );
    const url = `/v1/sources/${sourceId}/read-again`;
    const again = async (token: string) =>
      app.inject({
        method: "POST",
        url,
        headers: await personWebSessionHeaders(app, {
          authorization: `Bearer ${token}`,
        }),
      });
    // It adds to what is reviewed, so a person's own token does not do it.
    const byToken = await app.inject({
      method: "POST",
      url,
      headers: { authorization: `Bearer ${writerToken}` },
    });
    expect(byToken.json().code).toBe("PERSON_TOKEN_GOVERNANCE_DENIED");
    const reading = await again(writerToken);
    expect(reading.statusCode).toBe(409);
    expect(reading.json().code).toBe("SOURCE_BEING_READ");

    await db.pool.query(
      "update ingest_jobs set state='COMPLETED',stage_outputs=jsonb_build_object('sourceId',$2::text) where id=$1",
      [first.jobId, sourceId],
    );
    expect((await again(readerToken)).statusCode).toBe(403);
    expect((await again(outsiderToken)).statusCode).toBe(404);
    const queued = await again(writerToken);
    expect(queued.statusCode, queued.body).toBe(202);
    const jobs = await db.pool.query<{ payload: { upload: unknown } }>(
      "select payload from ingest_jobs where id=any($1::uuid[]) order by created_at",
      [[first.jobId, queued.json().jobId]],
    );
    expect(jobs.rows).toHaveLength(2);
    expect(jobs.rows[1]!.payload).toEqual({
      ...jobs.rows[0]!.payload,
      readAgain: true,
    });
  });

  it("carries a local-only, no-paid boundary from the upload into the job", async () => {
    const bounded = Buffer.concat([pdf, Buffer.from("% bounded\n")]);
    const response = await upload(
      writerToken,
      bounded,
      "Payroll.pdf",
      "&modelResidency=LOCAL_ONLY&costPolicy=NO_PAID",
    );
    expect(response.statusCode).toBe(202);
    const job = await db.pool.query<{
      payload: {
        modelResidency: string;
        documentIntelligence: { costPolicy: string } | null;
      };
    }>("select payload from ingest_jobs where id=$1", [response.json().jobId]);
    expect(job.rows[0]!.payload.modelResidency).toBe("LOCAL_ONLY");
    expect(job.rows[0]!.payload.documentIntelligence?.costPolicy).toBe(
      "NO_PAID",
    );
    const invalid = await upload(
      writerToken,
      bounded,
      "Payroll.pdf",
      "&costPolicy=FREE",
    );
    expect(invalid.statusCode).toBe(400);
  });

  it("refuses content that does not match its type, oversized files and callers without write access", async () => {
    const html = Buffer.from("<html><script>alert(1)</script></html>");
    const disguised = await upload(writerToken, html, "invoice.pdf");
    expect(disguised.statusCode).toBe(415);
    expect(store.objects.has(sha(html))).toBe(false);
    const binary = await upload(
      writerToken,
      Buffer.from([0x4d, 0x5a, 0, 1]),
      "tool.exe",
    );
    expect(binary.statusCode).toBe(415);
    const tooLarge = await upload(
      writerToken,
      Buffer.concat([pdf, Buffer.alloc(5000, 0x20)]),
      "big.pdf",
    );
    expect(tooLarge.statusCode).toBe(413);
    const reader = await upload(readerToken, pdf, "reader.pdf");
    expect(reader.statusCode).toBe(403);
    const outsider = await upload(outsiderToken, pdf, "outsider.pdf");
    expect(outsider.statusCode).toBe(403);
    const pathName = await upload(writerToken, pdf, "../../etc/passwd.pdf");
    expect(pathName.statusCode).toBe(202);
    const job = await db.pool.query<{
      payload: { upload: { originalName: string } };
    }>("select payload from ingest_jobs where id=$1", [pathName.json().jobId]);
    expect(job.rows[0]!.payload.upload.originalName).toBe("passwd.pdf");
  });

  it("serves the original to vault readers only, inline only for PDF, images and plain text", async () => {
    const sourceId = randomUUID();
    const htmlId = randomUUID();
    const markdownId = randomUUID();
    const html = Buffer.from("<p>notes</p>");
    const markdown = Buffer.from("# Notes\n\n<script>alert(1)</script>\n");
    await store.putImmutable({ stream: Readable.from(html) });
    await store.putImmutable({ stream: Readable.from(markdown) });
    for (const [id, body, mediaType, title] of [
      [sourceId, pdf, "application/pdf", "Design review.pdf"],
      [htmlId, html, "text/html", "notes.html"],
      [markdownId, markdown, "text/markdown", "notes.md"],
    ] as const)
      await db.pool.query(
        `insert into sources(id,space_id,vault_id,title,source_uri,media_type,sha256,
                             byte_size,object_key,metadata,model_residency,status)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,'{}'::jsonb,'EXTERNAL_ALLOWED','STAGED')`,
        [
          id,
          spaceId,
          vaultId,
          title,
          `akp-upload:${sha(body)}`,
          mediaType,
          sha(body),
          body.length,
          `sha256/${sha(body).slice(0, 2)}/${sha(body)}`,
        ],
      );
    const original = await app.inject({
      method: "GET",
      url: `/v1/sources/${sourceId}/original`,
      headers: { authorization: `Bearer ${readerToken}` },
    });
    expect(original.statusCode).toBe(200);
    expect(original.headers["content-type"]).toBe("application/pdf");
    expect(String(original.headers["content-disposition"])).toMatch(
      /^inline;/u,
    );
    expect(original.headers["x-content-type-options"]).toBe("nosniff");
    expect(original.rawPayload.equals(pdf)).toBe(true);

    const page = await app.inject({
      method: "GET",
      url: `/v1/sources/${htmlId}/original`,
      headers: { authorization: `Bearer ${readerToken}` },
    });
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-type"]).toBe("application/octet-stream");
    expect(String(page.headers["content-disposition"])).toMatch(
      /^attachment;/u,
    );
    expect(String(page.headers["content-security-policy"])).toContain(
      "sandbox",
    );

    // Markdown is shown as text, never rendered or run.
    const notes = await app.inject({
      method: "GET",
      url: `/v1/sources/${markdownId}/original`,
      headers: { authorization: `Bearer ${readerToken}` },
    });
    expect(notes.statusCode).toBe(200);
    expect(notes.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(String(notes.headers["content-disposition"])).toMatch(/^inline;/u);
    expect(String(notes.headers["content-security-policy"])).toContain(
      "sandbox",
    );
    expect(notes.rawPayload.equals(markdown)).toBe(true);

    const outsider = await app.inject({
      method: "GET",
      url: `/v1/sources/${sourceId}/original`,
      headers: { authorization: `Bearer ${outsiderToken}` },
    });
    expect(outsider.statusCode).toBe(404);
  });

  it("renders one page of a readable PDF or image through the extractor", async () => {
    const received: { page: string; mediaType: string; sha: string }[] = [];
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    const extractor = createServer((request, response) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const form = await new Response(Buffer.concat(chunks), {
          headers: { "content-type": String(request.headers["content-type"]) },
        }).formData();
        const page = String(form.get("page"));
        received.push({
          page,
          mediaType: String(form.get("media_type")),
          sha: String(form.get("expected_sha256")),
        });
        if (
          request.url !== "/v1/page-image" ||
          request.headers["x-akp-extractor-token"] === undefined
        ) {
          response.writeHead(400).end();
        } else if (page === "9") {
          response.writeHead(404).end();
        } else {
          response
            .writeHead(200, {
              "content-type": "image/png",
              "x-akp-page-count": "2",
            })
            .end(png);
        }
      })();
    });
    await new Promise<void>((resolve) =>
      extractor.listen(0, "127.0.0.1", resolve),
    );
    const previous = process.env.AKP_EXTRACTOR_URL;
    process.env.AKP_EXTRACTOR_URL = `http://127.0.0.1:${(extractor.address() as AddressInfo).port}`;
    try {
      const sourceId = randomUUID();
      const htmlId = randomUUID();
      const html = Buffer.from("<p>page notes</p>");
      const paged = Buffer.concat([pdf, Buffer.from(`%${sourceId}`)]);
      await store.putImmutable({ stream: Readable.from(paged) });
      await store.putImmutable({ stream: Readable.from(html) });
      for (const [id, body, mediaType] of [
        [sourceId, paged, "application/pdf"],
        [htmlId, html, "text/html"],
      ] as const)
        await db.pool.query(
          `insert into sources(id,space_id,vault_id,title,source_uri,media_type,sha256,
                               byte_size,object_key,metadata,model_residency,status)
           values($1,$2,$3,'Paged',$4,$5,$6,$7,$8,'{}'::jsonb,'EXTERNAL_ALLOWED','STAGED')`,
          [
            id,
            spaceId,
            vaultId,
            `akp-upload:${sha(body)}:${id}`,
            mediaType,
            sha(body),
            body.length,
            `sha256/${sha(body).slice(0, 2)}/${sha(body)}`,
          ],
        );
      const get = (id: string, page: string, token = readerToken) =>
        app.inject({
          method: "GET",
          url: `/v1/sources/${id}/pages/${page}/image`,
          headers: { authorization: `Bearer ${token}` },
        });

      const image = await get(sourceId, "2");
      expect(image.statusCode).toBe(200);
      expect(image.headers["content-type"]).toBe("image/png");
      expect(image.headers["x-akp-page-count"]).toBe("2");
      expect(String(image.headers["content-security-policy"])).toContain(
        "sandbox",
      );
      expect(image.rawPayload.equals(png)).toBe(true);
      expect(received.at(-1)).toEqual({
        page: "2",
        mediaType: "application/pdf",
        sha: sha(paged),
      });

      expect((await get(sourceId, "9")).statusCode).toBe(404);
      expect((await get(sourceId, "0")).statusCode).toBe(400);
      expect((await get(htmlId, "1")).statusCode).toBe(415);
      const calls = received.length;
      expect((await get(sourceId, "1", outsiderToken)).statusCode).toBe(404);
      expect(received.length).toBe(calls);
    } finally {
      if (previous === undefined) delete process.env.AKP_EXTRACTOR_URL;
      else process.env.AKP_EXTRACTOR_URL = previous;
      await new Promise((resolve) => extractor.close(resolve));
    }
  });

  it("shows proposed kinds to readers and lets only reviewers decide, within the profile", async () => {
    const sourceId = randomUUID();
    const body = Buffer.from("# Decision\n\nWe adopt queues.");
    await db.pool.query(
      `insert into sources(id,space_id,vault_id,title,source_uri,media_type,sha256,
                           byte_size,object_key,metadata,model_residency,status)
       values($1,$2,$3,'Queue decision','akp-upload:x','text/markdown',$4,$5,'k',
              '{}'::jsonb,'EXTERNAL_ALLOWED','ACTIVE')`,
      [sourceId, spaceId, vaultId, sha(body), body.length],
    );
    await recordSourceClassification(db, {
      sourceId,
      sourceHash: sha(body),
      spaceId,
      classifierKey: "a".repeat(64),
      profileHash: "b".repeat(64),
      profileRevisionId: null,
      providerKind: "OLLAMA_LOCAL",
      model: "test-classifier",
      promptVersion: "test",
      outcome: "CLASSIFIED",
      labels: [
        { kind: "decision", score: 0.9 },
        { kind: "concept", score: 0.2 },
      ],
      selected: ["decision"],
      language: "en",
    });
    const url = `/v1/sources/${sourceId}/classification`;
    const read = await app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${readerToken}` },
    });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({
      status: "PROPOSED",
      kinds: ["decision"],
      proposal: { model: "test-classifier", language: "en" },
      withheld: null,
    });
    expect(read.json().profile.kinds).toContain("decision");

    const decide = (token: string, payload: unknown) =>
      app.inject({
        method: "POST",
        url: `/v1/sources/${sourceId}/classification-decision`,
        headers: { authorization: `Bearer ${token}` },
        payload,
      });
    expect(
      (await decide(readerToken, { kinds: ["rule"], note: "x" })).statusCode,
    ).toBe(403);
    const invented = await decide(writerToken, {
      kinds: ["made-up-kind"],
      note: "Trying a kind the profile does not declare",
    });
    expect(invented.statusCode).toBe(400);
    expect(invented.json().code).toBe("KIND_NOT_IN_PROFILE");
    const decided = await decide(writerToken, {
      kinds: ["rule", "decision", "rule"],
      note: "It records a decision and the rule that follows",
    });
    expect(decided.statusCode).toBe(200);
    expect(decided.json().kinds).toEqual(["decision", "rule"]);
    const audited = await db.pool.query(
      "select count(*)::int n from audit_events where action='source.classification.decide' and resource_id=$1",
      [sourceId],
    );
    expect(audited.rows[0]?.n).toBe(1);
    const after = await app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${readerToken}` },
    });
    expect(after.json()).toMatchObject({
      status: "DECIDED",
      kinds: ["decision", "rule"],
      proposal: { selected: ["decision"] },
    });
  });
});
