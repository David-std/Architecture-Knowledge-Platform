import { VaultEmbeddingModel } from "@akp/contracts";
import type { Postgres } from "@akp/postgres";
import {
  createConfiguredEmbeddingProvider,
  createIncludedEmbeddingProvider,
  createOllamaEmbeddingProvider,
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
  const stored = await db.pool.query<{ embedding: unknown }>(
    "select retrieval_config->'settings'->'embedding' embedding from vaults where id=$1",
    [vaultId],
  );
  const choice = VaultEmbeddingModel.safeParse(stored.rows[0]?.embedding);
  if (choice.success && choice.data.providerKind === "INCLUDED")
    return createIncludedEmbeddingProvider(choice.data.model);
  if (choice.success && choice.data.providerKind === "OLLAMA_LOCAL")
    return createOllamaEmbeddingProvider(choice.data);
  return createConfiguredEmbeddingProvider();
}
