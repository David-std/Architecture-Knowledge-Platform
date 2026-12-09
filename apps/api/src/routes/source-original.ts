/**
 * The original bytes of an ingested source, for the document viewer. Access
 * matches GET /v1/sources/:id (whole-vault source:read). Only PDF, raster
 * images and plain text (Markdown is served as text/plain) are served for
 * inline display, under a sandboxing content policy; every other type is a
 * download, so uploaded HTML or SVG never runs on the API origin. The stored
 * hash is re-checked against the response length.
 */
import type { FastifyInstance } from "fastify";
import type { Postgres } from "@akp/postgres";
import type { ObjectStore } from "@akp/object-store";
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

export function registerSourceOriginalRoutes(
  app: FastifyInstance,
  db: Postgres,
  rawStore?: ObjectStore,
): void {
  app.get<{ Params: { id: string } }>(
    "/v1/sources/:id/original",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      if (!UUID.test(request.params.id))
        return reply.code(404).send({ code: "SOURCE_NOT_FOUND" });
      const scope = await authorizedVaultIds(
        db,
        actorOf(request),
        "source:read",
        true,
      );
      if (!scope.vaultIds.length)
        return reply.code(404).send({ code: "SOURCE_NOT_FOUND" });
      const source = await db.pool.query<{
        title: string | null;
        media_type: string | null;
        sha256: string;
        byte_size: string | number;
        object_key: string;
        metadata: { bucket?: string } | null;
      }>(
        `select title,media_type,sha256,byte_size,object_key,metadata
           from sources
          where id=$1 and space_id=any($2::uuid[]) and vault_id=any($3::uuid[])`,
        [request.params.id, scope.spaces, scope.vaultIds],
      );
      const row = source.rows[0];
      if (!row) return reply.code(404).send({ code: "SOURCE_NOT_FOUND" });
      if (!rawStore)
        return reply.code(503).send({ code: "RAW_STORE_UNAVAILABLE" });
      const stored = await rawStore.exists(row.sha256);
      if (!stored || stored.key !== row.object_key)
        return reply.code(410).send({ code: "SOURCE_ORIGINAL_UNAVAILABLE" });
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
      return reply.send(await rawStore.get(stored));
    },
  );
}
