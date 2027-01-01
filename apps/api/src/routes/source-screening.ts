/**
 * Source screening results for people and agents. Anyone who can read a
 * knowledge base sees which of its readable documents were flagged and why;
 * a reviewer can record the decision for a document's current revision (for
 * example clearing a security guide that quotes an attack). Agents can read
 * the signals but never clear them.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  enabledVaultSpace,
  intersectVaultPathPrefixes,
  knowledgeDocumentVault,
  resolveAuthorizedVaultScope,
  vaultDocumentIdsUnderPrefix,
  setScreeningOverride,
  vaultScreeningSummary,
  type Postgres,
} from "@akp/postgres";
import {
  actorOf,
  audit,
  pathPrefixesForPermission,
  requirePermission,
  type Actor,
} from "../auth.js";
import { loadModelRoles } from "../model-roles.js";

const Override = z
  .object({
    outcome: z.enum(["CLEAR", "FLAGGED"]),
    note: z.string().trim().min(1).max(500),
  })
  .strict();

async function readableDocuments(
  db: Postgres,
  actor: Actor,
  vaultId: string,
  permission: "knowledge:read" | "knowledge:review",
): Promise<{ spaceId: string; documentIds: string[] } | null> {
  const spaceId = await enabledVaultSpace(db, vaultId);
  if (!spaceId) return null;
  try {
    const scope = await resolveAuthorizedVaultScope(db, {
      userId: actor.id,
      spaceId,
      vaultId,
      permission,
      federated: false,
    });
    const access = scope.accessByVault[vaultId];
    if (!access) return null;
    // The person may, but their token may be for less than that.
    const prefixes = pathPrefixesForPermission(
      actor,
      spaceId,
      permission,
    ).flatMap((prefix) => {
      const both = intersectVaultPathPrefixes(prefix, access.pathPrefix);
      return both === undefined ? [] : [both];
    });
    if (!prefixes.length) return null;
    const documentIds = await Promise.all(
      prefixes.map((prefix) =>
        vaultDocumentIdsUnderPrefix(db, vaultId, prefix),
      ),
    );
    return { spaceId, documentIds: [...new Set(documentIds.flat())] };
  } catch {
    return null;
  }
}

export function registerSourceScreeningRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  app.get<{ Params: { vaultId: string } }>(
    "/v1/vaults/:vaultId/screening",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const readable = await readableDocuments(
        db,
        actorOf(request)!,
        request.params.vaultId,
        "knowledge:read",
      );
      if (!readable) return reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      const screener =
        (await loadModelRoles(db, readable.spaceId)).SOURCE_SCREENING ?? null;
      return {
        vaultId: request.params.vaultId,
        screener: screener
          ? { providerKind: screener.providerKind, model: screener.model }
          : null,
        ...(await vaultScreeningSummary(
          db,
          request.params.vaultId,
          readable.documentIds,
        )),
      };
    },
  );

  app.post<{ Params: { documentId: string }; Body: unknown }>(
    "/v1/documents/:documentId/screening-override",
    { preHandler: requirePermission("knowledge:review") },
    async (request, reply) => {
      const parsed = Override.safeParse(request.body);
      if (!parsed.success)
        return reply.code(400).send({ code: "INVALID_SCREENING_OVERRIDE" });
      const vaultId = await knowledgeDocumentVault(
        db,
        request.params.documentId,
      );
      const actor = actorOf(request)!;
      const readable = vaultId
        ? await readableDocuments(db, actor, vaultId, "knowledge:review")
        : null;
      if (!readable?.documentIds.includes(request.params.documentId))
        return reply.code(404).send({ code: "DOCUMENT_NOT_FOUND" });
      await setScreeningOverride(db, {
        documentId: request.params.documentId,
        outcome: parsed.data.outcome,
        note: parsed.data.note,
        actorId: actor.id,
      });
      await audit(
        db,
        request,
        "source.screening.override",
        "knowledge_document",
        request.params.documentId,
        { vaultId, outcome: parsed.data.outcome },
        readable.spaceId,
      );
      return { documentId: request.params.documentId, ...parsed.data };
    },
  );
}
