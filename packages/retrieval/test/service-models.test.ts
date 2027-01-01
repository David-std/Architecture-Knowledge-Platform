/** Hosted models of the search, against a server that keeps what it is sent. */
import type { SearchHit } from "@akp/contracts";
import { describe, expect, it } from "vitest";
import { rerankBoundedHitsWithCrossEncoder } from "../src/bounded-cross-encoder-rerank.js";
import { createEmbeddingProviderForGeneration } from "../src/embedding-provider-registry.js";
import {
  serviceEmbeddingProvider,
  trySearchEmbedding,
} from "../src/service-embedding.js";
import { serviceReranker } from "../src/service-reranker.js";

const KEY = "a-key-that-nobody-else-sees";
const withKey = <T>(work: (apiKey: string) => Promise<T>) => work(KEY);

function server(answer: (body: any) => unknown, status = 200) {
  const sent: Array<{ url: string; init: RequestInit; body: any }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push({ url, init, body });
    return new Response(JSON.stringify(answer(body)), { status });
  }) as unknown as typeof fetch;
  return { sent, fetch: fetchImpl };
}

const vectors = (size: number) => (body: { input: string[] }) => ({
  // Another name for the same model, as some services say.
  model: "as-it-is-called-there",
  data: body.input
    .map((_, index) => ({
      index,
      embedding: Array.from({ length: size }, (_, at) =>
        at === index ? 3 : 0,
      ),
    }))
    .reverse(),
});

describe("vectors of a hosted service", () => {
  it("asks each service in its way and brings the vectors to length one", async () => {
    for (const [baseUrl, model, query, passage] of [
      [
        "https://api.voyageai.com/v1",
        "voyage-4-large",
        { input_type: "query", output_dimension: 8, input: ["who?"] },
        { input_type: "document", output_dimension: 8, input: ["a text"] },
      ],
      [
        "https://api.jina.ai/v1",
        "jina-embeddings-v5-text-small",
        { task: "retrieval.query", dimensions: 8 },
        { task: "retrieval.passage", dimensions: 8 },
      ],
      [
        "https://generativelanguage.googleapis.com/v1beta/openai",
        "gemini-embedding-2",
        { dimensions: 8, input: ["task: search result | query: who?"] },
        { dimensions: 8, input: ["title: none | text: a text"] },
      ],
      [
        "https://api.mistral.ai/v1",
        "mistral-embed",
        { model: "mistral-embed", input: ["who?"] },
        { input: ["a text"] },
      ],
    ] as const) {
      const { sent, fetch } = server(vectors(8));
      const provider = serviceEmbeddingProvider(
        { baseUrl, model, dimensions: 8 },
        withKey,
        { fetch },
      );
      const [vector] = await provider.embed(["who?"], "query");
      expect(vector).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
      await provider.embed(["a text"], "passage");
      expect(sent.map(({ url }) => url)).toEqual([
        `${baseUrl}/embeddings`,
        `${baseUrl}/embeddings`,
      ]);
      expect(sent[0]!.body).toMatchObject(query);
      expect(sent[1]!.body).toMatchObject(passage);
      expect(sent[0]!.init).toMatchObject({
        redirect: "error",
        headers: { authorization: `Bearer ${KEY}` },
      });
      expect(JSON.stringify(provider.descriptor)).not.toContain(KEY);
    }
  });

  it("counts each request, and none is too large", async () => {
    let calls = 0;
    const { sent, fetch } = server(vectors(80));
    await serviceEmbeddingProvider(
      { baseUrl: "https://api.mistral.ai/v1", model: "m", dimensions: 80 },
      (work) => {
        calls += 1;
        return work(KEY);
      },
      { fetch },
    ).embed([...Array(70).fill("short"), "x".repeat(20_000)], "passage");
    expect(sent.map(({ body }) => body.input.length)).toEqual([64, 7]);
    expect(sent[1]!.body.input.at(-1)).toHaveLength(8_000);
    expect(calls).toBe(2);
  });

  it("asks a question to the model of the index, and only with a key", async () => {
    const built = serviceEmbeddingProvider(
      {
        baseUrl: "https://api.voyageai.com/v1/",
        model: "voyage-4",
        dimensions: 4,
      },
      withKey,
    ).descriptor;
    const generation = {
      ...built,
      generationId: "g",
      spaceId: "s",
      vaultId: "v",
      corpusRevision: "c",
    };
    const provider = createEmbeddingProviderForGeneration(generation, {});
    expect(provider.descriptor.configurationHash).toBe(built.configurationHash);
    await expect(provider.embed(["who?"], "query")).rejects.toThrow(/key/u);
    // Another service with a model of the same name is another index.
    expect(() =>
      createEmbeddingProviderForGeneration(
        { ...generation, configurationVersion: "service-v1@https://x.test/v1" },
        {},
      ),
    ).toThrow(/configurationHash/u);
  });

  it("finds out the size of the vectors and says what went wrong, not the key", async () => {
    const at = (baseUrl: string, fetchImpl: typeof fetch) =>
      trySearchEmbedding({ baseUrl, model: "m" }, KEY, { fetch: fetchImpl });
    const mistral = "https://api.mistral.ai/v1";
    expect(await at(mistral, server(vectors(1536)).fetch)).toBe(1536);
    await expect(at(mistral, server(vectors(3072)).fetch)).rejects.toThrow(
      "EMBEDDING_MODEL_DIMENSIONS_MISMATCH",
    );
    // It was asked for a size and gave another.
    await expect(
      at("https://api.openai.com/v1", server(vectors(1536)).fetch),
    ).rejects.toThrow("EMBEDDING_MODEL_DIMENSIONS_MISMATCH");
    const refused = await at(
      mistral,
      server(() => ({ message: `unknown key ${KEY}` }), 401).fetch,
    ).catch((error: Error) => error);
    expect(refused).toMatchObject({ message: "MODEL_PROVIDER_401" });
    // One vector for all the texts, as a model that joins them would give.
    await expect(
      at(mistral, server(() => vectors(8)({ input: ["one"] })).fetch),
    ).rejects.toThrow("MODEL_ANSWER_NOT_VALID");
  });
});

describe("order by a hosted service", () => {
  const order = [0.2, -4, 7.5];
  const rows = order.map((relevance_score, index) => ({
    index,
    relevance_score,
  }));

  it("speaks the three formats", async () => {
    for (const [baseUrl, format, answer, request] of [
      [
        "https://api.cohere.com/v2",
        undefined,
        { results: [...rows].reverse() },
        { model: "m", query: "q", documents: ["a", "b", "c"], top_n: 3 },
      ],
      [
        "https://api.voyageai.com/v1",
        undefined,
        { object: "list", data: rows },
        { model: "m", query: "q", documents: ["a", "b", "c"], top_k: 3 },
      ],
      [
        "https://own.example.test",
        "TEI",
        rows.map(({ index, relevance_score: score }) => ({ index, score })),
        { query: "q", texts: ["a", "b", "c"], truncate: true },
      ],
    ] as const) {
      const { sent, fetch } = server(() => answer);
      const reranker = serviceReranker(
        { baseUrl, model: "m", ...(format ? { format } : {}) },
        withKey,
        { fetch },
      );
      expect(await reranker.scoreMany("q", ["a", "b", "c"])).toEqual(order);
      expect(sent[0]!.url).toBe(`${baseUrl}/rerank`);
      expect(sent[0]!.body).toEqual(request);
      expect(sent[0]!.init).toMatchObject({ redirect: "error" });
    }
  });

  it("takes no answer that lacks, repeats or invents a passage", async () => {
    for (const results of [
      rows.slice(1),
      [rows[0], rows[0], rows[1]],
      [...rows.slice(1), { index: 9, relevance_score: 1 }],
      [...rows.slice(1), { index: 0, relevance_score: "high" }],
      undefined,
    ])
      await expect(
        serviceReranker(
          { baseUrl: "https://api.cohere.com/v2", model: "m" },
          withKey,
          { fetch: server(() => ({ results })).fetch },
        ).scoreMany("q", ["a", "b", "c"]),
      ).rejects.toThrow("MODEL_ANSWER_NOT_VALID");
  });

  const hit = (id: string): SearchHit =>
    ({
      documentId: `document-${id}`,
      unitId: `unit-${id}`,
      title: "Notes",
      excerpt: `passage ${id}`,
      score: 1,
      reasons: [],
      warnings: [],
    }) as unknown as SearchHit;

  it("does not send what may not leave, which keeps its place", async () => {
    const { sent, fetch } = server(() => ({
      results: [
        { index: 0, relevance_score: 1 },
        { index: 1, relevance_score: 9 },
      ],
    }));
    const reranker = serviceReranker(
      { baseUrl: "https://api.cohere.com/v2", model: "m" },
      withKey,
      { fetch, mayRead: async () => new Set(["document-a", "document-c"]) },
    );
    const { hits, warning } = await rerankBoundedHitsWithCrossEncoder(
      "which one answers?",
      ["a", "secret", "c"].map(hit),
      reranker,
      30,
      ["¿cuál responde?"],
    );
    expect(warning).toBeUndefined();
    expect(hits.map(({ unitId }) => unitId)).toEqual([
      "unit-c",
      "unit-secret",
      "unit-a",
    ]);
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toContain("secret");
    expect(hits[0]!.rerankTrace).toMatchObject({ reranker: "service:m" });
  });

  it("sends nothing when it is not known what may leave, and says so", async () => {
    const { sent, fetch } = server(() => ({ results: [] }));
    const { hits, warning } = await rerankBoundedHitsWithCrossEncoder(
      "q",
      ["a", "b"].map(hit),
      serviceReranker(
        { baseUrl: "https://api.cohere.com/v2", model: "m" },
        withKey,
        { fetch, mayRead: () => Promise.reject(new Error("no database")) },
      ),
    );
    expect(sent).toHaveLength(0);
    expect(warning).toBe("RERANKER_FALLBACK:PROVIDER_ERROR");
    expect(hits.map(({ unitId }) => unitId)).toEqual(["unit-a", "unit-b"]);
  });
});
