import {
  QueryEmbeddingService,
  type QueryPlan,
  type QueryPlannerCapabilities,
  ActiveEmbeddingGenerationDescriptor,
  createEmbeddingProviderForGeneration,
  madeByService,
  planQuery,
  type PassageReader,
  type QueryTransformerPort,
  loadKnownLanguages,
} from "@akp/retrieval";
import {
  hasActiveEmbeddingGeneration,
  readCurrentActiveEmbeddingGenerations,
  readDistinctActiveEmbeddingConfigurations,
  readSearchableVaults,
  type ActiveEmbeddingGenerationRow,
  type Postgres,
} from "@akp/postgres";
import type { RetrievalExecutionOptions } from "./retrieval-options.js";
import type {
  ContextRevisionSet,
  SearchRequest as SearchInput,
} from "@akp/contracts";
import { createHash } from "crypto";
import { languagesOf, vocabularyOf } from "./search-words.js";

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
/** The rest of the bases are read when somebody searches them. */
const MOST_VAULTS_READ = 20;

async function readVocabularies(
  db: Postgres,
  errors: string[],
): Promise<number> {
  let read = 0;
  try {
    for (const vaultId of await readSearchableVaults(db, MOST_VAULTS_READ)) {
      await vocabularyOf(db, [vaultId]);
      read += 1;
    }
  } catch (error) {
    errors.push(
      `vocabulary:${error instanceof Error ? error.message : "unknown"}`,
    );
  }
  return read;
}

/**
 * Loads the query embedding model of every active vector generation, plus an
 * optional cross-encoder, and reads the words of the bases indexed last, so
 * the first request does not pay for it. Uses the process-wide provider cache
 * and words that Search itself uses. Errors are reported, never thrown: a
 * missing model only means a cold first request.
 */
export async function warmUpRetrievalModels(
  db: Postgres,
  options: {
    embeddings?: boolean;
    crossEncoder?: { load?: () => Promise<void> };
    passageReader?: PassageReader;
    translator?: QueryTransformerPort;
  } = {},
): Promise<{
  vocabularies: number;
  embeddingConfigurations: number;
  crossEncoder: boolean;
  errors: string[];
}> {
  const errors: string[] = [];
  // While the models load: one waits for the disk and the others do not.
  const reading = readVocabularies(db, errors);
  let embeddingConfigurations = 0;
  if (options.embeddings !== false)
    try {
      const generations = await readDistinctActiveEmbeddingConfigurations(db);
      const service = new QueryEmbeddingService();
      for (const row of generations) {
        // There is nothing to load, and asking would be paid for.
        if (madeByService(activeDescriptor(row))) continue;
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
  // It comes with the model that was loaded above.
  await loadKnownLanguages();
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
  if (options.passageReader)
    try {
      await options.passageReader.read("warm-up", ["warm-up"]);
    } catch (error) {
      errors.push(
        `passage-reader:${error instanceof Error ? error.message : "unknown"}`,
      );
    }
  const vocabularies = await reading;
  if (options.translator)
    try {
      // The way that will be asked for: into the language of the documents.
      const [last] = await readSearchableVaults(db, 1);
      const languages = last ? await languagesOf(db, [last]) : [];
      if (languages.length === 1)
        await options.translator.transform({
          originalQuery:
            languages[0] === "en"
              ? "¿Cuándo vence el plazo?"
              : "When does the period end?",
          languages,
        });
    } catch (error) {
      errors.push(
        `translator:${error instanceof Error ? error.message : "unknown"}`,
      );
    }
  return {
    vocabularies,
    embeddingConfigurations,
    crossEncoder,
    errors,
  };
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
    rawAllowed: boolean;
    codeAdapterAvailable: boolean;
  },
): QueryPlannerCapabilities {
  return {
    vectorAvailable:
      policy.vectorProviderAvailable &&
      revisionIsCurrent(index, "vector_revision"),
    graphConsistent: revisionIsCurrent(index, "graph_revision"),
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
  return hasActiveEmbeddingGeneration(db, { spaceId, vaultIds });
}

export async function activeVectorProviderAvailable(
  db: Postgres,
  spaceId: string,
  vaultIds: readonly string[],
): Promise<boolean> {
  if (process.env.AKP_VECTOR_ENABLED !== "true") return false;
  try {
    const generations = await readCurrentActiveEmbeddingGenerations(db, {
      spaceId,
      vaultIds,
    });
    return generations.some((row) => {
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
/** What a search did as asked, or found out; no part of it was missing. */
const OUTCOME_NOTICES = new Set([
  "AGENT_TRUST_FLOOR_APPLIED",
  "ANSWERABILITY_GATE_REJECTED",
  "ENTITY_GRAPH_NO_LINKED_ENTITY",
  "FLAGGED_SOURCES_EXCLUDED",
]);

/** Whether a warning says that part of the search could not take part. */
export function warnsOfPartialSearch(warning: string): boolean {
  return !OUTCOME_NOTICES.has(warning.split(":", 1)[0]!);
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
