import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  readBaseSpace,
  readVaultCoverImage,
  saveVaultCover,
  type CoverImage,
  type Postgres,
} from "@akp/postgres";
import {
  actorOf,
  audit,
  hasUnrestrictedPathAccess,
  requirePermission,
} from "../auth.js";
import { authorizedVaultIds } from "./knowledge.js";

const LARGEST = 2 * 1024 * 1024;
const CoverInput = z.union([
  z
    .object({
      design: z
        .string()
        .regex(/^[a-z]{3,24}$/u)
        .nullable(),
    })
    .strict(),
  z
    .object({ image: z.base64().max(Math.ceil((LARGEST * 4) / 3) + 4) })
    .strict(),
]);

/** What a file is by its first bytes, whatever its name or sender says. */
export function imageType(bytes: Buffer): CoverImage["mediaType"] | null {
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a")
    return "image/png";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
  if (
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return "image/webp";
  return null;
}

/** The picture at the head of a base. */
export function registerVaultCoverRoutes(app: FastifyInstance, db: Postgres) {
  app.get<{ Params: { vaultId: string } }>(
    "/v1/vaults/:vaultId/cover",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const { vaultId } = request.params;
      const scope = await authorizedVaultIds(
        db,
        actorOf(request),
        "knowledge:read",
        false,
      );
      const cover = scope.vaultIds.includes(vaultId)
        ? await readVaultCoverImage(db, vaultId)
        : null;
      if (!cover) return reply.code(404).send({ code: "COVER_NOT_FOUND" });
      return reply
        .header("content-type", cover.mediaType)
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'; sandbox")
        .send(cover.image);
    },
  );

  app.put<{ Params: { vaultId: string } }>(
    "/v1/vaults/:vaultId/cover",
    { bodyLimit: 3 * 1024 * 1024 },
    async (request, reply) => {
      const { vaultId } = request.params;
      const actor = actorOf(request);
      if (actor?.principalKind !== "HUMAN")
        return reply.code(403).send({ code: "PERSON_REQUIRED" });
      const spaceId = z.string().guid().safeParse(vaultId).success
        ? await readBaseSpace(db, vaultId)
        : null;
      if (!spaceId || !hasUnrestrictedPathAccess(actor, spaceId, "admin"))
        return reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      const input = CoverInput.safeParse(request.body);
      if (!input.success)
        return reply.code(400).send({ code: "INVALID_REQUEST" });
      let cover: Parameters<typeof saveVaultCover>[1]["cover"];
      if ("image" in input.data) {
        const image = Buffer.from(input.data.image, "base64");
        const mediaType = imageType(image);
        if (!mediaType || image.length > LARGEST)
          return reply.code(422).send({ code: "COVER_NOT_ACCEPTED" });
        cover = { image, mediaType };
      } else cover = input.data.design ? { design: input.data.design } : null;
      await saveVaultCover(db, { vaultId, cover, changedBy: actor.id });
      await audit(
        db,
        request,
        "vault.cover",
        "vault",
        vaultId,
        {
          vaultId,
          cover: !cover ? "OWN" : "design" in cover ? cover.design : "IMAGE",
        },
        spaceId,
      );
      return { vaultId };
    },
  );
}
