import { SERVICE_INDEX_PREFIX, searchServiceAllowed } from "@akp/contracts";
import { callVaultService, type Postgres } from "@akp/postgres";
import {
  QueryEmbeddingService,
  createEmbeddingProviderForGeneration,
  madeByService,
  sharedEmbeddingProviderResolver,
} from "@akp/retrieval";

/**
 * Turns a question into numbers with the model that made the index it is
 * looked up in. When that is a hosted service, with the key of the base.
 */
export const queryEmbeddingsFor = (db: Postgres): QueryEmbeddingService =>
  new QueryEmbeddingService((generation) => {
    if (!madeByService(generation))
      return sharedEmbeddingProviderResolver(generation);
    const { spaceId, vaultId, model } = generation;
    const baseUrl = generation.configurationVersion.slice(
      SERVICE_INDEX_PREFIX.length,
    );
    const use = {
      spaceId,
      vaultId,
      task: "EMBEDDING" as const,
      baseUrl,
      model,
      addressAllowed: searchServiceAllowed(
        "EMBEDDING",
        baseUrl,
        process.env.AKP_EVIDENCE_READER_ALLOWED_ENDPOINTS,
      ),
    };
    return createEmbeddingProviderForGeneration(
      generation,
      process.env,
      (work) => callVaultService(db, use, work),
    );
  });
