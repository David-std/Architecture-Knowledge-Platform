import { createHash } from "node:crypto";
import { unpackCodeMap } from "@akp/code-map/server";
import { projectCodeGraphIdentity } from "@akp/contracts";
import { observeProviderCall } from "@akp/observability";
import {
  PostgresFederatedGraphStore,
  readCurrentCodeMap,
  recordCodeGraphStatus,
  type Postgres,
} from "@akp/postgres";
import { codeGraphFromMap, codeGraphProjection } from "@akp/project-adapter";
import type { EventHandlers } from "./event-worker.js";

type GraphBuild = Parameters<PostgresFederatedGraphStore["build"]>[0];

function safeErrorCode(error: unknown): string {
  const value = error instanceof Error ? error.message : "";
  return /^[A-Z][A-Z0-9_]{2,80}$/.test(value)
    ? value
    : "CODE_GRAPH_REFRESH_FAILED";
}

/** Makes the code of the federated graph follow the map a project has in use. */
export function createCodeGraphRefreshHandlers(
  db: Postgres,
): Pick<EventHandlers, "CodeGraphRefreshRequested"> {
  return {
    CodeGraphRefreshRequested: async (event) => {
      const projectId = String(event.payload.projectId ?? "");
      const mapId = String(event.payload.mapId ?? "");
      const uuid = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
      if (!uuid.test(projectId) || !uuid.test(mapId))
        throw new Error("CODE_GRAPH_REFRESH_EVENT_INVALID");
      const current = await readCurrentCodeMap(db, projectId);
      // A newer map has its own request.
      if (current?.id !== mapId) return;
      const { spaceId, vaultId, slug } = current;
      if (event.spaceId !== spaceId || event.vaultId !== vaultId)
        throw new Error("CODE_GRAPH_REFRESH_SCOPE_MISMATCH");

      const identity = projectCodeGraphIdentity(vaultId, slug);
      const store = new PostgresFederatedGraphStore(db);
      const buildHash = createHash("sha256")
        .update(`${current.contentHash}\0${current.currentSince.toISOString()}`)
        .digest("hex");
      try {
        const { active: before } = await store.revisionState(
          "CODE",
          spaceId,
          identity.scopeId,
        );
        if (before && before.configurationVersion !== buildHash)
          await store.markStale(
            "CODE",
            spaceId,
            identity.scopeId,
            "a newer map of the project is in use",
          );
        const artifact = await observeProviderCall(
          "code-graph",
          "akp-code-map",
          async () => {
            const map = await unpackCodeMap(current.content);
            if ("refused" in map) throw new Error("CODE_MAP_UNREADABLE");
            return codeGraphFromMap(map, {
              repository: identity.repository,
              buildHash,
              madeAt: current.currentSince,
            });
          },
        );
        const next = codeGraphProjection({
          artifact,
          spaceId,
          vaultId,
          scopeId: identity.scopeId,
          authorizationPathPrefix: identity.authorizationPathPrefix,
        }) as GraphBuild;
        // Fails when another map was activated meanwhile, so an older one
        // never replaces it; the retry then finds it is not in use.
        const active = before
          ? await store.update({ baseRevision: before.revision, next })
          : await store.build(next);
        await recordCodeGraphStatus(db, {
          projectId,
          mapId,
          status: {
            ...identity,
            mapId,
            status: "ACTIVE",
            sourceRevision: artifact.commitSha,
            revision: active.revision,
            provider: artifact.provider,
            providerVersion: artifact.providerVersion,
            nodeCount: artifact.nodes.length,
            edgeCount: artifact.edges.length,
            warningCount: artifact.warnings.length,
            warnings: artifact.warnings.slice(0, 32).map(({ code }) => ({
              code,
            })),
            completedAt: new Date().toISOString(),
          },
        });
      } catch (error) {
        const state = await store
          .revisionState("CODE", spaceId, identity.scopeId)
          .catch(() => null);
        await recordCodeGraphStatus(db, {
          projectId,
          mapId,
          status: {
            ...identity,
            mapId,
            status: state?.active ? "DEGRADED" : "FAILED",
            sourceRevision: String(event.payload.commit ?? ""),
            errorCode: safeErrorCode(error),
            ...(state?.active
              ? {
                  activeRevision: state.active.revision,
                  activeSourceRevision: state.active.sourceRevision,
                }
              : {}),
            failedAt: new Date().toISOString(),
          },
        });
        throw error;
      }
      await store.dropRetired("CODE", spaceId, identity.scopeId);
    },
  };
}
