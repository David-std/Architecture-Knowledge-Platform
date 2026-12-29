import type { FastifyInstance } from "fastify";
import {
  SearchRequest,
  SearchSuggestionsRequest,
  type SearchSuggestions,
} from "@akp/contracts";
import { documentScreenings, type Postgres } from "@akp/postgres";
import {
  suggestSearches,
  type AuthorizedRetrievalScope,
} from "@akp/retrieval-engine";
import { agentContentFloor, raiseTrust } from "../agent-content-policy.js";
import {
  actorOf,
  hasSpaceAccess,
  requirePermission,
  requirePrincipalAction,
} from "../auth.js";
import {
  resolveAuthorizedKnowledgeRetrieval,
  retrievalAuthorizationErrorStatus,
} from "../retrieval/authorized-scope.js";

/** What to offer below a search box while somebody writes in it. */
export function registerSearchSuggestionRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  app.post(
    "/v1/search/suggestions",
    {
      preHandler: [
        requirePermission("knowledge:read"),
        requirePrincipalAction("knowledge:read"),
      ],
    },
    async (request, reply): Promise<SearchSuggestions | undefined> => {
      const parsed = SearchSuggestionsRequest.safeParse(request.body);
      if (!parsed.success)
        return reply.code(400).send({ code: "INVALID_SEARCH_REQUEST" });
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      const { text, limit, ...where } = parsed.data;
      if (!hasSpaceAccess(actor, where.spaceId, "knowledge:read"))
        return reply.code(403).send({ code: "SPACE_ACCESS_DENIED" });
      // The search that follows reads with these same defaults and floor.
      const { mode, minimumTrust: usual } = SearchRequest.parse({
        ...where,
        query: text,
      });
      const floor = await agentContentFloor(db, actor);
      const minimumTrust =
        raiseTrust(usual, floor?.minimumTrust).minimumTrust ?? usual;
      let authority: AuthorizedRetrievalScope;
      try {
        authority = await resolveAuthorizedKnowledgeRetrieval(db, actor, where);
      } catch (error) {
        const code =
          error instanceof Error ? error.message : "INVALID_VAULT_SCOPE";
        return reply
          .code(retrievalAuthorizationErrorStatus(code))
          .send({ code });
      }
      const { suggestions } = await suggestSearches(db, authority, {
        text,
        limit,
        mode,
        minimumTrust,
      });
      reply.header("Cache-Control", "no-store");
      if (floor?.flaggedSources !== "EXCLUDE") return { suggestions };
      const screenings = await documentScreenings(
        db,
        suggestions.flatMap((suggestion) =>
          suggestion.kind === "DOCUMENT" ? [suggestion.documentId] : [],
        ),
      );
      return {
        suggestions: suggestions.filter(
          (suggestion) =>
            suggestion.kind !== "DOCUMENT" ||
            screenings.get(suggestion.documentId)?.outcome !== "FLAGGED",
        ),
      };
    },
  );
}
