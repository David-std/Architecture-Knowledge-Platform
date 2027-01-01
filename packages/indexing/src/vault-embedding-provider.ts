import { VaultEmbeddingModel, searchServiceAllowed } from "@akp/contracts";
import { callVaultService, type Postgres } from "@akp/postgres";
import {
  createConfiguredEmbeddingProvider,
  createIncludedEmbeddingProvider,
  createOllamaEmbeddingProvider,
  serviceEmbeddingProvider,
  type EmbeddingProvider,
} from "@akp/retrieval";

/**
 * The embedding provider a knowledge base indexes with: its own choice in
 * its retrieval settings, else the deployment's configured provider (null
 * when none is configured). Every index build reads it through here.
 */
export async function vaultEmbeddingProvider(
  db: Postgres,
  vaultId: string,
): Promise<EmbeddingProvider | null> {
  const stored = await db.pool.query<{ space_id: string; embedding: unknown }>(
    "select space_id,retrieval_config->'settings'->'embedding' embedding from vaults where id=$1",
    [vaultId],
  );
  const choice = VaultEmbeddingModel.safeParse(stored.rows[0]?.embedding);
  if (choice.success && choice.data.providerKind === "INCLUDED")
    return createIncludedEmbeddingProvider(choice.data.model);
  if (choice.success && choice.data.providerKind === "OLLAMA_LOCAL")
    return createOllamaEmbeddingProvider(choice.data);
  if (choice.success && choice.data.providerKind === "OPENAI_COMPATIBLE") {
    const use = {
      spaceId: stored.rows[0]!.space_id,
      vaultId,
      task: "EMBEDDING" as const,
      baseUrl: choice.data.baseUrl,
      model: choice.data.model,
      addressAllowed: searchServiceAllowed(
        "EMBEDDING",
        choice.data.baseUrl,
        process.env.AKP_EVIDENCE_READER_ALLOWED_ENDPOINTS,
      ),
    };
    return serviceEmbeddingProvider(choice.data, (work) =>
      callVaultService(db, use, work),
    );
  }
  return createConfiguredEmbeddingProvider();
}
