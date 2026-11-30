import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  freezeS2AtomicNativeWriter,
  observeS2AtomicNativeWriter,
} from "../src/s2-atomic-native-writer.js";
import type { S2G24WriterSnapshot } from "../src/s2-g24-reviewed-claim-composer.js";
import {
  assessS2G25DualSemanticShadow,
  type S2G25SemanticModel,
} from "../src/s2-g25-dual-semantic-shadow.js";

const sha = (t: string | Uint8Array) =>
  createHash("sha256").update(t).digest("hex");
const fact = "Mira controls Orion.";
const question = "Who controls Orion?";
const snapshot = (
  claim = fact,
  source = "Archive: Mira controls Orion.",
): S2G24WriterSnapshot => {
  const f = freezeS2AtomicNativeWriter({
    case: {
      caseKeySha256: sha("en\0" + question),
      caseManifestSha256: sha("case"),
      sourceManifestSha256: sha("source"),
      executedCommitSha: "a".repeat(40),
      sourceFamilySha256: sha("family"),
      language: "en",
      question,
      model: "qwen2.5:7b-instruct",
      modelDigestSha256: sha("provider"),
      systemPrompt: "Answer from sections.",
      temperature: 0,
      seed: 1,
      maxTokens: 128,
      passages: [
        {
          id: "SECTION1",
          text: source,
          original: {
            documentKeySha256: sha("doc"),
            fileSha256: sha(source),
            startUtf16: 0,
            endUtf16: source.length,
          },
        },
      ],
    },
    originals: [
      {
        documentKeySha256: sha("doc"),
        fileSha256: sha(source),
        fileBytes: Buffer.from(source),
        bodyStartUtf16: 0,
        bodyEndUtf16: source.length,
      },
    ],
    contextTokens: 8192,
    maxOutputTokens: 384,
    disableThinking: true,
  });
  const response = Buffer.from(
    JSON.stringify({
      done: true,
      done_reason: "stop",
      prompt_eval_count: 200,
      eval_count: 20,
      message: {
        role: "assistant",
        content: JSON.stringify({
          answerText: claim,
          statements: [{ text: claim, citationId: "SECTION1" }],
          abstained: false,
        }),
      },
    }),
  );
  const obs = observeS2AtomicNativeWriter(f.freeze, f.requestBytes, response);
  expect(obs.status).toBe("STRUCTURALLY_VALID");
  return {
    freeze: f.freeze,
    requestBytes: f.requestBytes,
    providerResponseBytes: response,
    observation: obs,
    originals: [
      {
        sectionId: "SECTION1",
        originalSha256: sha(source),
        originalUtf8: Buffer.from(source),
        startUtf16: 0,
        endUtf16: source.length,
      },
    ],
  };
};

const models = (
  a: "SUPPORTS" | "CONTRADICTS" | "INSUFFICIENT" = "SUPPORTS",
  b: "SUPPORTS" | "CONTRADICTS" | "INSUFFICIENT" = "SUPPORTS",
): readonly S2G25SemanticModel[] =>
  (
    [
      ["gemma-local", a],
      ["qwen-local", b],
    ] as const
  ).map(([name, entailment]) => ({
    modelFamily: name,
    modelDigestSha256: sha(name),
    config: {
      questionRelevanceProbe: {
        id: name + "-qa@1",
        verify: async (input) => ({
          decision: "SUPPORTS" as const,
          reason: "QUESTION_HAS_SPAN",
          evidenceSpan: {
            startUtf16: 0,
            endUtf16: input.exactQuote.length,
          },
        }),
      },
      claimEntailmentProbe: {
        id: name + "-nli@1",
        verify: async (input) => ({
          decision: entailment,
          reason: "SOURCE_MODEL_PROPOSAL",
          ...(entailment === "INSUFFICIENT"
            ? {}
            : {
                evidenceSpan: {
                  startUtf16: 0,
                  endUtf16: input.exactQuote.length,
                },
              }),
        }),
      },
    },
  }));

const yes = async () => true;
describe("G25 source-before/after dual semantic proposal only", () => {
  it("holds unreviewed source-bound support even when BOTH model ports agree", async () => {
    const out = await assessS2G25DualSemanticShadow({
      snapshot: snapshot(),
      reviewers: models(),
      revalidateSource: yes,
    });
    expect(out).toMatchObject({
      status: "DUAL_SUPPORT_REVIEW_PROPOSAL_ONLY",
      sourceChecksBeforeAndAfter: 2,
      claimObservations: [
        {
          status: "DUAL_SUPPORT_PROPOSAL_ONLY",
          reviewers: [
            { semanticStatus: "SUPPORTED_CANDIDATE" },
            {
              semanticStatus: "SUPPORTED_CANDIDATE",
            },
          ],
        },
      ],
      answerText: null,
      allClaimsSemanticallyVerified: false,
      independentHumanReviewVerified: false,
      sourcePermissionReauthenticatedByRealHttp: false,
      productionAdmission: false,
      releaseGateAccepted: false,
    });
  });
  it("requires a real SOURCE revalidation callback before touching the models", async () => {
    let calls = 0;
    const m = models();
    const wrapped = m.map((x) => ({
      ...x,
      config: {
        ...x.config,
        questionRelevanceProbe: {
          ...x.config.questionRelevanceProbe,
          verify: async (
            input: Parameters<typeof x.config.questionRelevanceProbe.verify>[0],
          ) => {
            calls++;
            return x.config.questionRelevanceProbe.verify(input);
          },
        },
      },
    }));
    const out = await assessS2G25DualSemanticShadow({
      snapshot: snapshot(),
      reviewers: wrapped,
    });
    expect(out.status).toBe("WITHHELD_SOURCE_REVALIDATION_UNAVAILABLE");
    expect(calls).toBe(0);
  });
  it("rejects pre-inference revocation BEFORE sending original text to models", async () => {
    let modelCalls = 0;
    const m = models().map((x) => ({
      ...x,
      config: {
        ...x.config,
        claimEntailmentProbe: {
          ...x.config.claimEntailmentProbe,
          verify: async (
            v: Parameters<typeof x.config.claimEntailmentProbe.verify>[0],
          ) => {
            modelCalls++;
            return x.config.claimEntailmentProbe.verify(v);
          },
        },
      },
    }));
    const out = await assessS2G25DualSemanticShadow({
      snapshot: snapshot(),
      reviewers: m,
      revalidateSource: async () => false,
    });
    expect(out).toMatchObject({
      status: "WITHHELD_SOURCE_REVOKED_OR_CHANGED",
      sourceChecksBeforeAndAfter: 1,
      answerText: null,
    });
    expect(modelCalls).toBe(0);
  });
  it("rejects post-inference revocation after model proposals", async () => {
    let checks = 0;
    const out = await assessS2G25DualSemanticShadow({
      snapshot: snapshot(),
      reviewers: models(),
      revalidateSource: async () => ++checks === 1,
    });
    expect(out.status).toBe("WITHHELD_SOURCE_REVOKED_OR_CHANGED");
    expect(out.sourceChecksBeforeAndAfter).toBe(2);
    expect(out.answerText).toBeNull();
  });
  it("does not leak provider failure text when SOURCE ACL throws", async () => {
    const out = await assessS2G25DualSemanticShadow({
      snapshot: snapshot(),
      reviewers: models(),
      revalidateSource: async () => {
        throw Error("sensitive-internal-details");
      },
    });
    expect(JSON.stringify(out)).not.toContain("sensitive-internal-details");
    expect(out.status).toBe("WITHHELD_SOURCE_REVOKED_OR_CHANGED");
  });
  it("blocks two models that disagree about entailment", async () => {
    const out = await assessS2G25DualSemanticShadow({
      snapshot: snapshot(),
      reviewers: models("SUPPORTS", "INSUFFICIENT"),
      revalidateSource: yes,
    });
    expect(out.status).toBe("WITHHELD_SEMANTIC_VETO");
    expect(out.claimObservations[0]?.status).toBe(
      "WITHHELD_MODEL_DISAGREEMENT",
    );
    expect(out.answerText).toBeNull();
  });
  it("blocks contradiction proposals from either model", async () => {
    const out = await assessS2G25DualSemanticShadow({
      snapshot: snapshot(),
      reviewers: models("SUPPORTS", "CONTRADICTS"),
      revalidateSource: yes,
    });
    expect(out.status).toBe("WITHHELD_SEMANTIC_VETO");
    expect(out.claimObservations[0]?.status).toBe(
      "WITHHELD_SEMANTIC_CONTRADICTION",
    );
  });
  it("blocks unanimous insufficiency", async () => {
    const out = await assessS2G25DualSemanticShadow({
      snapshot: snapshot(),
      reviewers: models("INSUFFICIENT", "INSUFFICIENT"),
      revalidateSource: yes,
    });
    expect(out.status).toBe("WITHHELD_SEMANTIC_VETO");
    expect(out.claimObservations[0]?.status).toBe(
      "WITHHELD_SEMANTIC_UNCERTAINTY",
    );
  });
  it("rejects same model family or matching model digest", async () => {
    const m = models();
    for (const bad of [
      [{ ...m[0]! }, { ...m[1]!, modelFamily: m[0]!.modelFamily }],
      [{ ...m[0]! }, { ...m[1]!, modelDigestSha256: m[0]!.modelDigestSha256 }],
      [m[0]!],
    ]) {
      const out = await assessS2G25DualSemanticShadow({
        snapshot: snapshot(),
        reviewers: bad,
        revalidateSource: yes,
      });
      expect(out.status).toBe("WITHHELD_UNPINNED_OR_COLLIDING_REVIEWERS");
    }
  });
  it("rejects probe identity/family collision", async () => {
    const m = models();
    const fake = [
      m[0]!,
      {
        ...m[1]!,
        config: {
          ...m[1]!.config,
          claimEntailmentProbe: {
            ...m[1]!.config.claimEntailmentProbe,
            id: m[0]!.config.claimEntailmentProbe.id,
          },
        },
      },
    ];
    const out = await assessS2G25DualSemanticShadow({
      snapshot: snapshot(),
      reviewers: fake,
      revalidateSource: yes,
    });
    expect(out.status).toBe("WITHHELD_UNPINNED_OR_COLLIDING_REVIEWERS");
  });
  it("rejects mutated raw model output before any semantic calls", async () => {
    const s = snapshot();
    const out = await assessS2G25DualSemanticShadow({
      snapshot: {
        ...s,
        providerResponseBytes: Buffer.concat([
          Buffer.from(s.providerResponseBytes),
          Buffer.from(" "),
        ]),
      },
      reviewers: models(),
      revalidateSource: yes,
    });
    expect(out.status).toBe("WITHHELD_CANDIDATE_INVALID");
    expect(out.claimObservations).toHaveLength(0);
  });
  it("does not trust source-text verbatim claims as answer-role proof", async () => {
    const src = "Vega orbits the seventh station. Mira controls Orion.";
    const out = await assessS2G25DualSemanticShadow({
      snapshot: snapshot("Vega orbits the seventh station.", src),
      reviewers: models(),
      revalidateSource: yes,
    });
    expect(out.status).toBe("DUAL_SUPPORT_REVIEW_PROPOSAL_ONLY");
    expect(out.answerText).toBeNull();
    expect(out.allClaimsSemanticallyVerified).toBe(false);
  });
  it("never treats two individually supported claims as a globally consistent answer", async () => {
    const extra = "Vega orbits the seventh station.";
    const s = snapshot(fact, fact + " " + extra);
    const raw = Buffer.from(
      JSON.stringify({
        done: true,
        done_reason: "stop",
        prompt_eval_count: 200,
        eval_count: 30,
        message: {
          role: "assistant",
          content: JSON.stringify({
            answerText: fact + " " + extra,
            abstained: false,
            statements: [
              { text: fact, citationId: "SECTION1" },
              { text: extra, citationId: "SECTION1" },
            ],
          }),
        },
      }),
    );
    const obs = observeS2AtomicNativeWriter(s.freeze, s.requestBytes, raw);
    expect(obs.status).toBe("STRUCTURALLY_VALID");
    const out = await assessS2G25DualSemanticShadow({
      snapshot: { ...s, providerResponseBytes: raw, observation: obs },
      reviewers: models(),
      revalidateSource: yes,
    });
    expect(out).toMatchObject({
      status: "WITHHELD_MULTI_CLAIM_CONSISTENCY_UNREVIEWED",
      sourceChecksBeforeAndAfter: 4,
      answerText: null,
      releaseGateAccepted: false,
    });
    expect(out.claimObservations).toHaveLength(2);
    expect(
      out.claimObservations.every(
        (x) => x.status === "DUAL_SUPPORT_PROPOSAL_ONLY",
      ),
    ).toBe(true);
  });
  it("handles source text paraphrase as a reviewer proposal, never an answer", async () => {
    const out = await assessS2G25DualSemanticShadow({
      snapshot: snapshot("Mira is the controller of Orion."),
      reviewers: models(),
      revalidateSource: yes,
    });
    expect(out.answerText).toBeNull();
    expect(out.productionAdmission).toBe(false);
    expect(out.claimObservations).toHaveLength(1);
  });
  it("withholds when a semantic model throws unexpectedly", async () => {
    const m = models();
    const broken = [
      m[0]!,
      {
        ...m[1]!,
        config: {
          ...m[1]!.config,
          claimEntailmentProbe: {
            ...m[1]!.config.claimEntailmentProbe,
            verify: async () => {
              throw Error("private-original-text");
            },
          },
        },
      },
    ];
    const out = await assessS2G25DualSemanticShadow({
      snapshot: snapshot(),
      reviewers: broken,
      revalidateSource: yes,
    });
    expect(out.status).toBe("WITHHELD_SEMANTIC_VETO");
    expect(JSON.stringify(out)).not.toContain("private-original-text");
  });
});
