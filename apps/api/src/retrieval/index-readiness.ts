import {
  QueryEmbeddingService,
  type QueryPlan,
  type QueryPlannerCapabilities,
  ActiveEmbeddingGenerationDescriptor,
  createEmbeddingProviderForGeneration,
  planQuery,
} from "@akp/retrieval";
import type { Postgres } from "@akp/postgres";
import { RetrievalExecutionOptions } from "./query-knowledge.js";
import type {
  ContextRevisionSet,
  SearchRequest as SearchInput,
} from "@akp/contracts";
import { createHash } from "crypto";

export interface ActiveEmbeddingGenerationRow {
  id: string;
  space_id: string;
  vault_id: string;
  corpus_revision: string;
  provider: string;
  model: string;
  model_revision: string;
  dimensions: number;
  normalization: string;
  input_strategy: string;
  configuration_version: string;
  runtime: string;
  configuration_hash: string;
}
export function activeDescriptor(
  row: ActiveEmbeddingGenerationRow,
): ActiveEmbeddingGenerationDescriptor {
  return {
    generationId: row.id,
    spaceId: row.space_id,
    vaultId: row.vault_id,
    corpusRevision: row.corpus_revision,
    provider: row.provider,
    model: row.model,
    modelRevision: row.model_revision,
    dimensions: Number(row.dimensions),
    normalization: row.normalization,
    inputStrategy: row.input_strategy,
    configurationVersion: row.configuration_version,
    runtime: row.runtime,
    configurationHash: row.configuration_hash,
  };
}
/**
 * Loads the query embedding model of every active vector generation, plus an
 * optional cross-encoder, so the first request does not pay the model load.
 * Uses the process-wide provider cache that Search itself uses. Errors are
 * reported, never thrown: a missing model only means a cold first request.
 */

export async function warmUpRetrievalModels(
  db: Postgres,
  options: {
    embeddings?: boolean;
    crossEncoder?: { load?: () => Promise<void> };
  } = {},
): Promise<{
  embeddingConfigurations: number;
  crossEncoder: boolean;
  errors: string[];
}> {
  const errors: string[] = [];
  let embeddingConfigurations = 0;
  if (options.embeddings !== false)
    try {
      const generations = await db.pool.query<ActiveEmbeddingGenerationRow>(
        `select distinct on (provider,model,model_revision,dimensions,normalization,
                           input_strategy,configuration_version,configuration_hash)
              id,space_id,vault_id,corpus_revision,provider,model,model_revision,
              dimensions,normalization,input_strategy,configuration_version,
              runtime,configuration_hash
         from embedding_generations
        where status='ACTIVE'`,
      );
      const service = new QueryEmbeddingService();
      for (const row of generations.rows) {
        try {
          await service.embedQuery("warm-up", activeDescriptor(row));
          embeddingConfigurations += 1;
        } catch (error) {
          errors.push(
            `embedding:${row.provider}:${error instanceof Error ? error.message : "unknown"}`,
          );
        }
      }
    } catch (error) {
      errors.push(
        `generations:${error instanceof Error ? error.message : "unknown"}`,
      );
    }
  let crossEncoder = false;
  if (options.crossEncoder?.load) {
    try {
      await options.crossEncoder.load();
      crossEncoder = true;
    } catch (error) {
      errors.push(
        `cross-encoder:${error instanceof Error ? error.message : "unknown"}`,
      );
    }
  }
  return { embeddingConfigurations, crossEncoder, errors };
}
export type RetrievalChannel = NonNullable<
  RetrievalExecutionOptions["channels"]
>[number];
export type IndexRevisionRow = Record<string, unknown> & {
  vault_id?: string;
  corpus_revision?: string;
};
export function reasoningRevisionSetFromRows(
  spaceId: string,
  rows: readonly IndexRevisionRow[],
  retrievalConfigurationVersion: string,
  capturedAt = new Date().toISOString(),
): ContextRevisionSet {
  return {
    spaceId,
    vaults: rows
      .map((row) => ({
        vaultId: String(row.vault_id ?? ""),
        corpusRevision: String(row.corpus_revision ?? ""),
        lexicalRevision: row.lexical_revision
          ? String(row.lexical_revision)
          : null,
        vectorRevision: row.vector_revision
          ? String(row.vector_revision)
          : null,
        graphRevision: row.graph_revision ? String(row.graph_revision) : null,
        contextPackRevision: row.context_pack_revision
          ? String(row.context_pack_revision)
          : null,
        communityRevision: row.community_revision
          ? String(row.community_revision)
          : null,
      }))
      .sort((left, right) => left.vaultId.localeCompare(right.vaultId)),
    retrievalConfigurationVersion,
    capturedAt,
  };
}
export function sameReasoningRevisionSet(
  planned: ContextRevisionSet,
  current: ContextRevisionSet,
): boolean {
  const stable = (value: ContextRevisionSet) => ({
    spaceId: value.spaceId,
    retrievalConfigurationVersion: value.retrievalConfigurationVersion ?? null,
    vaults: [...value.vaults]
      .map((vault) => ({
        vaultId: vault.vaultId,
        corpusRevision: vault.corpusRevision,
        lexicalRevision: vault.lexicalRevision ?? null,
        vectorRevision: vault.vectorRevision ?? null,
        graphRevision: vault.graphRevision ?? null,
        contextPackRevision: vault.contextPackRevision ?? null,
        communityRevision: vault.communityRevision ?? null,
      }))
      .sort((left, right) => left.vaultId.localeCompare(right.vaultId)),
  });
  return JSON.stringify(stable(planned)) === JSON.stringify(stable(current));
}
export function combineVaultIndexRows(
  rows: IndexRevisionRow[],
): IndexRevisionRow {
  if (rows.length === 0) return {};
  if (rows.length === 1) return rows[0] ?? {};
  const stable = rows
    .map((row) => ({
      vaultId: String(row.vault_id ?? ""),
      corpusRevision: String(row.corpus_revision ?? ""),
    }))
    .sort((left, right) => left.vaultId.localeCompare(right.vaultId));
  const corpusRevision = `federated:${createHash("sha256")
    .update(JSON.stringify(stable))
    .digest("hex")}`;
  const result: IndexRevisionRow = {
    corpus_revision: corpusRevision,
    status: rows.every((row) => String(row.status) === "CONSISTENT")
      ? "CONSISTENT"
      : "DEGRADED",
    warnings: rows.flatMap((row) =>
      Array.isArray(row.warnings) ? row.warnings : [],
    ),
    retrieval_configuration_version: "federated-rrf-v1",
  };
  for (const field of [
    "lexical_revision",
    "vector_revision",
    "graph_revision",
    "context_pack_revision",
  ]) {
    const everyCurrent = rows.every(
      (row) =>
        String(row[field] ?? "") === String(row.corpus_revision ?? "") &&
        String(row[field] ?? "") !== "",
    );
    if (everyCurrent) {
      result[field] = corpusRevision;
      continue;
    }
    if (
      field === "vector_revision" &&
      rows.some((row) => String(row[field] ?? "") !== "")
    ) {
      const vectorRevisions = rows
        .map((row) => ({
          vaultId: String(row.vault_id ?? ""),
          revision: row[field] ? String(row[field]) : null,
        }))
        .sort((left, right) => left.vaultId.localeCompare(right.vaultId));
      result[field] = `federated-vector:${createHash("sha256")
        .update(JSON.stringify(vectorRevisions))
        .digest("hex")}`;
      continue;
    }
    result[field] = null;
  }
  return result;
}
export function revisionIsCurrent(
  index: Record<string, unknown> | undefined,
  field: string,
): boolean {
  const corpus = index?.corpus_revision
    ? String(index.corpus_revision)
    : undefined;
  const revision = index?.[field] ? String(index[field]) : undefined;
  return Boolean(corpus && revision && corpus === revision);
}
export function plannerCapabilitiesForIndex(
  index: Record<string, unknown> | undefined,
  policy: {
    vectorProviderAvailable: boolean;
    communityAvailable?: boolean;
    rawAllowed: boolean;
    codeAdapterAvailable: boolean;
  },
): QueryPlannerCapabilities {
  return {
    vectorAvailable:
      policy.vectorProviderAvailable &&
      revisionIsCurrent(index, "vector_revision"),
    graphConsistent: revisionIsCurrent(index, "graph_revision"),
    communityAvailable: policy.communityAvailable === true,
    rawAllowed: policy.rawAllowed,
    codeAdapterAvailable: policy.codeAdapterAvailable,
    contextPackAvailable: revisionIsCurrent(index, "context_pack_revision"),
  };
}
export function channelAllowedByMode(
  channel: RetrievalChannel,
  mode: SearchInput["mode"],
): boolean {
  if (mode === "RAW_ONLY") {
    return channel !== "code" && channel !== "context-pack";
  }
  if (mode === "COMPILED_ONLY") return channel !== "raw";
  return true;
}
/**
 * Search mode is an execution boundary in addition to intent. A RAW_ONLY
 * request must retain an authorized raw fallback even when its semantic intent
 * (for example CONCEPTUAL) normally plans only exact/lexical channels.
 *
 * Authorization remains fail-closed: this only enables the channel when the
 * plan's resolved capabilities already allow RAW retrieval. SQL raw scopes are
 * still applied before ranking/limits by queryKnowledge.
 */

export function reconcilePlanWithSearchMode(
  plan: QueryPlan,
  mode: SearchInput["mode"],
): QueryPlan {
  if (
    mode !== "RAW_ONLY" ||
    plan.capabilities.rawAllowed !== true ||
    plan.channels.includes("raw")
  ) {
    return plan;
  }
  return {
    ...plan,
    channels: [...plan.channels, "raw"],
  };
}
/**
 * One side-effect-free query planner for authenticated Search and Context.
 * Effective authorization and capabilities are resolved before this function.
 */

export function planAuthorizedKnowledgeQuery(
  input: SearchInput,
  capabilities: QueryPlannerCapabilities,
  authorizedVaultCount: number,
): QueryPlan {
  return reconcilePlanWithSearchMode(
    planQuery(input.query, {
      ...(input.intent ? { requestedIntent: input.intent } : {}),
      capabilities,
      queryShape: {
        permissionSensitiveFederated:
          input.federated || authorizedVaultCount > 1,
        ...(input.projectId ? { ticketWorkProcess: true } : {}),
        ...(input.mode === "PROJECT_CODE" ? { codeSymbolOrPath: true } : {}),
      },
    }),
    input.mode,
  );
}
export function channelAllowedByCapabilities(
  channel: RetrievalChannel,
  capabilities: QueryPlannerCapabilities,
): boolean {
  switch (channel) {
    case "exact":
    case "lexical":
      return true;
    case "vector":
      return capabilities.vectorAvailable;
    case "graph":
      return capabilities.graphConsistent;
    case "raw":
      return capabilities.rawAllowed;
    case "code":
      return capabilities.codeAdapterAvailable;
    case "context-pack":
      return capabilities.contextPackAvailable;
  }
}
export async function activeCommunityIndexAvailable(
  db: Postgres,
  spaceId: string,
  indexRows: readonly IndexRevisionRow[],
): Promise<boolean> {
  const expected = indexRows
    .map((row) => ({
      vaultId: String(row.vault_id ?? ""),
      corpusRevision: String(row.corpus_revision ?? ""),
      graphRevision: String(row.graph_revision ?? ""),
    }))
    .filter(
      (row) =>
        row.vaultId &&
        row.corpusRevision &&
        row.graphRevision &&
        row.corpusRevision === row.graphRevision,
    );
  if (expected.length !== indexRows.length || expected.length === 0) {
    return false;
  }
  try {
    const active = await db.pool.query<{
      vault_id: string;
      graph_revision: string;
    }>(
      `
      select vault_id,graph_revision
        from community_index_revisions
       where space_id=$1 and vault_id=any($2::uuid[])
         and status='ACTIVE' and stale=false
      `,
      [spaceId, expected.map((row) => row.vaultId)],
    );
    const byVault = new Map(
      active.rows.map((row) => [
        String(row.vault_id),
        String(row.graph_revision),
      ]),
    );
    return expected.every(
      (row) => byVault.get(row.vaultId) === row.graphRevision,
    );
  } catch {
    return false;
  }
}
/**
 * True when a vault has an active vector generation but the deployment turned
 * the vector channel off (AKP_VECTOR_ENABLED is not "true"): retrieval then
 * runs without semantic matching, which a response must say rather than hide.
 */
export async function vectorChannelDisabledByConfiguration(
  db: Postgres,
  spaceId: string,
  vaultIds: readonly string[],
): Promise<boolean> {
  if (process.env.AKP_VECTOR_ENABLED === "true") return false;
  const generations = await db.pool.query(
    `select 1 from embedding_generations
      where space_id=$1 and vault_id=any($2::uuid[]) and status='ACTIVE'
      limit 1`,
    [spaceId, vaultIds],
  );
  return (generations.rowCount ?? 0) > 0;
}

export async function activeVectorProviderAvailable(
  db: Postgres,
  spaceId: string,
  vaultIds: readonly string[],
): Promise<boolean> {
  if (process.env.AKP_VECTOR_ENABLED !== "true") return false;
  try {
    const generations = await db.pool.query<ActiveEmbeddingGenerationRow>(
      `
      select distinct on (g.vault_id)
             g.id,g.space_id,g.vault_id,g.corpus_revision,g.provider,g.model,
             g.model_revision,g.dimensions,g.normalization,g.input_strategy,
             g.configuration_version,g.runtime,g.configuration_hash
        from embedding_generations g
        join vault_index_revisions i
          on i.space_id=g.space_id and i.vault_id=g.vault_id
         and i.vector_revision=g.corpus_revision
       where g.space_id=$1 and g.vault_id=any($2::uuid[])
         and g.status='ACTIVE'
       order by g.vault_id,g.activated_at desc nulls last,g.created_at desc
      `,
      [spaceId, vaultIds],
    );
    return generations.rows.some((row) => {
      try {
        createEmbeddingProviderForGeneration(activeDescriptor(row));
        return true;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}
export function channelsConsistentWithIndex(
  requested: Iterable<RetrievalChannel>,
  index: Record<string, unknown> | undefined,
  vectorAllowed: boolean,
): { channels: RetrievalChannel[]; warnings: string[] } {
  const channels = new Set(requested);
  const warnings: string[] = [];
  const corpus = index?.corpus_revision ? String(index.corpus_revision) : null;
  const derived: Array<[RetrievalChannel, string]> = [
    ["lexical", "lexical_revision"],
    ["graph", "graph_revision"],
    ["context-pack", "context_pack_revision"],
    ["vector", "vector_revision"],
  ];
  for (const [channel, field] of derived) {
    if (!channels.has(channel)) continue;
    const revision = index?.[field] ? String(index[field]) : null;
    if (channel === "vector" && corpus && revision && revision !== corpus) {
      warnings.push("INDEX_REVISION_STALE:vector");
      continue;
    }
    if (!corpus || !revision || revision !== corpus) {
      channels.delete(channel);
      warnings.push(`INDEX_REVISION_MISMATCH:${channel}`);
    }
  }
  if (channels.has("vector") && !vectorAllowed) {
    channels.delete("vector");
    warnings.push("VECTOR_DISABLED");
  }
  return { channels: [...channels], warnings };
}
/**
 * Reconcile planned channels with the channels that actually executed.
 *
 * A federated vector request may have a usable generation in only a subset of
 * its vaults. Vector remains effective when at least one vault completed the
 * query; it is removed only when no vault completed it.
 */

export function effectiveRetrievalChannels(
  channelState: ReturnType<typeof channelsConsistentWithIndex>,
  retrievalWarnings: readonly string[],
  availableChannels: ReadonlySet<RetrievalChannel>,
): { channels: RetrievalChannel[]; warnings: string[] } {
  const channels = new Set(channelState.channels);
  for (const channel of ["vector", "graph"] as const) {
    if (channels.has(channel) && !availableChannels.has(channel)) {
      channels.delete(channel);
    }
  }
  return {
    channels: [...channels],
    warnings: [...new Set([...channelState.warnings, ...retrievalWarnings])],
  };
}
