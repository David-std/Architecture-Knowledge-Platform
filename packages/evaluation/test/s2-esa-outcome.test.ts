import { describe, expect, it } from "vitest";
import {
  ESA_OUTCOMES,
  classifyEsaOutcome,
  summarizeEsaOutcomes,
  type EsaOutcomeObservation,
  type EsaPrivateOutcomeSample,
} from "../src/s2-esa-outcome.js";

const valid = (): EsaOutcomeObservation => ({
  access: "AUTHORIZED",
  sourceChanged: false,
  scopedCandidateCount: 2,
  capacity: "FITS",
  provider: "SUCCEEDED",
  structure: "VALID",
  clauses: [{ decision: "ANSWER", evidenceVerified: true }],
});

describe("ESA WP-03 evaluation-only taxonomy", () => {
  it("includes exactly eleven immutable outcome categories", () => {
    expect(ESA_OUTCOMES).toHaveLength(11);
    expect(new Set(ESA_OUTCOMES).size).toBe(11);
  });

  it("denies before inspecting existence of unauthorized candidates or content", () => {
    const a: EsaOutcomeObservation = {
      ...valid(),
      access: "DENIED",
      accessFailure: "AUTH_VAULT_SCOPE",
      scopedCandidateCount: 0,
      clauses: [],
      provider: "NOT_CALLED",
      structure: "NOT_EVALUATED",
    };
    const b: EsaOutcomeObservation = {
      ...a,
      scopedCandidateCount: 64,
      clauses: [{ decision: "ANSWER", evidenceVerified: true }],
    };
    expect(classifyEsaOutcome(a)).toEqual(classifyEsaOutcome(b));
    expect(classifyEsaOutcome(a)).toMatchObject({
      outcome: "DENIED",
      privateReason: "AUTH_VAULT_SCOPE",
      productionAdmission: false,
      releaseGateAccepted: false,
    });
  });

  it("does not equate zero authorized candidates with an ACL denial", () => {
    const x = classifyEsaOutcome({
      ...valid(),
      scopedCandidateCount: 0,
      provider: "NOT_CALLED",
      structure: "NOT_EVALUATED",
      clauses: [],
    });
    expect(x.outcome).toBe("ABSTAINED_NO_CANDIDATES");
    expect(x.privateReason).toBe("NO_CANDIDATES");
  });

  it("classifies capacity, provider failure, invalid JSON and source revocation", () => {
    expect(
      classifyEsaOutcome({
        ...valid(),
        capacity: "EXCEEDED",
        provider: "NOT_CALLED",
        structure: "NOT_EVALUATED",
        clauses: [],
      }).outcome,
    ).toBe("WITHHELD_CAPACITY");
    expect(
      classifyEsaOutcome({
        ...valid(),
        provider: "TIMEOUT",
        structure: "NOT_EVALUATED",
        clauses: [],
      }).privateReason,
    ).toBe("PROVIDER_TIMEOUT");
    expect(
      classifyEsaOutcome({
        ...valid(),
        provider: "HTTP_5XX",
        structure: "NOT_EVALUATED",
        clauses: [],
      }).outcome,
    ).toBe("PROVIDER_FAILURE");
    expect(
      classifyEsaOutcome({
        ...valid(),
        provider: "LOAD_FAILURE",
        structure: "NOT_EVALUATED",
        clauses: [],
      }).outcome,
    ).toBe("PROVIDER_FAILURE");
    expect(
      classifyEsaOutcome({
        ...valid(),
        structure: "REJECTED",
        clauses: [],
      }).outcome,
    ).toBe("STRUCTURE_REJECTED");
    expect(
      classifyEsaOutcome({
        ...valid(),
        sourceChanged: true,
        provider: "SUCCEEDED",
      }).outcome,
    ).toBe("SOURCE_CHANGED");
  });

  it("distinguishes full answer, supported refutation and unjustified partial composition", () => {
    expect(classifyEsaOutcome(valid()).outcome).toBe("ANSWERED");
    expect(
      classifyEsaOutcome({
        ...valid(),
        clauses: [{ decision: "REFUTATION", evidenceVerified: true }],
      }).outcome,
    ).toBe("REFUTED");
    expect(
      classifyEsaOutcome({
        ...valid(),
        clauses: [{ decision: "ABSTAIN", evidenceVerified: false }],
      }).outcome,
    ).toBe("ABSTAINED_MODEL");
    expect(
      classifyEsaOutcome({
        ...valid(),
        clauses: [{ decision: "CLARIFY", evidenceVerified: false }],
      }).outcome,
    ).toBe("CLARIFY");
    expect(
      classifyEsaOutcome({
        ...valid(),
        clauses: [
          { decision: "ANSWER", evidenceVerified: true },
          { decision: "ABSTAIN", evidenceVerified: false },
        ],
      }).outcome,
    ).toBe("WITHHELD_INCOMPLETE");
    expect(
      classifyEsaOutcome({
        ...valid(),
        clauses: [{ decision: "ANSWER", evidenceVerified: false }],
      }).privateReason,
    ).toBe("EVIDENCE_UNVERIFIED");
  });

  it("fails closed on invalid or contradictory observations", () => {
    expect(() =>
      classifyEsaOutcome({
        ...valid(),
        access: "DENIED",
      }),
    ).toThrow("ESA_OUTCOME_OBSERVATION_INVALID");
    expect(() =>
      classifyEsaOutcome({
        ...valid(),
        scopedCandidateCount: null,
      }),
    ).toThrow("ESA_OUTCOME_OBSERVATION_INVALID");
    expect(() =>
      classifyEsaOutcome({
        ...valid(),
        scopedCandidateCount: 0,
      }),
    ).toThrow("ESA_OUTCOME_OBSERVATION_INVALID");
    expect(() =>
      classifyEsaOutcome({
        ...valid(),
        provider: "NOT_CALLED",
      }),
    ).toThrow("ESA_OUTCOME_OBSERVATION_INVALID");
    expect(() =>
      classifyEsaOutcome({
        ...valid(),
        clauses: [],
      }),
    ).toThrow("ESA_OUTCOME_OBSERVATION_INVALID");
  });
});

describe("ESA WP-03 denominators and absence of fake gold", () => {
  const samples = ESA_OUTCOMES.map(
    (outcome, index): EsaPrivateOutcomeSample => ({
      caseSha256: index.toString(16).padStart(64, "0"),
      outcome,
      modelInvoked: [
        "ANSWERED",
        "REFUTED",
        "ABSTAINED_MODEL",
        "CLARIFY",
        "WITHHELD_INCOMPLETE",
        "STRUCTURE_REJECTED",
      ].includes(outcome),
      modelAbstained: outcome === "ABSTAINED_MODEL",
      structureRejected: outcome === "STRUCTURE_REJECTED",
      independentlyAdjudicated: false,
      adjudicatedCorrect: null,
    }),
  );

  it("includes all eleven outcome keys including zero-count buckets", () => {
    const summary = summarizeEsaOutcomes(samples);
    expect(summary.sampleCount).toBe(11);
    expect(summary.classifiedCount).toBe(11);
    expect(Object.keys(summary.outcomes)).toEqual([...ESA_OUTCOMES]);
    expect(Object.values(summary.outcomes)).toEqual(Array(11).fill(1));
    expect(summary.modelAbstentionCount).toBe(1);
    expect(summary.structureRejectedCount).toBe(1);
    expect(summary.unadjudicatedAnswersOrRefutations).toBe(2);
    expect(summary.independentlyAdjudicatedCount).toBe(0);
    expect(summary.releaseGateAccepted).toBe(false);
  });

  it("rejects duplicate cases, invented independent verdicts and inconsistent counters", () => {
    expect(() => summarizeEsaOutcomes([samples[0]!, samples[0]!])).toThrow(
      "ESA_OUTCOME_SAMPLE_INVALID",
    );
    expect(() =>
      summarizeEsaOutcomes([{ ...samples[0]!, adjudicatedCorrect: true }]),
    ).toThrow("ESA_OUTCOME_SAMPLE_INVALID");
    expect(() =>
      summarizeEsaOutcomes([{ ...samples[0]!, structureRejected: true }]),
    ).toThrow("ESA_OUTCOME_SAMPLE_INVALID");
    expect(() => summarizeEsaOutcomes([])).toThrow(
      "ESA_OUTCOME_SAMPLE_COUNT_INVALID",
    );
  });

  it("does not declare an independently reviewed single result to be T3 gold", () => {
    const result = summarizeEsaOutcomes([
      {
        ...samples[0]!,
        independentlyAdjudicated: true,
        adjudicatedCorrect: true,
      },
    ]);
    expect(result.independentlyAdjudicatedCount).toBe(1);
    expect(result.adjudicatedCorrectCount).toBe(1);
    expect(result.independentSemanticGoldVerified).toBe(false);
  });
});
