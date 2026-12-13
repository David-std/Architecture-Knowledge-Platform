import { beforeEach, describe, expect, it } from "vitest";
import type { SearchHit } from "@akp/contracts";
import {
  providerActivationSnapshot,
  resetProviderActivations,
} from "@akp/observability";
import {
  assessCandidateAnswerability,
  evidenceVerifierActivation,
} from "../src/retrieval/answerability-assessment.js";
import { queryTransformActivation } from "../src/retrieval/query-knowledge.js";
import { answerWriterActivationLabel } from "../src/routes/answer.js";

const counters = () =>
  providerActivationSnapshot().counters.map(
    ({ capability, provider, outcome, count }) =>
      `${capability}/${provider}/${outcome}=${count}`,
  );

const hit = {
  documentId: "document-1",
  vaultId: "authorized-vault",
  unitId: "unit-1",
  unitType: "PARAGRAPH",
  excerpt: "Audit records are retained for seven years.",
  revision: "revision-1",
  document: {
    externalId: "synthetic-public-fixture",
    path: "synthetic.md",
    title: "Synthetic",
  },
  title: "Synthetic",
  type: "concept",
  trust: "HUMAN_REVIEWED",
  lifecycle: "ACTIVE",
  refreshStatus: "CURRENT",
  score: 1,
  reasons: ["test"],
  fusionContributions: [
    { channel: "lexical", rank: 1, channelWeight: 1, reason: "test" },
  ],
  citations: [],
} as SearchHit;

describe("provider activation labels", () => {
  it("separates translation from other query transforms and drops model ids", () => {
    expect(
      queryTransformActivation(
        "openai-compatible-translation:private-model-name:prompt-v3",
      ),
    ).toEqual({
      capability: "translation",
      provider: "openai-compatible-translation",
    });
    expect(
      queryTransformActivation("deterministic-query-decomposition-v1"),
    ).toEqual({
      capability: "query-transform",
      provider: "deterministic-query-decomposition-v1",
    });
  });

  it("separates the Reader from NLI/QA verifiers", () => {
    expect(
      evidenceVerifierActivation(
        "reader:openai-compatible:private-model:v2+shortlist:contextual-cross-encoder:m@r",
      ),
    ).toEqual({ capability: "reader", provider: "openai-compatible-reader" });
    expect(
      evidenceVerifierActivation("local-multilingual-qa@abc:squad2-null-v1"),
    ).toEqual({ capability: "nli-qa", provider: "local-multilingual-qa" });
    expect(
      evidenceVerifierActivation("contextual-cross-encoder:model@revision"),
    ).toEqual({ capability: "nli-qa", provider: "contextual-cross-encoder" });
  });

  it("labels the hosted and local Writer routes", () => {
    expect(
      answerWriterActivationLabel("anthropic-messages-answer-writer-v1"),
    ).toBe("anthropic-answer-writer");
    expect(answerWriterActivationLabel("local-ollama-atomic-writer-v1")).toBe(
      "local-answer-writer",
    );
  });
});

describe("evidence verifier activation", () => {
  beforeEach(() => resetProviderActivations());

  it("counts a selected verifier and its errors without any request content", async () => {
    const verifier = {
      id: "local-multilingual-qa@revision:squad2-null-v1:min=0.5",
      verify: () => Promise.reject(new Error("VERIFIER_TIMEOUT")),
    };
    await assessCandidateAnswerability(
      { evidenceVerifier: verifier, evidenceVerifierMode: "SHADOW" },
      [hit],
      "How long are audit records retained?",
      { comparisonHits: [hit] },
    );
    expect(counters()).toEqual([
      "nli-qa/local-multilingual-qa/FAILED=1",
      "nli-qa/local-multilingual-qa/SELECTED=1",
    ]);
    expect(JSON.stringify(providerActivationSnapshot())).not.toMatch(
      /audit|synthetic|document-1/i,
    );
  });

  it("records nothing when no optional verifier is configured", async () => {
    await assessCandidateAnswerability(
      {},
      [hit],
      "How long are audit records retained?",
      {},
    );
    expect(counters()).toEqual([]);
  });
});
