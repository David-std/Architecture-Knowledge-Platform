import { describe, expect, it } from "vitest";
import {
  PROFILE_IDS,
  RAG_PROFILES,
  activeProfile,
  applyProfile,
  INCLUDED_MODELS,
  draftFromSettings,
  recommendedModel,
  dropped,
  movementLabel,
  movements,
  settingsFromDraft,
  type TestHit,
} from "./rag-settings";
import type { RetrievalCapabilities, RetrievalSettings } from "./settings";

const capabilities = (
  deployment: Partial<RetrievalCapabilities["deployment"]> = {},
): RetrievalCapabilities => ({
  rerankAvailable: false,
  maxRerankCandidates: 32,
  deploymentLexicalRanking: "BM25",
  deploymentRerankCandidates: null,
  deploymentHybrid: {
    fusion: "WEIGHTED_RRF",
    weights: { exact: 3, lexical: 1.5, vector: 1 },
  },
  deployment: {
    vectorSearch: true,
    embedding: { provider: "local", model: "e5", dimensions: 384 },
    queryTransform: null,
    reader: null,
    admissionMode: "DETERMINISTIC",
    answer: { enabled: true, expandedDocuments: 1, contextChars: 16000 },
    visualPages: false,
    entityGraph: false,
    maxUnitsPerDocument: null,
    ...deployment,
  },
});

const complete: RetrievalSettings = {
  embedding: {
    providerKind: "OLLAMA_LOCAL",
    model: "bge-m3:latest",
    modelDigest: "a".repeat(64),
    baseUrl: "http://127.0.0.1:11439",
    dimensions: 1024,
  },
  lexicalRanking: "ALL_TERMS",
  rerank: { enabled: false, candidates: 12 },
  hybrid: {
    fusion: "WEIGHTED_RRF",
    adaptiveAlpha: true,
    documentLengthPrior: 0,
    entityGraph: true,
    weights: { exact: 2, lexical: 1, vector: 2.5 },
  },
  queryTransform: "OFF",
  reader: { rankingMode: "PROMOTE_CONFIRMED", readPassages: 8 },
  answer: {
    contextPassages: 6,
    expandedDocuments: 3,
    contextChars: 24000,
    focusedRetry: false,
    minimumTrust: "HUMAN_REVIEWED",
    flaggedSources: "EXCLUDE",
  },
  agents: { minimumTrust: "ATTESTED", flaggedSources: "EXCLUDE" },
};

const empty = draftFromSettings({});

describe("settings form conversion", () => {
  it("returns every stored setting unchanged, so saving one field loses none", () => {
    expect(settingsFromDraft(draftFromSettings(complete))).toEqual({
      settings: complete,
      errors: {},
    });
  });

  it("keeps the model that comes with AKP that was chosen", () => {
    const settings: RetrievalSettings = {
      embedding: { providerKind: "INCLUDED", model: "bge-m3" },
    };
    const draft = draftFromSettings(settings);
    expect(settingsFromDraft(draft)).toEqual({ settings, errors: {} });
    expect(INCLUDED_MODELS.map(([value]) => value)).toContain(
      draft.embeddingProvider,
    );
    expect(recommendedModel("intfloat/multilingual-e5-small")).toBe(
      "Recomendado: E5 pequeño: ligero y rápido",
    );
  });

  it("leaves empty fields to the deployment", () => {
    expect(settingsFromDraft(empty)).toEqual({ settings: {}, errors: {} });
  });

  it("accepts a decimal comma and an uppercase, prefixed digest", () => {
    const { settings, errors } = settingsFromDraft({
      ...empty,
      weight_vector: "0,5",
      embeddingProvider: "OLLAMA_LOCAL",
      embeddingModel: "bge-m3:latest",
      embeddingDigest: `sha256:${"A".repeat(64)}`,
      embeddingDimensions: "1024",
    });
    expect(errors).toEqual({});
    expect(settings.hybrid?.weights).toEqual({ vector: 0.5 });
    expect(settings.embedding).toMatchObject({ modelDigest: "a".repeat(64) });
  });

  it("reports unreadable or out-of-range values instead of dropping them", () => {
    const { errors } = settingsFromDraft({
      ...empty,
      weight_lexical: "abc",
      readPassages: "17",
      contextPassages: "2,5",
      embeddingProvider: "OLLAMA_LOCAL",
    });
    expect(Object.keys(errors).sort()).toEqual([
      "contextPassages",
      "embeddingDigest",
      "embeddingDimensions",
      "embeddingModel",
      "readPassages",
      "weight_lexical",
    ]);
    expect(errors.readPassages).toBe("Escribe un número entero entre 1 y 16.");
  });

  it("uses the deployment's candidate count when reranking has none", () => {
    expect(settingsFromDraft({ ...empty, rerank: "on" }, 8).settings).toEqual({
      rerank: { enabled: true, candidates: 8 },
    });
  });
});

describe("profiles", () => {
  it("maps each profile to explicit, valid settings", () => {
    const settings = Object.fromEntries(
      PROFILE_IDS.map((id) => {
        const result = settingsFromDraft(applyProfile(empty, id));
        expect(result.errors).toEqual({});
        return [id, result.settings];
      }),
    );
    const balanced = {
      lexicalRanking: "BM25",
      rerank: { enabled: false, candidates: 30 },
      hybrid: {
        fusion: "WEIGHTED_RRF",
        adaptiveAlpha: false,
        documentLengthPrior: 0.2,
        weights: { exact: 3, lexical: 1.5, vector: 1 },
      },
      queryTransform: "ALWAYS",
      reader: { rankingMode: "OFF", readPassages: 4 },
      answer: {
        contextPassages: 6,
        expandedDocuments: 1,
        contextChars: 16000,
        focusedRetry: true,
      },
    };
    expect(settings.balanced).toEqual(balanced);
    expect(settings.precision).toEqual({
      ...balanced,
      rerank: { enabled: true, candidates: 30 },
      answer: {
        ...balanced.answer,
        expandedDocuments: 4,
        contextChars: 48000,
      },
    });
    expect(settings.fast).toEqual({
      ...balanced,
      queryTransform: "ON_WEAK_RETRIEVAL",
      reader: { rankingMode: "OFF", readPassages: 2 },
      answer: { ...balanced.answer, focusedRetry: false },
    });
  });

  it("keeps the service that puts the results in order when a profile wants it", () => {
    const service = { baseUrl: "https://c.test/v2", model: "rerank-5" };
    const draft = draftFromSettings({
      rerank: { enabled: true, candidates: 30, service },
    });
    const after = (id: "precision" | "fast") =>
      settingsFromDraft(applyProfile(draft, id)).settings.rerank;
    expect(after("precision")).toEqual({
      enabled: true,
      candidates: 30,
      service,
    });
    expect(after("fast")).toEqual({ enabled: false, candidates: 30 });
    expect(
      activeProfile(applyProfile(draft, "precision"), capabilities()),
    ).toBe("precision");
  });

  it("keeps the embedding model, trust policy and agent floor", () => {
    const { settings } = settingsFromDraft(
      applyProfile(draftFromSettings(complete), "fast"),
    );
    expect(settings.embedding).toEqual(complete.embedding);
    expect(settings.agents).toEqual(complete.agents);
    expect(settings.hybrid?.entityGraph).toBe(true);
    expect(settings.answer).toMatchObject({
      minimumTrust: "HUMAN_REVIEWED",
      flaggedSources: "EXCLUDE",
    });
  });

  it("names the applied profile and turns to custom when a value differs", () => {
    for (const id of PROFILE_IDS) {
      const draft = applyProfile(empty, id);
      expect(activeProfile(draft, capabilities())).toBe(id);
      expect(
        activeProfile({ ...draft, weight_vector: "2" }, capabilities()),
      ).toBe("custom");
    }
  });

  it("compares numbers, not how they are written", () => {
    const draft = applyProfile(empty, "balanced");
    expect(
      activeProfile({ ...draft, weight_lexical: "1,50" }, capabilities()),
    ).toBe("balanced");
  });

  it("reads empty fields as the deployment's values", () => {
    expect(activeProfile(empty, capabilities())).toBe("balanced");
    expect(
      activeProfile(
        empty,
        capabilities({
          reader: {
            model: "reader",
            rankingMode: "OFF",
            readPassages: 8,
            confirmQuote: true,
            admissionTimeoutMs: 25000,
          },
        }),
      ),
    ).toBe("custom");
  });

  it("claims no measured effect for ordering by the Reader", () => {
    for (const id of PROFILE_IDS)
      expect(RAG_PROFILES[id].values.readerRankingMode).toBe("OFF");
  });

  it("carries no times or scores: they would only be true of one machine", () => {
    for (const id of PROFILE_IDS)
      expect(
        `${RAG_PROFILES[id].summary} ${RAG_PROFILES[id].cost}`,
      ).not.toMatch(/\d/u);
  });
});

describe("settings test comparison", () => {
  const hit = (unitId: string): TestHit => ({
    documentId: `doc-${unitId}`,
    unitId,
    title: unitId,
    excerpt: "",
    trust: "HUMAN_REVIEWED",
    reasons: [],
    admitted: false,
  });
  it("says what moved, what is new and what disappeared", () => {
    const before = ["a", "b", "c", "d"].map(hit);
    const after = ["c", "b", "a", "e"].map(hit);
    expect(movements(after, before).map(movementLabel)).toEqual([
      "Sube 2 puestos",
      "Igual",
      "Baja 2 puestos",
      "Nuevo",
    ]);
    expect(dropped(after, before).map((item) => item.unitId)).toEqual(["d"]);
    expect(movementLabel({ kind: "up", places: 1 })).toBe("Sube 1 puesto");
  });
});
