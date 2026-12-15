import { describe, expect, it } from "vitest";
import {
  createEmbeddingProviderForGeneration,
  createOllamaEmbeddingProvider,
} from "../src/embedding-provider-registry.js";

const choice = {
  model: "bge-m3:latest",
  modelDigest: "a".repeat(64),
  baseUrl: "http://127.0.0.1:11439",
  dimensions: 1024,
};

describe("a knowledge base's own embedding model", () => {
  it("records model, digest and endpoint in the index it builds", () => {
    const provider = createOllamaEmbeddingProvider(choice, {});
    expect(provider.descriptor).toMatchObject({
      provider: "openai-compatible-http",
      model: "bge-m3:latest",
      modelRevision: "a".repeat(64),
      dimensions: 1024,
      normalization: "l2",
      configurationVersion: "ollama-local-v1@http://127.0.0.1:11439",
    });
  });

  it("is queried with the same model and endpoint, without deployment settings", () => {
    const built = createOllamaEmbeddingProvider(choice, {});
    const resolved = createEmbeddingProviderForGeneration(
      {
        ...built.descriptor,
        generationId: "g",
        spaceId: "s",
        vaultId: "v",
        corpusRevision: "c",
      },
      {},
    );
    expect(resolved.descriptor.configurationHash).toBe(
      built.descriptor.configurationHash,
    );
  });

  it("never reaches a non-loopback endpoint", () => {
    expect(() =>
      createOllamaEmbeddingProvider(
        { ...choice, baseUrl: "http://10.0.0.5:11434" },
        {},
      ),
    ).toThrow(/loopback/u);
  });
});
