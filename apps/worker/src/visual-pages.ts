/**
 * Visual page embeddings (ADR 0008). After a PDF or image source is
 * extracted, its pages are rendered and embedded by the extractor's visual
 * encoder; the page images go to the object store and their vectors to
 * visual_page_embeddings. Off unless AKP_VISUAL_ENABLED=true, and never fatal
 * to ingestion: a failure leaves the source searchable by its text.
 */
import { Readable } from "node:stream";
import type { Postgres } from "@akp/postgres";
import type { ObjectStore } from "@akp/object-store";
import { longFetch } from "./long-fetch.js";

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
  pages: Array<{
    page: number;
    width: number;
    height: number;
    imageSha256: string;
    imageJpegBase64: string;
    vector: number[];
  }>;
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
  const form = new FormData();
  form.set("file", input.file, input.fileName);
  form.set("expected_sha256", input.sourceSha256);
  form.set("media_type", input.mediaType);
  const response = await (input.fetchImpl ?? longFetch)(
    `${input.extractorUrl}/v1/visual/embed-upload`,
    {
      method: "POST",
      headers: { "x-akp-extractor-token": input.extractorToken },
      body: form,
    },
  );
  if (!response.ok) throw new Error(`VISUAL_EMBEDDING_HTTP_${response.status}`);
  const body = (await response.json()) as VisualPageResponse;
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
         dimensions,embedding)
       values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::vector)
       on conflict (source_id,page,model,model_revision) do nothing`,
      [
        source.space_id,
        source.vault_id,
        input.sourceId,
        input.sourceSha256,
        page.page,
        page.width,
        page.height,
        page.imageSha256,
        stored.key,
        descriptor.provider,
        descriptor.model,
        descriptor.modelRevision,
        descriptor.dimensions,
        `[${page.vector.join(",")}]`,
      ],
    );
  }
  return { pages: body.pages.length };
}
