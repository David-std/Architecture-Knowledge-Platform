/**
 * The original bytes of an ingested source, for the document viewer. Access
 * matches GET /v1/sources/:id (whole-vault source:read). Only PDF, raster
 * images and plain text (Markdown is served as text/plain) are served for
 * inline display, under a sandboxing content policy; every other type is a
 * download, so uploaded HTML or SVG never runs on the API origin. The stored
 * hash is re-checked against the response length.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  readDocumentsCitingSource,
  readSourceOriginalObject,
  type Postgres,
} from "@akp/postgres";
import type { ObjectStore, RawObjectRef } from "@akp/object-store";
import { withinAgentFloor } from "../agent-content-policy.js";
import { actorOf, requirePermission } from "../auth.js";
import { authorizedVaultIds } from "./knowledge.js";

const INLINE_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
]);
/** Shown as text, never interpreted: Markdown is not rendered as HTML. */
const TEXT_TYPES = new Set(["text/plain", "text/markdown"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Content-Disposition with an ASCII fallback and an RFC 5987 UTF-8 name. */
export function contentDisposition(
  kind: "inline" | "attachment",
  name: string,
): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/gu, "_") || "source";
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

interface StoredSource {
  row: { title: string | null; media_type: string | null; sha256: string };
  stored: RawObjectRef;
  store: ObjectStore;
}

/** The readable source and its verified stored object, or a refusal. */
async function readableStoredSource(
  db: Postgres,
  rawStore: ObjectStore | undefined,
  request: FastifyRequest<{ Params: { id: string } }>,
): Promise<StoredSource | { status: number; code: string }> {
  if (!UUID.test(request.params.id))
    return { status: 404, code: "SOURCE_NOT_FOUND" };
  const scope = await authorizedVaultIds(
    db,
    actorOf(request),
    "source:read",
    true,
  );
  if (!scope.vaultIds.length) return { status: 404, code: "SOURCE_NOT_FOUND" };
  const row = await readSourceOriginalObject(db, {
    sourceId: request.params.id,
    spaceIds: scope.spaces,
    vaultIds: scope.vaultIds,
  });
  if (!row) return { status: 404, code: "SOURCE_NOT_FOUND" };
  // An agent sees the original only of what it could read once approved.
  const actor = actorOf(request)!;
  if (actor.principalKind === "AGENT_PROCESS") {
    const citing = await readDocumentsCitingSource(db, {
      sourceId: request.params.id,
      vaultId: actor.principalVaultId!,
    });
    if (!(await withinAgentFloor(db, actor, citing)).size)
      return { status: 404, code: "SOURCE_NOT_FOUND" };
  }
  if (!rawStore) return { status: 503, code: "RAW_STORE_UNAVAILABLE" };
  const stored = await rawStore.exists(row.sha256);
  if (!stored || stored.key !== row.object_key)
    return { status: 410, code: "SOURCE_ORIGINAL_UNAVAILABLE" };
  return { row, stored, store: rawStore };
}

export function registerSourceOriginalRoutes(
  app: FastifyInstance,
  db: Postgres,
  rawStore?: ObjectStore,
): void {
  app.get<{ Params: { id: string } }>(
    "/v1/sources/:id/original",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const found = await readableStoredSource(db, rawStore, request);
      if ("code" in found)
        return reply.code(found.status).send({ code: found.code });
      const { row, stored, store } = found;
      const mediaType = row.media_type ?? "application/octet-stream";
      const text = TEXT_TYPES.has(mediaType);
      const inline = INLINE_TYPES.has(mediaType) || text;
      reply
        .header(
          "content-type",
          text
            ? "text/plain; charset=utf-8"
            : inline
              ? mediaType
              : "application/octet-stream",
        )
        .header("content-length", String(stored.bytes))
        .header(
          "content-disposition",
          contentDisposition(
            inline ? "inline" : "attachment",
            row.title ?? `source-${row.sha256.slice(0, 12)}`,
          ),
        )
        .header("x-content-type-options", "nosniff")
        // Browsers' PDF viewers refuse sandboxed documents; PDFs still get
        // no script or network permission of their own.
        .header(
          "content-security-policy",
          mediaType === "application/pdf"
            ? "default-src 'none'; frame-ancestors 'self'"
            : "sandbox; default-src 'none'",
        )
        .header("cache-control", "private, no-store")
        .header("x-akp-source-sha256", row.sha256);
      return reply.send(await store.get(stored));
    },
  );

  // One page as a bounded PNG, rendered by the extractor, so a multimodal
  // agent or viewer can look at what extraction and descriptions lose.
  app.get<{ Params: { id: string; page: string } }>(
    "/v1/sources/:id/pages/:page/image",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const page = Number(request.params.page);
      if (!Number.isInteger(page) || page < 1 || page > 100_000)
        return reply.code(400).send({ code: "PAGE_IMAGE_PAGE_INVALID" });
      const found = await readableStoredSource(db, rawStore, request);
      if ("code" in found)
        return reply.code(found.status).send({ code: found.code });
      const { row, stored, store } = found;
      const mediaType = row.media_type ?? "application/octet-stream";
      if (!INLINE_TYPES.has(mediaType))
        return reply
          .code(415)
          .send({ code: "PAGE_IMAGE_UNSUPPORTED_MEDIA_TYPE" });
      const chunks: Buffer[] = [];
      for await (const chunk of await store.get(stored))
        chunks.push(Buffer.from(chunk as Uint8Array));
      const form = new FormData();
      form.set(
        "file",
        new Blob([Buffer.concat(chunks)], { type: mediaType }),
        "source",
      );
      form.set("expected_sha256", row.sha256);
      form.set("media_type", mediaType);
      form.set("page", String(page));
      let response: Response;
      try {
        response = await fetch(
          `${process.env.AKP_EXTRACTOR_URL ?? "http://127.0.0.1:8090"}/v1/page-image`,
          {
            method: "POST",
            headers: {
              "x-akp-extractor-token":
                process.env.AKP_EXTRACTOR_TOKEN ??
                "local-extractor-development-token",
            },
            body: form,
            signal: AbortSignal.timeout(120_000),
          },
        );
      } catch {
        return reply
          .code(503)
          .send({ code: "PAGE_IMAGE_RENDERER_UNAVAILABLE" });
      }
      if (response.status === 404)
        return reply.code(404).send({ code: "PAGE_IMAGE_PAGE_OUT_OF_RANGE" });
      if (!response.ok)
        return reply.code(502).send({ code: "PAGE_IMAGE_RENDER_FAILED" });
      return reply
        .header("content-type", "image/png")
        .header(
          "content-disposition",
          contentDisposition("inline", `page-${page}.png`),
        )
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "sandbox; default-src 'none'")
        .header("cache-control", "private, no-store")
        .header(
          "x-akp-page-count",
          response.headers.get("x-akp-page-count") ?? "",
        )
        .header("x-akp-source-sha256", row.sha256)
        .send(Buffer.from(await response.arrayBuffer()));
    },
  );
}
