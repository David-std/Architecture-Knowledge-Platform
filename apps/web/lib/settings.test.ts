import { describe, expect, it } from "vitest";
import {
  errorCode,
  isSuccessCode,
  modelRoleFromForm,
  resultMessage,
  retrievalSettingsFromForm,
} from "./settings";

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

describe("retrievalSettingsFromForm", () => {
  it("leaves every blank field to the deployment default", () => {
    expect(
      retrievalSettingsFromForm(
        form({ lexicalRanking: "", rerank: "", minimumTrust: "" }),
      ),
    ).toEqual({});
  });

  it("keeps only the values the administrator chose", () => {
    expect(
      retrievalSettingsFromForm(
        form({
          lexicalRanking: "ALL_TERMS",
          rerank: "on",
          rerankCandidates: "16",
          contextPassages: "6",
          minimumTrust: "HUMAN_REVIEWED",
          focusedRetry: "off",
        }),
      ),
    ).toEqual({
      lexicalRanking: "ALL_TERMS",
      rerank: { enabled: true, candidates: 16 },
      answer: {
        contextPassages: 6,
        minimumTrust: "HUMAN_REVIEWED",
        focusedRetry: false,
      },
    });
  });

  it("sets the agent floor and the hybrid balance, accepting a decimal comma", () => {
    expect(
      retrievalSettingsFromForm(
        form({
          agentMinimumTrust: "HUMAN_REVIEWED",
          agentFlaggedSources: "EXCLUDE",
          hybridFusion: "WEIGHTED_RRF",
          adaptiveAlpha: "on",
          weight_lexical: "2,5",
          weight_vector: "0.5",
          weight_exact: "",
          weight_graph: "abc",
        }),
      ),
    ).toEqual({
      agents: { minimumTrust: "HUMAN_REVIEWED", flaggedSources: "EXCLUDE" },
      hybrid: {
        fusion: "WEIGHTED_RRF",
        adaptiveAlpha: true,
        weights: { lexical: 2.5, vector: 0.5 },
      },
    });
  });

  it("turns the reranker off without needing a candidate count", () => {
    expect(retrievalSettingsFromForm(form({ rerank: "off" }))).toEqual({
      rerank: { enabled: false, candidates: 1 },
    });
  });
});

describe("modelRoleFromForm", () => {
  it("builds a pinned local model and accepts an Ollama-style digest", () => {
    expect(
      modelRoleFromForm(
        form({
          providerKind: "OLLAMA_LOCAL",
          model: "qwen2.5:7b",
          modelDigest: `sha256:${"a".repeat(64)}`,
          baseUrl: "http://127.0.0.1:11439",
          timeoutSeconds: "120",
        }),
      ),
    ).toEqual({
      providerKind: "OLLAMA_LOCAL",
      model: "qwen2.5:7b",
      modelDigest: "a".repeat(64),
      baseUrl: "http://127.0.0.1:11439",
      timeoutMs: 120000,
    });
  });

  it("names a credential variable for a hosted model, never a key", () => {
    const setting = modelRoleFromForm(
      form({ providerKind: "ANTHROPIC", model: "hosted-writer-1" }),
    );
    expect(setting).toEqual({
      providerKind: "ANTHROPIC",
      model: "hosted-writer-1",
      credentialEnv: "ANTHROPIC_API_KEY",
    });
  });
});

describe("result wording", () => {
  it("reads API codes out of failed requests", () => {
    expect(
      errorCode(new Error('AKP 400: {"code":"INVALID_MODEL_ROLE_SETTING"}')),
    ).toBe("INVALID_MODEL_ROLE_SETTING");
    expect(errorCode(new Error("network down"))).toBe("REQUEST_FAILED");
  });

  it("separates success from failure and explains unknown codes", () => {
    expect(isSuccessCode("MODEL_DIGEST_MATCHES")).toBe(true);
    expect(isSuccessCode("CREDENTIAL_MISSING")).toBe(false);
    expect(resultMessage("SOMETHING_NEW")).toContain("SOMETHING_NEW");
    expect(resultMessage(undefined)).toBeNull();
  });
});

describe("flagged source policy", () => {
  it("keeps the knowledge base choice and leaves blank to the default", () => {
    expect(
      retrievalSettingsFromForm(form({ flaggedSources: "EXCLUDE" })),
    ).toEqual({ answer: { flaggedSources: "EXCLUDE" } });
    expect(retrievalSettingsFromForm(form({ flaggedSources: "" }))).toEqual({});
  });
});

describe("embedding model choice", () => {
  const form = (entries: Record<string, string>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(entries)) data.set(key, value);
    return data;
  };
  it("reads a local Ollama model pinned by digest", () => {
    expect(
      retrievalSettingsFromForm(
        form({
          embeddingProvider: "OLLAMA_LOCAL",
          embeddingModel: "bge-m3:latest",
          embeddingDigest: "A".repeat(64),
          embeddingBaseUrl: "http://127.0.0.1:11439",
          embeddingDimensions: "1024",
        }),
      ).embedding,
    ).toEqual({
      providerKind: "OLLAMA_LOCAL",
      model: "bge-m3:latest",
      modelDigest: "a".repeat(64),
      baseUrl: "http://127.0.0.1:11439",
      dimensions: 1024,
    });
  });
  it("leaves the deployment model when none is chosen", () => {
    expect(retrievalSettingsFromForm(form({})).embedding).toBeUndefined();
  });
});
