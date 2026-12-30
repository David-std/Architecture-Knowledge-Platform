/**
 * Visual page embeddings (ADR 0008). After a PDF or image source is
 * extracted, its pages with something drawn, and those whose words are not to
 * be relied on, are embedded by the extractor's visual encoder, each drawing
 * also on its own; the images go to the object store and their vectors to
 * visual_page_embeddings. Off unless AKP_VISUAL_ENABLED=true, and never fatal
 * to ingestion: a failure leaves the source searchable by its text, and it is
 * tried again later, as the model may still be on its way.
 */
import { Readable } from "node:stream";
import type { Postgres } from "@akp/postgres";
import type { ObjectStore } from "@akp/object-store";
import { longFetch } from "./long-fetch.js";
import { WAITS } from "./model-retries.js";
import { operationalErrorRecord } from "./operational-error.js";

export const VISUAL_MEDIA_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
]);

interface VisualPageResponse {
  descriptor: {
    provider: string;
    model: string;
    modelRevision: string;
    dimensions: number;
  };
  pageCount: number;
  pages: Array<{
    page: number;
    regionIndex: number;
    region: [number, number, number, number] | null;
    width: number;
    height: number;
    imageSha256: string;
    imageJpegBase64: string;
    vector: number[];
  }>;
}

/** Pages embedded by one request: a long book goes in several. */
const PAGES_AT_ONCE = 100;
/** What the reader says of a page whose words are missing or doubtful. */
const NOT_TO_RELY_ON = new Set([
  "PARTIAL",
  "DOUBTFUL",
  "UNREADABLE",
  "PICTURE",
]);

/** The pages to be found by what they show, though nothing is drawn there. */
export function pagesToSee(artifact: {
  pages: ReadonlyArray<{
    page?: number | null | undefined;
    metadata?: Record<string, unknown> | undefined;
  }>;
}): number[] {
  return artifact.pages.flatMap(({ page, metadata }) =>
    page && NOT_TO_RELY_ON.has(String(metadata?.status)) ? [page] : [],
  );
}

export function visualEmbeddingEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.AKP_VISUAL_ENABLED === "true";
}

export async function embedVisualPages(
  db: Postgres,
  objects: Pick<ObjectStore, "putImmutable">,
  input: {
    extractorUrl: string;
    extractorToken: string;
    sourceId: string;
    sourceSha256: string;
    mediaType: string;
    file: Blob;
    fileName: string;
    /** See `pagesToSee`. */
    askedPages?: readonly number[];
    fetchImpl?: typeof longFetch;
  },
): Promise<{ pages: number }> {
  if (!VISUAL_MEDIA_TYPES.has(input.mediaType)) return { pages: 0 };
  const scope = await db.pool.query<{ space_id: string; vault_id: string }>(
    "select space_id,vault_id from sources where id=$1",
    [input.sourceId],
  );
  const source = scope.rows[0];
  if (!source) throw new Error("VISUAL_SOURCE_NOT_FOUND");
  const seen = new Set<number>();
  for (let first = 1, count = 1; first <= count; first += PAGES_AT_ONCE) {
    const last = first + PAGES_AT_ONCE - 1;
    const form = new FormData();
    form.set("file", input.file, input.fileName);
    form.set("expected_sha256", input.sourceSha256);
    form.set("media_type", input.mediaType);
    form.set("first_page", String(first));
    form.set("last_page", String(last));
    form.set(
      "asked_pages",
      (input.askedPages ?? [])
        .filter((page) => page >= first && page <= last)
        .join(","),
    );
    const response = await (input.fetchImpl ?? longFetch)(
      `${input.extractorUrl}/v1/visual/embed-upload`,
      {
        method: "POST",
        headers: { "x-akp-extractor-token": input.extractorToken },
        body: form,
      },
    );
    if (!response.ok)
      throw new Error(`VISUAL_EMBEDDING_HTTP_${response.status}`);
    const body = (await response.json()) as VisualPageResponse;
    count = body.pageCount;
    await keepPages(db, objects, { ...input, ...source }, body);
    for (const { page } of body.pages) seen.add(page);
  }
  return { pages: seen.size };
}

async function keepPages(
  db: Postgres,
  objects: Pick<ObjectStore, "putImmutable">,
  source: {
    space_id: string;
    vault_id: string;
    sourceId: string;
    sourceSha256: string;
  },
  body: VisualPageResponse,
): Promise<void> {
  const { descriptor } = body;
  for (const page of body.pages) {
    if (page.vector.length !== descriptor.dimensions)
      throw new Error("VISUAL_EMBEDDING_DIMENSION_MISMATCH");
    const image = Buffer.from(page.imageJpegBase64, "base64");
    const stored = await objects.putImmutable({
      stream: Readable.from(image),
      mediaType: "image/jpeg",
      expectedSha256: page.imageSha256,
    });
    await db.pool.query(
      `insert into visual_page_embeddings(
         space_id,vault_id,source_id,source_sha256,page,width,height,
         image_sha256,image_object_key,provider,model,model_revision,
         dimensions,region_index,region,embedding)
       values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::vector)
       on conflict (source_id,page,region_index,model,model_revision) do nothing`,
      [
        source.space_id,
        source.vault_id,
        source.sourceId,
        source.sourceSha256,
        page.page,
        page.width,
        page.height,
        page.imageSha256,
        stored.key,
        descriptor.provider,
        descriptor.model,
        descriptor.modelRevision,
        descriptor.dimensions,
        page.regionIndex,
        page.region && JSON.stringify(page.region),
        `[${page.vector.join(",")}]`,
      ],
    );
  }
}

interface FailedPages {
  job_id: string;
  state: string;
  source_id: string;
  sha256: string;
  media_type: string;
  artifact: Parameters<typeof pagesToSee>[0] | null;
}

/**
 * The documents whose images could not be prepared, once the time to try them
 * again has come. After the last wait a document is left with its words, and
 * reading it again starts anew.
 */
export async function retryVisualPages(
  db: Postgres,
  objects: Pick<ObjectStore, "exists" | "get" | "putImmutable">,
  options: {
    extractorUrl: string;
    extractorToken: string;
    batchSize?: number;
    fetchImpl?: typeof longFetch;
  },
): Promise<{ embedded: number; failed: number }> {
  const due = await db.pool.query<FailedPages>(
    `select j.id job_id,j.state,s.id source_id,s.sha256,s.media_type,
            a.document_artifact artifact
       from (
         select e.job_id,count(*) failures,max(e.created_at) since
           from ingest_job_events e
          where e.event_type='VISUAL_PAGES_FAILED'
            and not exists (
              select 1 from ingest_job_events later
               where later.job_id=e.job_id and later.id>e.id
                 and later.event_type='VISUAL_PAGES_EMBEDDED')
          group by e.job_id
       ) f
       join ingest_jobs j on j.id=f.job_id
       join sources s on s.id::text=j.stage_outputs->>'sourceId'
       left join source_artifacts a
         on a.id::text=j.stage_outputs#>>'{extracted,source_artifact_id}'
      where s.status='ACTIVE' and j.cancelled_at is null
        and f.since<=now()-make_interval(mins => ($2::int[])[f.failures::int])
      order by f.since limit $1`,
    [options.batchSize ?? 2, [...WAITS]],
  );
  const summary = { embedded: 0, failed: 0 };
  for (const each of due.rows) {
    const record = (event: string, payload: Record<string, unknown>) =>
      db.pool.query(
        `insert into ingest_job_events(job_id,state,event_type,payload)
         values($1,$2,$3,$4::jsonb)`,
        [each.job_id, each.state, event, JSON.stringify(payload)],
      );
    try {
      const stored = await objects.exists(each.sha256);
      if (!stored) throw new Error("ORIGINAL_NOT_FOUND");
      const parts: Buffer[] = [];
      for await (const part of await objects.get(stored))
        parts.push(part as Buffer);
      const { pages } = await embedVisualPages(db, objects, {
        extractorUrl: options.extractorUrl,
        extractorToken: options.extractorToken,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        sourceId: each.source_id,
        sourceSha256: each.sha256,
        mediaType: each.media_type,
        file: new Blob([Buffer.concat(parts)], { type: each.media_type }),
        fileName: "source",
        askedPages: each.artifact ? pagesToSee(each.artifact) : [],
      });
      await record("VISUAL_PAGES_EMBEDDED", { pages, retried: true });
      summary.embedded++;
    } catch (error) {
      await record("VISUAL_PAGES_FAILED", {
        retried: true,
        ...operationalErrorRecord(error),
      });
      summary.failed++;
    }
  }
  return summary;
}
