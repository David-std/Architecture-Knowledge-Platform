import {
  toPgVector,
  type ActiveEmbeddingGenerationDescriptor,
} from "@akp/retrieval";
import {
  readActiveEmbeddingGenerations,
  searchVectorKnowledgeUnits,
} from "@akp/postgres";
import {
  capUnitsPerDocument,
  mergeVectorRows,
  type VectorSearchRow,
} from "./channel-rows.js";
import type { ChannelContext, UnitChannelBounds } from "./channel-context.js";
import { activeDescriptor } from "./index-readiness.js";
import { queryEmbeddingsFor } from "./query-embeddings.js";
import { voicesOf, type AssistedRetrievalQuery } from "./query-variants.js";
import { observedRetrieval, recordRetrievalCandidates } from "./telemetry.js";
import { vectorTruthRef, type RetrievalTruthGuard } from "./truth-guard.js";

/**
 * The vector channel: every active embedding generation of the scoped vaults,
 * queried with the original query and its variants, then truth-filtered.
 */
export async function collectVectorRows(
  context: ChannelContext,
  assistedQueries: readonly AssistedRetrievalQuery[],
  bounds: UnitChannelBounds,
  truth: RetrievalTruthGuard,
) {
  const { db, channels, retrievalScope, internalCandidateLimit, vaultIds } =
    context;
  const { spaceId } = context;
  const options = context.options;
  const { unitChannelFetchLimit, maxUnitsPerDocument } = bounds;
  const vector = { rows: [] as VectorSearchRow[] };
  const vectorGenerationById = new Map<
    string,
    ActiveEmbeddingGenerationDescriptor
  >();
  if (
    (process.env.AKP_VECTOR_ENABLED === "true" ||
      options.allowVectorForBenchmark) &&
    channels.has("vector")
  ) {
    const generations = await readActiveEmbeddingGenerations(db, {
      spaceId,
      vaultIds,
      includeReady: Boolean(options.allowVectorForBenchmark),
    });
    const generationVaults = new Set(
      generations.map((row) => String(row.vault_id)),
    );
    for (const vaultId of vaultIds) {
      if (!generationVaults.has(vaultId)) {
        options.warningSink?.push(`VECTOR_GENERATION_UNAVAILABLE:${vaultId}`);
      }
    }
    const embeddingService =
      options.queryEmbeddingService ?? queryEmbeddingsFor(db);
    for (const generationRow of generations) {
      const generation = activeDescriptor(generationRow);
      vectorGenerationById.set(generation.generationId, generation);
      if (
        !Number.isSafeInteger(generation.dimensions) ||
        generation.dimensions < 1 ||
        generation.dimensions > 2000
      ) {
        throw new Error("EMBEDDING_GENERATION_DIMENSIONS_INVALID");
      }
      const dimensions = generation.dimensions;
      for (const assisted of assistedQueries) {
        let queryVector: number[];
        try {
          queryVector = await embeddingService.embedQuery(
            assisted.query,
            generation,
          );
        } catch {
          options.warningSink?.push(
            `VECTOR_PROVIDER_UNAVAILABLE:${generation.vaultId}`,
          );
          continue;
        }
        try {
          const result = await observedRetrieval("vector", () =>
            searchVectorKnowledgeUnits(db, retrievalScope, {
              generationId: generation.generationId,
              vaultId: generation.vaultId,
              dimensions,
              queryVector: toPgVector(queryVector),
              limit: unitChannelFetchLimit,
            }),
          );
          options.availableChannelSink?.add("vector");
          vector.rows.push(
            ...capUnitsPerDocument(
              result,
              maxUnitsPerDocument,
              internalCandidateLimit,
            ).map((row) =>
              assisted.variant
                ? {
                    ...row,
                    query_variant_kind: assisted.variant.kind,
                    query_variant_ordinal: assisted.variant.ordinal,
                    ...(assisted.trace
                      ? { query_transform_trace: assisted.trace }
                      : {}),
                  }
                : row,
            ),
          );
        } catch {
          options.warningSink?.push(
            `VECTOR_QUERY_UNAVAILABLE:${generation.vaultId}`,
          );
        }
      }
    }
    vector.rows.splice(
      0,
      vector.rows.length,
      ...mergeVectorRows(vector.rows, voicesOf(assistedQueries)).slice(
        0,
        internalCandidateLimit,
      ),
    );
  }

  if (vector.rows.length > 0) {
    vector.rows.splice(
      0,
      vector.rows.length,
      ...(await truth.filterDerived(vector.rows, {
        derivedStoreKind: "VECTOR",
        ref: vectorTruthRef,
        warningKind: "VECTOR",
        warningId: (row) => row.unit_id,
        telemetryChannel: "vector",
      })),
    );
  }
  recordRetrievalCandidates("vector", vector.rows.length);
  return { rows: vector.rows, generationById: vectorGenerationById };
}
