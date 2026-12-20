import type { SearchRequest as SearchInput } from "@akp/contracts";
import {
  type QueryPlannerCapabilities,
  runtimeChannelEnabled,
  resolveRetrievalPolicy,
  planQuery,
} from "@akp/retrieval";
import {
  Postgres,
  readVaultIndexRevisions,
  type KnowledgeRetrievalScope,
} from "@akp/postgres";
import { TRUST_RANK } from "./document-policy.js";
import { withEntityGraphDeploymentDefault } from "./entity-graph-channel.js";
import {
  reconcilePlanWithSearchMode,
  plannerCapabilitiesForIndex,
  combineVaultIndexRows,
  channelsConsistentWithIndex,
  channelAllowedByMode,
  channelAllowedByCapabilities,
  activeCommunityIndexAvailable,
} from "./index-readiness.js";
import type {
  RetrievalExecutionOptions,
  TruthConsistencyMode,
} from "./retrieval-options.js";
import {
  normalizeRawScopes,
  normalizeGraphScopes,
  normalizeGraphPolicy,
} from "./scope-policy.js";

/**
 * Plans one retrieval inside its validated vault scope: reads the index
 * revisions, infers the planner capabilities, plans (or reconciles the given
 * plan with the search mode), resolves the retrieval and graph policies,
 * normalizes the graph and raw-source scopes, keeps the channels the policy,
 * mode, capabilities and index allow (warning for each dropped one) and builds
 * the SQL scope every channel shares.
 */
export async function planRetrievalRequest(
  db: Postgres,
  input: SearchInput,
  options: RetrievalExecutionOptions,
  scope: {
    spaceId: string;
    vaultIds: string[];
    truthConsistency: TruthConsistencyMode;
  },
) {
  const { spaceId, vaultIds, truthConsistency } = scope;
  const indexRows = await readVaultIndexRevisions(db, { spaceId, vaultIds });
  const index = combineVaultIndexRows(indexRows);
  const indexRevisionByVault = new Map(
    indexRows.map((row) => [String(row.vault_id ?? ""), row]),
  );
  const inferredCapabilities = plannerCapabilitiesForIndex(index, {
    vectorProviderAvailable:
      process.env.AKP_VECTOR_ENABLED === "true" ||
      Boolean(options.allowVectorForBenchmark),
    communityAvailable: await activeCommunityIndexAvailable(
      db,
      spaceId,
      indexRows,
    ),
    // Direct library callers do not carry an actor. Raw retrieval therefore
    // fails closed unless they explicitly request RAW_ONLY or inject policy.
    rawAllowed: input.mode === "RAW_ONLY",
    // A project-layer SQL filter is not an external code adapter capability.
    codeAdapterAvailable: false,
  });
  const capabilities: QueryPlannerCapabilities = {
    ...inferredCapabilities,
    // Low-level benchmark/evaluation callers can deliberately exercise the
    // last usable vector generation during a rebuild. HTTP production routes
    // pass a strict capability-aware plan and never take this compatibility
    // path.
    vectorAvailable:
      (process.env.AKP_VECTOR_ENABLED === "true" ||
        Boolean(options.allowVectorForBenchmark)) &&
      Boolean(index.vector_revision),
    ...(options.plannerCapabilities ?? {}),
  };
  const plan = reconcilePlanWithSearchMode(
    options.plan ??
      planQuery(input.query, {
        ...(input.intent ? { requestedIntent: input.intent } : {}),
        capabilities,
        queryShape: {
          permissionSensitiveFederated: input.federated || vaultIds.length > 1,
          ...(input.projectId ? { ticketWorkProcess: true } : {}),
          ...(input.mode === "PROJECT_CODE" ? { codeSymbolOrPath: true } : {}),
        },
      }),
    input.mode,
  );
  const effectiveStrategy = options.retrievalPolicy?.graphMode ?? plan.strategy;
  const retrievalPolicy = resolveRetrievalPolicy({
    ...(withEntityGraphDeploymentDefault(options.retrievalPolicy) ?? {}),
    graphMode: effectiveStrategy,
    truthValidation: truthConsistency,
  });
  const effectiveCapabilities = options.plan?.capabilities ?? capabilities;
  const graphPolicy = normalizeGraphPolicy(
    options.graphPolicy,
    plan,
    input.limit,
  );
  // A JavaScript path callback cannot safely participate in SQL ranking.  If a
  // caller supplies one, require equivalent SQL scopes so unauthorized seeds
  // or paths cannot consume bounded graph slots before the callback runs.
  const graphScopes = normalizeGraphScopes(
    vaultIds,
    options.pathAuthorizer !== undefined && options.graphScopes === undefined
      ? []
      : options.graphScopes,
  );
  const documentScopeJson = JSON.stringify(
    (options.pathAuthorizer
      ? graphScopes
      : vaultIds.map((vaultId) => ({ vaultId, pathPrefix: null }))
    ).map((scope) => ({
      vault_id: scope.vaultId,
      path_prefix: scope.pathPrefix,
    })),
  );
  const rawScopes = normalizeRawScopes(
    vaultIds,
    options.rawScopes,
    options.authorizationResolved === true,
  );
  const rawAuthorizationJson =
    options.authorizationResolved === true
      ? JSON.stringify(
          rawScopes.map((scope) => ({
            vault_id: scope.vaultId,
            path_prefix: scope.pathPrefix,
          })),
        )
      : null;
  const requestedByPolicy = options.channels ?? plan.channels;
  const requestedChannels = requestedByPolicy.filter(
    (channel) =>
      runtimeChannelEnabled(retrievalPolicy, channel) &&
      channelAllowedByMode(channel, input.mode) &&
      channelAllowedByCapabilities(channel, effectiveCapabilities),
  );
  for (const channel of requestedByPolicy) {
    if (!runtimeChannelEnabled(retrievalPolicy, channel)) {
      options.warningSink?.push(`CHANNEL_POLICY_DISABLED:${channel}`);
      continue;
    }
    if (!channelAllowedByMode(channel, input.mode)) {
      options.warningSink?.push(`CHANNEL_MODE_UNAVAILABLE:${channel}`);
      continue;
    }
    if (!requestedChannels.includes(channel)) {
      options.warningSink?.push(`CHANNEL_CAPABILITY_UNAVAILABLE:${channel}`);
    }
  }
  const consistency = channelsConsistentWithIndex(
    requestedChannels,
    index,
    process.env.AKP_VECTOR_ENABLED === "true" ||
      Boolean(options.allowVectorForBenchmark),
  );
  for (const warning of consistency.warnings) {
    options.warningSink?.push(warning);
  }
  const channels = new Set(consistency.channels);
  // The lifecycles the SQL scope admits; graph path documents are checked
  // against them again after traversal.
  const allowedLifecycles = new Set(
    input.mode === "DRAFT_INCLUDED"
      ? ["ACTIVE", "DISPUTED", "SUPERSEDED", "DRAFT"]
      : ["ACTIVE", "DISPUTED", "SUPERSEDED"],
  );
  const minimumTrust = TRUST_RANK[input.minimumTrust] ?? 1;
  const retrievalScope: KnowledgeRetrievalScope = {
    spaceId,
    vaultIds,
    mode: input.mode,
    minimumTrustRank: minimumTrust,
    documentScopeJson,
    rawAuthorizationJson,
  };
  return {
    index,
    indexRevisionByVault,
    plan,
    effectiveStrategy,
    retrievalPolicy,
    effectiveCapabilities,
    graphPolicy,
    graphScopes,
    rawScopes,
    channels,
    allowedLifecycles,
    minimumTrust,
    retrievalScope,
  };
}
