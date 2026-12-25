import { describe, expect, it } from "vitest";
import type { EmbeddingProvider } from "../src/embeddings.js";
import {
  EmbeddingProviderUnavailableError,
  cachedEmbeddingProviderResolver,
  QueryEmbeddingService,
  withEmbeddingPassageContext,
  assertEmbeddingDescriptorCompatible,
  createConfiguredEmbeddingProvider,
  createEmbeddingProviderForGeneration,
  serializeEmbeddingRuntime,
  type ActiveEmbeddingGenerationDescriptor,
} from "../src/embedding-provider-registry.js";

const generation: ActiveEmbeddingGenerationDescriptor = {
  generationId: "generation-1",
  spaceId: "space-1",
  vaultId: "vault-1",
  corpusRevision: "corpus-1",
  provider: "test-semantic",
  model: "multilingual-test",
  modelRevision: "revision-1",
  dimensions: 3,
  normalization: "l2",
  inputStrategy: "e5-query-passage-prefix-v1",
  configurationVersion: "configuration-1",
  runtime: { backend: "test", version: 1 },
};

describe("embedding provider registry", () => {
  it("has no implicit production provider and protects the deterministic fixture", () => {
    expect(createConfiguredEmbeddingProvider({})).toBeNull();
    expect(() =>
      createConfiguredEmbeddingProvider({
        AKP_EMBEDDING_PROVIDER: "deterministic-test",
        NODE_ENV: "production",
      }),
    ).toThrow(EmbeddingProviderUnavailableError);
    expect(() =>
      createConfiguredEmbeddingProvider({
        AKP_EMBEDDING_PROVIDER: "deterministic-test",
        AKP_ALLOW_DETERMINISTIC_EMBEDDINGS: "true",
        NODE_ENV: "production",
      }),
    ).toThrow(EmbeddingProviderUnavailableError);
    expect(
      createConfiguredEmbeddingProvider({
        AKP_EMBEDDING_PROVIDER: "deterministic-test",
        NODE_ENV: "test",
      })?.descriptor.provider,
    ).toBe("local-deterministic");
    expect(() =>
      createEmbeddingProviderForGeneration(
        {
          ...generation,
          provider: "local-deterministic",
          model: "hash-projection",
          modelRevision: "sha256-v1",
          dimensions: 64,
          normalization: "l2",
          inputStrategy: "deterministic-token-hash-v1",
          configurationVersion: "deterministic-embedding-v1",
          runtime: "node:crypto/sha256",
        },
        {
          NODE_ENV: "production",
          AKP_ALLOW_DETERMINISTIC_EMBEDDINGS: "true",
        },
      ),
    ).toThrow(EmbeddingProviderUnavailableError);
  });

  it("requires an explicit contextual recipe and resolves it from the active generation", async () => {
    const plain = createConfiguredEmbeddingProvider({
      AKP_EMBEDDING_PROVIDER: "deterministic-test",
      NODE_ENV: "test",
    })!;
    const contextual = createConfiguredEmbeddingProvider({
      AKP_EMBEDDING_PROVIDER: "deterministic-test",
      AKP_EMBEDDING_PASSAGE_CONTEXT: "title-heading-v1",
      NODE_ENV: "test",
    })!;
    expect(contextual.descriptor.inputStrategy).toBe(
      `${plain.descriptor.inputStrategy}+title-heading-v1`,
    );
    expect(contextual.descriptor.configurationHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(withEmbeddingPassageContext(contextual, "title-heading-v1")).toBe(
      contextual,
    );
    expect(() =>
      assertEmbeddingDescriptorCompatible(
        contextual.descriptor,
        plain.descriptor,
      ),
    ).toThrow(/inputStrategy/);
    const current = { ...generation, ...contextual.descriptor };
    const resolved = createEmbeddingProviderForGeneration(current, {
      NODE_ENV: "test",
      AKP_EMBEDDING_PASSAGE_CONTEXT: "body-v1",
    });
    expect(resolved.descriptor).toEqual(contextual.descriptor);
    // Metadata assembly changes passages, never query role/prefix or query bytes.
    await expect(resolved.embed(["inspection"], "query")).resolves.toEqual(
      await plain.embed(["inspection"], "query"),
    );
    expect(() =>
      createConfiguredEmbeddingProvider({
        AKP_EMBEDDING_PROVIDER: "local-multilingual-e5",
        AKP_EMBEDDING_PASSAGE_CONTEXT: "unknown",
      }),
    ).toThrow(/PASSAGE_CONTEXT/);
  });

  it("resolves the document-context recipe as its own generation", () => {
    const env = {
      AKP_EMBEDDING_PROVIDER: "deterministic-test",
      NODE_ENV: "test",
    };
    const titleHeading = createConfiguredEmbeddingProvider({
      ...env,
      AKP_EMBEDDING_PASSAGE_CONTEXT: "title-heading-v1",
    })!;
    const documentContext = createConfiguredEmbeddingProvider({
      ...env,
      AKP_EMBEDDING_PASSAGE_CONTEXT: "document-context-v1",
    })!;
    expect(documentContext.descriptor.inputStrategy).toBe(
      "deterministic-token-hash-v1+document-context-v1",
    );
    expect(documentContext.descriptor.configurationHash).not.toBe(
      titleHeading.descriptor.configurationHash,
    );
    expect(() =>
      withEmbeddingPassageContext(titleHeading, "document-context-v1"),
    ).toThrow(EmbeddingProviderUnavailableError);
    const resolved = createEmbeddingProviderForGeneration(
      { ...generation, ...documentContext.descriptor },
      { NODE_ENV: "test" },
    );
    expect(resolved.descriptor).toEqual(documentContext.descriptor);
  });

  it("compares runtime objects canonically and rejects incompatible generations", () => {
    expect(() =>
      assertEmbeddingDescriptorCompatible(generation, {
        ...generation,
        runtime: { version: 1, backend: "test" },
      }),
    ).not.toThrow();
    expect(() =>
      assertEmbeddingDescriptorCompatible(generation, {
        ...generation,
        modelRevision: "revision-2",
      }),
    ).toThrow(/modelRevision/);
  });

  it("redacts credential-shaped values from structured and string runtimes", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature";
    const serialized = serializeEmbeddingRuntime({
      backend: "http",
      authorization: "Bearer top-secret",
      endpoint: "https://user:password@example.test/v1",
      note: `token=opaque-token ${jwt}`,
    });
    const stringRuntime = serializeEmbeddingRuntime(
      "http authorization=opaque password=hunter2",
    );

    expect(serialized).not.toContain("top-secret");
    expect(serialized).not.toContain("password@example");
    expect(serialized).not.toContain("opaque-token");
    expect(serialized).not.toContain(jwt);
    expect(stringRuntime).not.toContain("opaque");
    expect(stringRuntime).not.toContain("hunter2");
  });

  it("uses the query role and validates the active generation dimension", async () => {
    const calls: unknown[] = [];
    const provider: EmbeddingProvider = {
      descriptor: generation,
      embed: async (_texts, request) => {
        calls.push(request);
        return [[1, 0, 0]];
      },
    };
    const service = new QueryEmbeddingService(async () => provider);
    await expect(service.embedQuery("consulta", generation)).resolves.toEqual([
      1, 0, 0,
    ]);
    expect(calls).toEqual([{ role: "query" }]);

    const wrongDimension: EmbeddingProvider = {
      descriptor: generation,
      embed: async () => [[0.1, 0.2]],
    };
    await expect(
      new QueryEmbeddingService(async () => wrongDimension).embedQuery(
        "consulta",
        generation,
      ),
    ).rejects.toThrow("EMBEDDING_QUERY_DIMENSION_MISMATCH");

    const wrongNormalization: EmbeddingProvider = {
      descriptor: generation,
      embed: async () => [[3, 4, 0]],
    };
    await expect(
      new QueryEmbeddingService(async () => wrongNormalization).embedQuery(
        "consulta",
        generation,
      ),
    ).rejects.toThrow("EMBEDDING_QUERY_NORMALIZATION_MISMATCH");
  });

  it("loads one provider per embedding configuration, not per query or revision", async () => {
    let created = 0;
    let failNext = false;
    const resolver = cachedEmbeddingProviderResolver(async (descriptor) => {
      if (failNext) {
        failNext = false;
        throw new Error("load failed");
      }
      created += 1;
      return {
        descriptor,
        embed: async () => [[1, 0, 0]],
      } satisfies EmbeddingProvider;
    }, 2);
    const service = new QueryEmbeddingService(resolver);
    await service.embedQuery("uno", generation);
    await service.embedQuery("dos", {
      ...generation,
      generationId: "another-generation",
      corpusRevision: "another-revision",
    });
    expect(created).toBe(1);
    const otherModel = { ...generation, modelRevision: "other-revision" };
    failNext = true;
    await expect(resolver(otherModel)).rejects.toThrow("load failed");
    await resolver(otherModel);
    expect(created).toBe(2);
    await resolver({ ...generation, model: "third-model" });
    expect(created).toBe(3);
    // Least recently used configuration was dropped beyond two entries.
    await resolver(generation);
    expect(created).toBe(4);
  });
});
