import { randomUUID } from "node:crypto";
import type { SearchHit } from "@akp/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  ExactStructuredPropositionMatcher,
  LayeredEvidenceAdmissionPipeline,
  QueryConditionedSemanticEvidenceReader,
  StructuralEvidenceGuard,
  type SemanticEvidenceReader,
} from "../src/evidence-admission.js";
import type { QueryConditionedEvidenceVerifier } from "../src/answerability.js";
import { ReaderEvidenceVerifier } from "../src/evidence-reader.js";

function hit(overrides: Partial<SearchHit> = {}): SearchHit {
  const base: SearchHit = {
    documentId: randomUUID(),
    vaultId: randomUUID(),
    unitId: randomUUID(),
    unitType: "PARAGRAPH",
    document: {
      externalId: "ADR-42",
      path: "architecture/adr-42.md",
      title: "ADR-42",
      aliases: ["decision-42"],
    },
    revision: "r5-test",
    title: "ADR-42",
    type: "decision-rule",
    trust: "MACHINE_SUPPORTED",
    lifecycle: "ACTIVE",
    refreshStatus: "CURRENT",
    score: 1,
    reasons: ["test"],
    excerpt: "The retry budget is 3 attempts in 2026.",
    citations: [],
  };
  return { ...base, ...overrides };
}

describe("R5 layered evidence admission boundaries", () => {
  it("continues bounded adaptive reading when final structural guard vetoes an early support", async () => {
    const oldSource = hit({
      excerpt: "The retry budget was 3 attempts in 2025.",
    });
    const currentSource = hit({
      excerpt: "The retry budget is 4 attempts in 2026.",
    });
    const calls: string[] = [];
    const verifier = new ReaderEvidenceVerifier({
      reader: {
        id: "synthetic-adaptive-reader",
        judge: async ({ body }) => {
          calls.push(body);
          return { answers: true, quote: body };
        },
      },
      shortlist: {
        id: "fixed-ordered-scores",
        scoreBatch: async () => [0.9, 0.8],
      },
      shortlistSize: 1,
      adaptiveMaxCandidates: 2,
    });
    const pipeline = new LayeredEvidenceAdmissionPipeline({
      semanticReader: new QueryConditionedSemanticEvidenceReader({ verifier }),
    });
    const decisions = await pipeline.evaluateBatch(
      [oldSource, currentSource].map((source) => ({
        query: "What was the retry budget in 2026?",
        hit: source,
      })),
    );
    expect(calls).toHaveLength(2);
    // A SOURCE quote with an incompatible requested year is now withheld
    // before the later structural span check. Both denials preserve the same
    // adaptive behavior and cannot produce an admitted claim.
    expect(decisions[0]?.verdict.kind).toBe("INSUFFICIENT");
    expect([
      "READER_REQUESTED_TEMPORAL_SCOPE_NOT_IN_SOURCE",
      "STRUCTURAL_REQUIRED_FACT_MISSING",
    ]).toContain(decisions[0]?.reason);
    expect(decisions[1]).toMatchObject({
      layer: "SEMANTIC_READER",
      verdict: { kind: "ANSWERS" },
    });
  });
  it("matches only explicit structured propositions without semantic guessing", () => {
    const matcher = new ExactStructuredPropositionMatcher();
    const quote = { startOffset: 0, endOffset: 12 };

    expect(
      matcher.match({
        query: {
          subject: "policy:retry",
          predicate: "max_attempts",
          object: "3",
        },
        candidate: {
          subject: "policy:retry",
          predicate: "max_attempts",
          object: "3",
          quote,
        },
      }),
    ).toEqual({ kind: "ANSWERS", quote });

    expect(
      matcher.match({
        query: {
          subject: "policy:retry",
          predicate: "max_attempts",
          object: "3",
        },
        candidate: {
          subject: "policy:retry",
          predicate: "minimum_attempts",
          object: "3",
          quote,
        },
      }),
    ).toEqual({ kind: "INSUFFICIENT" });

    expect(
      matcher.match({
        query: {
          subject: "policy:retry",
          predicate: "enabled",
          polarity: "POSITIVE",
        },
        candidate: {
          subject: "policy:retry",
          predicate: "enabled",
          polarity: "NEGATIVE",
          quote,
        },
      }),
    ).toEqual({ kind: "CONTRADICTS", quote });
  });

  it("matches independently verified requested actor/object roles without pretending the answer is in the question", () => {
    const matcher = new ExactStructuredPropositionMatcher();
    const quote = { startOffset: 0, endOffset: 57 };
    const source = {
      subject: "Lira",
      predicate: "approved",
      object: "access expansion",
      temporalScope: "2026-09-13",
      conditions: ["after audit"],
      polarity: "POSITIVE" as const,
      quote,
    };
    const who = {
      subject: "",
      predicate: "approved",
      object: "access expansion",
      temporalScope: "2026-09-13",
      conditions: ["after audit"],
      requestedAnswerRole: "SUBJECT" as const,
    };
    expect(matcher.match({ query: who, candidate: source })).toEqual({
      kind: "ANSWERS",
      quote,
    });
    const what = {
      subject: "Lira",
      predicate: "approved",
      temporalScope: "2026-09-13",
      conditions: ["after audit"],
      requestedAnswerRole: "OBJECT" as const,
    };
    expect(matcher.match({ query: what, candidate: source })).toEqual({
      kind: "ANSWERS",
      quote,
    });
    for (const query of [
      { ...who, object: "backup schedule" },
      { ...who, temporalScope: "2026-09-12" },
      { ...who, conditions: [] },
      { ...who, subject: "Miro" },
      { ...who, object: "" },
      { ...what, subject: "Miro" },
      { ...what, object: "access expansion" },
    ]) {
      expect(matcher.match({ query, candidate: source }).kind).not.toBe(
        "ANSWERS",
      );
    }
    expect(
      matcher.match({
        query: who,
        candidate: { ...source, polarity: "NEGATIVE" },
      }).kind,
    ).not.toBe("ANSWERS");
    expect(
      matcher.match({
        query: who,
        candidate: { ...source, subject: "" },
      }).kind,
    ).not.toBe("ANSWERS");
    expect(
      matcher.match({
        query: what,
        candidate: { ...source, object: "" },
      }).kind,
    ).not.toBe("ANSWERS");
    // Without a trusted role the old exact matcher remains fail-closed.
    expect(
      matcher.match({
        query: { ...who, requestedAnswerRole: undefined },
        candidate: source,
      }).kind,
    ).toBe("INSUFFICIENT");
  });

  it("withholds explicitly qualified structured relations when temporal, condition, modality or unit differs", () => {
    const matcher = new ExactStructuredPropositionMatcher();
    const quote = { startOffset: 0, endOffset: 41 };
    const query = {
      subject: "Sol",
      predicate: "verified",
      object: "sample-A",
      polarity: "POSITIVE" as const,
      temporalScope: "2026-09-13",
      conditions: ["after inspection", "sealed"],
      modality: "REQUIRED" as const,
      quantityUnit: "mg/L",
    };
    const exact = { ...query, quote };
    expect(matcher.match({ query, candidate: exact })).toEqual({
      kind: "ANSWERS",
      quote,
    });
    for (const candidate of [
      { ...exact, temporalScope: "2026-09-12" },
      { ...exact, temporalScope: undefined },
      { ...exact, conditions: ["after inspection"] },
      { ...exact, conditions: undefined },
      { ...exact, modality: "PERMITTED" as const },
      { ...exact, quantityUnit: "g/L" },
      { ...exact, quantityUnit: undefined },
    ]) {
      expect(matcher.match({ query, candidate })).toEqual({
        kind: "RELATED_NOT_ANSWERING",
      });
    }
    expect(
      matcher.match({
        query: { ...query, conditions: [" sealed ", "AFTER inspection"] },
        candidate: exact,
      }),
    ).toEqual({ kind: "ANSWERS", quote });
    // A qualified source is not an unconditional fact.
    expect(
      matcher.match({
        query: { subject: "Sol", predicate: "verified", object: "sample-A" },
        candidate: exact,
      }),
    ).toEqual({ kind: "RELATED_NOT_ANSWERING" });
  });

  it("never lets a semantic reader override a governed temporal mismatch", async () => {
    const excerpt = "Sol verified sample-A on September 12, 2026.";
    const read = vi.fn(async () => ({
      layer: "SEMANTIC_READER" as const,
      verdict: {
        kind: "ANSWERS" as const,
        quote: { startOffset: 0, endOffset: excerpt.length },
      },
      reason: "UNTRUSTED_READER_CLAIM",
    }));
    const result = await new LayeredEvidenceAdmissionPipeline({
      semanticReader: { id: "mock-reader", read },
      structuredMismatchPolicy: "ABSTAIN",
    }).evaluate({
      query: "Who verified sample-A on September 13, 2026?",
      hit: hit({ excerpt }),
      queryProposition: {
        subject: "Sol",
        predicate: "verified",
        object: "sample-A",
        temporalScope: "2026-09-13",
      },
      candidateProposition: {
        subject: "Sol",
        predicate: "verified",
        object: "sample-A",
        temporalScope: "2026-09-12",
        quote: { startOffset: 0, endOffset: excerpt.length },
      },
    });
    expect(result).toMatchObject({
      layer: "STRUCTURED_PROPOSITION",
      verdict: { kind: "RELATED_NOT_ANSWERING" },
    });
    expect(read).not.toHaveBeenCalled();

    // Even the legacy general fallback policy cannot override a known,
    // explicit SOURCE temporal mismatch with an LLM support proposal.
    const defaultPipeline = new LayeredEvidenceAdmissionPipeline({
      semanticReader: { id: "mock-reader", read },
    });
    expect(
      await defaultPipeline.evaluate({
        query: "Who verified sample-A on September 13, 2026?",
        hit: hit({ excerpt }),
        queryProposition: {
          subject: "Sol",
          predicate: "verified",
          object: "sample-A",
          temporalScope: "2026-09-13",
        },
        candidateProposition: {
          subject: "Sol",
          predicate: "verified",
          object: "sample-A",
          temporalScope: "2026-09-12",
          quote: { startOffset: 0, endOffset: excerpt.length },
        },
      }),
    ).toMatchObject({
      layer: "STRUCTURED_PROPOSITION",
      verdict: { kind: "RELATED_NOT_ANSWERING" },
    });
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects hidden, interrogative and wrong-year source spans", () => {
    const guard = new StructuralEvidenceGuard();

    const hidden = hit({
      excerpt: "Visible fact. <!-- secret 2026 -->",
    });
    expect(
      guard.constrainVerdict(hidden, "Which year?", {
        kind: "ANSWERS",
        quote: { startOffset: 16, endOffset: hidden.excerpt.length - 4 },
      }),
    ).toMatchObject({
      accepted: false,
      reason: "STRUCTURAL_HIDDEN_SOURCE_SPAN",
      verdict: { kind: "INSUFFICIENT" },
    });

    const question = hit({ excerpt: "Is the retry budget three?" });
    expect(
      guard.constrainVerdict(question, "What is the retry budget?", {
        kind: "ANSWERS",
        quote: { startOffset: 0, endOffset: question.excerpt.length },
      }),
    ).toMatchObject({
      accepted: false,
      reason: "STRUCTURAL_NON_ASSERTION_SPAN",
    });

    const wrongYear = hit({
      excerpt: "The retry budget is 3 attempts in 2025.",
    });
    expect(
      guard.constrainVerdict(wrongYear, "What is the retry budget in 2026?", {
        kind: "ANSWERS",
        quote: { startOffset: 0, endOffset: wrongYear.excerpt.length },
      }),
    ).toMatchObject({
      accepted: false,
      reason: "STRUCTURAL_REQUIRED_FACT_MISSING",
    });
  });

  it("distinguishes ordinal list labels from actual quantities in two languages", () => {
    const guard = new StructuralEvidenceGuard();
    const numbered = hit({
      excerpt:
        "11. Rotate the signing keys after the deployment.\n12. Archive the old keys.",
    });
    expect(
      guard.constrainVerdict(numbered, "How many signing keys are active?", {
        kind: "ANSWERS",
        quote: { startOffset: 0, endOffset: 2 },
      }),
    ).toMatchObject({
      accepted: false,
      reason: "STRUCTURAL_REQUIRED_FACT_MISSING",
    });

    const ranged = hit({
      excerpt: "15–17. Revisar el inventario antes del despliegue.",
    });
    expect(
      guard.constrainVerdict(
        ranged,
        "¿Cuántos servidores exige el despliegue?",
        {
          kind: "ANSWERS",
          quote: { startOffset: 0, endOffset: 5 },
        },
      ),
    ).toMatchObject({
      accepted: false,
      reason: "STRUCTURAL_REQUIRED_FACT_MISSING",
    });

    const actualCount = hit({
      excerpt: "The warehouse has 11 active signing keys.",
    });
    const countStart = actualCount.excerpt.indexOf("11");
    expect(
      guard.constrainVerdict(actualCount, "How many signing keys are active?", {
        kind: "ANSWERS",
        quote: { startOffset: countStart, endOffset: countStart + 2 },
      }),
    ).toMatchObject({ accepted: true, verdict: { kind: "ANSWERS" } });

    // An ordinal is legitimate when the query asks for the step identifier.
    expect(
      guard.constrainVerdict(
        numbered,
        "Which numbered step rotates signing keys?",
        {
          kind: "ANSWERS",
          quote: { startOffset: 0, endOffset: 2 },
        },
      ),
    ).toMatchObject({ accepted: true, verdict: { kind: "ANSWERS" } });
  });

  it("keeps selected table cells inside their header/year scope", () => {
    const guard = new StructuralEvidenceGuard();
    const passage = [
      "| Year | Retry budget |",
      "| --- | --- |",
      "| 2025 | 2 |",
      "| 2026 | 3 |",
    ].join("\n");
    const tableHit = hit({ excerpt: passage });
    const rowStart = passage.indexOf("| 2026 |");
    const rowEnd = passage.length;

    expect(
      guard.constrainVerdict(tableHit, "What is the retry budget in 2026?", {
        kind: "ANSWERS",
        quote: { startOffset: rowStart, endOffset: rowEnd },
      }),
    ).toMatchObject({
      accepted: true,
      reason: "STRUCTURAL_SOURCE_SPAN_VALID",
      verdict: { kind: "ANSWERS" },
    });
  });

  it("fails semantic reader timeout and spanless contradiction closed", async () => {
    const never = new Promise<never>(() => undefined);
    const timeoutVerifier: QueryConditionedEvidenceVerifier = {
      id: "timeout-verifier",
      verify: async () => never,
    };
    const timeoutReader = new QueryConditionedSemanticEvidenceReader({
      verifier: timeoutVerifier,
      timeoutMs: 10,
    });
    await expect(
      timeoutReader.read({
        query: "Can A call B?",
        candidateKey: "candidate",
        title: "A",
        passage: "A can call B.",
        unitType: "CLAIM",
        parentUnitType: null,
        documentType: "claim",
      }),
    ).resolves.toMatchObject({
      verdict: { kind: "INSUFFICIENT" },
      reason: "SEMANTIC_READER_ERROR:SEMANTIC_READER_TIMEOUT",
    });

    const contradictionReader = new QueryConditionedSemanticEvidenceReader({
      verifier: {
        id: "spanless-contradiction",
        verify: async () => ({
          decision: "CONTRADICTS",
          reason: "MODEL_SAYS_CONTRADICTS",
        }),
      },
    });
    await expect(
      contradictionReader.read({
        query: "Can A call B?",
        candidateKey: "candidate",
        title: "A",
        passage: "B cannot be called by A.",
        unitType: "CLAIM",
        parentUnitType: null,
        documentType: "claim",
      }),
    ).resolves.toMatchObject({
      verdict: { kind: "INSUFFICIENT" },
      reason: "SEMANTIC_CONTRADICTION_WITHOUT_SOURCE_SPAN",
    });
  });

  it("admits a source-bound contradiction and rejects hidden UTF-16 source", async () => {
    const passage = "😀 Visible fact. <!-- hidden 🔒 denial -->";
    const reader = new QueryConditionedSemanticEvidenceReader({
      verifier: {
        id: "contradiction-reader",
        verify: async () => ({
          decision: "CONTRADICTS",
          evidenceSpan: { startOffset: 0, endOffset: passage.indexOf("<!--") },
          reason: "visible contradiction",
        }),
      },
    });
    await expect(
      reader.read({
        query: "What is the fact?",
        candidateKey: "candidate",
        title: "Source boundary",
        passage,
        unitType: "CLAIM",
        parentUnitType: null,
        documentType: "claim",
      }),
    ).resolves.toMatchObject({
      verdict: {
        kind: "CONTRADICTS",
        quote: { startOffset: 0, endOffset: passage.indexOf("<!--") },
      },
      reason: "visible contradiction",
    });

    const hiddenStart = passage.indexOf("<!--");
    const hiddenReader = new QueryConditionedSemanticEvidenceReader({
      verifier: {
        id: "hidden-contradiction-reader",
        verify: async () => ({
          decision: "CONTRADICTS",
          evidenceSpan: {
            startOffset: hiddenStart + 4,
            endOffset: hiddenStart + 15,
          },
          reason: "hidden contradiction",
        }),
      },
    });
    await expect(
      hiddenReader.read({
        query: "What is the fact?",
        candidateKey: "candidate",
        title: "Source boundary",
        passage,
        unitType: "CLAIM",
        parentUnitType: null,
        documentType: "claim",
      }),
    ).resolves.toMatchObject({
      verdict: { kind: "INSUFFICIENT" },
      reason:
        "SEMANTIC_READER_ERROR:QUERY_CONDITIONED_EVIDENCE_SPAN_HIDDEN_SOURCE",
    });
  });

  it("rejects R5 spans that split an astral code point", async () => {
    const passage = "😀 fact";
    const input = {
      query: "What is the fact?",
      candidateKey: "candidate",
      title: "Surrogate boundary",
      passage,
      unitType: "CLAIM",
      parentUnitType: null,
      documentType: "claim",
    } as const;
    const reader = new QueryConditionedSemanticEvidenceReader({
      verifier: {
        id: "surrogate-reader",
        verify: async (candidate) => {
          const span =
            candidate.query === "first"
              ? { startOffset: 0, endOffset: 1 }
              : candidate.query === "second"
                ? { startOffset: 1, endOffset: 2 }
                : { startOffset: 0, endOffset: 2 };
          return {
            decision: "SUPPORTS" as const,
            evidenceSpan: span,
            reason: "source-bound fixture",
          };
        },
      },
    });

    await expect(
      reader.read({ ...input, query: "first" }),
    ).resolves.toMatchObject({
      verdict: { kind: "INSUFFICIENT" },
      reason: "SEMANTIC_READER_ERROR:QUERY_CONDITIONED_EVIDENCE_SPAN_INVALID",
    });
    await expect(
      reader.read({ ...input, query: "second" }),
    ).resolves.toMatchObject({
      verdict: { kind: "INSUFFICIENT" },
      reason: "SEMANTIC_READER_ERROR:QUERY_CONDITIONED_EVIDENCE_SPAN_INVALID",
    });
    await expect(
      reader.read({ ...input, query: "valid" }),
    ).resolves.toMatchObject({
      verdict: { kind: "ANSWERS", quote: { startOffset: 0, endOffset: 2 } },
      reason: "source-bound fixture",
    });

    const guard = new StructuralEvidenceGuard();
    const candidate = hit({ excerpt: passage });
    expect(
      guard.constrainVerdict(candidate, "What is the fact?", {
        kind: "ANSWERS",
        quote: { startOffset: 1, endOffset: 2 },
      }),
    ).toMatchObject({
      accepted: false,
      reason: "STRUCTURAL_SOURCE_SPAN_INVALID",
    });
    expect(
      guard.constrainVerdict(candidate, "What is the fact?", {
        kind: "ANSWERS",
        quote: { startOffset: 0, endOffset: 2 },
      }),
    ).toMatchObject({
      accepted: true,
      verdict: { kind: "ANSWERS", quote: { startOffset: 0, endOffset: 2 } },
    });
  });

  it("keeps malformed batch rows isolated and closes batch failures", async () => {
    const inputs = [
      {
        query: "What is fact one?",
        candidateKey: "one",
        title: "One",
        passage: "Fact one.",
        unitType: "CLAIM",
        parentUnitType: null,
        documentType: "claim",
      },
      {
        query: "What is fact two?",
        candidateKey: "two",
        title: "Two",
        passage: "Fact two.",
        unitType: "CLAIM",
        parentUnitType: null,
        documentType: "claim",
      },
    ] as const;
    const reader = new QueryConditionedSemanticEvidenceReader({
      verifier: {
        id: "row-bounded-reader",
        verifyBatch: async () =>
          [
            {
              decision: "SUPPORTS",
              evidenceSpan: {
                startOffset: 0,
                endOffset: inputs[0].passage.length,
              },
              reason: "first source",
            },
            {
              decision: "UNKNOWN",
              evidenceSpan: {
                startOffset: 0,
                endOffset: inputs[1].passage.length,
              },
              reason: "malformed second row",
            },
          ] as never,
        verify: async () => ({
          decision: "INSUFFICIENT",
          reason: "single-row fallback",
        }),
      },
    });
    await expect(reader.readBatch(inputs)).resolves.toMatchObject([
      { verdict: { kind: "ANSWERS" }, reason: "first source" },
      {
        verdict: { kind: "INSUFFICIENT" },
        reason:
          "SEMANTIC_READER_ERROR:QUERY_CONDITIONED_EVIDENCE_DECISION_INVALID",
      },
    ]);

    const batchFailureReader = new QueryConditionedSemanticEvidenceReader({
      verifier: {
        id: "batch-size-reader",
        verifyBatch: async () => [],
        verify: async () => ({
          decision: "INSUFFICIENT",
          reason: "single-row fallback",
        }),
      },
    });
    await expect(batchFailureReader.readBatch(inputs)).resolves.toMatchObject([
      {
        verdict: { kind: "INSUFFICIENT" },
        reason:
          "SEMANTIC_READER_ERROR:QUERY_CONDITIONED_EVIDENCE_BATCH_SIZE_MISMATCH",
      },
      {
        verdict: { kind: "INSUFFICIENT" },
        reason:
          "SEMANTIC_READER_ERROR:QUERY_CONDITIONED_EVIDENCE_BATCH_SIZE_MISMATCH",
      },
    ]);
  });

  it("handles null results and null input without exposing provider failures", async () => {
    const reader = new QueryConditionedSemanticEvidenceReader({
      verifier: {
        id: "null-reader",
        verify: async () => null as never,
      },
    });
    await expect(
      reader.read({
        query: "What is the fact?",
        candidateKey: "candidate",
        title: "Source boundary",
        passage: "Fact.",
        unitType: "CLAIM",
        parentUnitType: null,
        documentType: "claim",
      }),
    ).resolves.toMatchObject({
      verdict: { kind: "INSUFFICIENT" },
      reason: "SEMANTIC_READER_ERROR:QUERY_CONDITIONED_EVIDENCE_RESULT_INVALID",
    });

    await expect(reader.read(null as never)).resolves.toMatchObject({
      verdict: { kind: "INSUFFICIENT" },
      reason: "SEMANTIC_READER_ERROR:QUERY_CONDITIONED_EVIDENCE_INPUT_INVALID",
    });

    const secret = "source-bytes https://user:password@example.invalid/private";
    const failingReader = new QueryConditionedSemanticEvidenceReader({
      verifier: {
        id: "provider-failure-reader",
        verify: async () => {
          throw new Error(secret);
        },
      },
    });
    const result = await failingReader.read({
      query: "What is the fact?",
      candidateKey: "candidate",
      title: "Source boundary",
      passage: "Fact.",
      unitType: "CLAIM",
      parentUnitType: null,
      documentType: "claim",
    });
    expect(result).toMatchObject({
      verdict: { kind: "INSUFFICIENT" },
      reason: "SEMANTIC_READER_ERROR:QUERY_CONDITIONED_EVIDENCE_VERIFIER_ERROR",
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it("lets the structural guard veto a semantic support proposal", async () => {
    const semanticReader: SemanticEvidenceReader = {
      id: "fixture-reader",
      read: vi.fn(async () => ({
        layer: "SEMANTIC_READER" as const,
        verdict: {
          kind: "ANSWERS" as const,
          quote: { startOffset: 0, endOffset: 38 },
        },
        reason: "FIXTURE_SUPPORT",
        readerId: "fixture-reader",
      })),
    };
    const pipeline = new LayeredEvidenceAdmissionPipeline({ semanticReader });
    const candidate = hit({
      excerpt: "The retry budget is 3 attempts in 2025.",
    });

    await expect(
      pipeline.evaluate({
        query: "What is the retry budget in 2026?",
        hit: candidate,
      }),
    ).resolves.toMatchObject({
      layer: "STRUCTURAL_GUARD",
      verdict: { kind: "INSUFFICIENT" },
      reason: "STRUCTURAL_REQUIRED_FACT_MISSING",
    });
  });

  it("attributes a structured proposition veto to the structural guard", async () => {
    const read = vi.fn(async () => ({
      layer: "SEMANTIC_READER" as const,
      verdict: { kind: "INSUFFICIENT" as const },
      reason: "READER_SHOULD_NOT_RUN",
    }));
    const pipeline = new LayeredEvidenceAdmissionPipeline({
      semanticReader: { id: "unused-reader", read },
    });
    const outdated = hit({
      excerpt: "The retry budget is 3 attempts in 2025.",
    });
    const decision = await pipeline.evaluate({
      query: "What is the retry budget in 2026?",
      hit: outdated,
      queryProposition: {
        subject: "retry-policy",
        predicate: "max_attempts",
        object: "3",
      },
      candidateProposition: {
        subject: "retry-policy",
        predicate: "max_attempts",
        object: "3",
        quote: { startOffset: 0, endOffset: outdated.excerpt.length },
      },
    });
    expect(read).not.toHaveBeenCalled();
    expect(decision).toMatchObject({
      layer: "STRUCTURAL_GUARD",
      verdict: { kind: "INSUFFICIENT" },
      reason: "STRUCTURAL_REQUIRED_FACT_MISSING",
    });
  });

  it("governed structured mismatches never fall back to a model that asserts the inverse relation", async () => {
    const passage =
      "Restaurant staff must notify the pest-control company after finding a rodent.";
    const candidate = hit({ excerpt: passage, title: "Pest escalation" });
    const read = vi.fn(async () => ({
      layer: "SEMANTIC_READER" as const,
      verdict: {
        kind: "ANSWERS" as const,
        quote: { startOffset: 0, endOffset: passage.length },
      },
      reason: "UNTRUSTED_MODEL_SAYS_YES",
      readerId: "fixture-unsafe-semantic",
    }));
    const semanticReader = { id: "fixture-unsafe-semantic", read };
    const inverse = {
      query:
        "Must the pest-control company notify restaurant staff after finding a rodent?",
      hit: candidate,
      queryProposition: {
        subject: "pest-control company",
        predicate: "notifies",
        object: "restaurant staff",
        polarity: "POSITIVE" as const,
      },
      candidateProposition: {
        subject: "restaurant staff",
        predicate: "notifies",
        object: "pest-control company",
        polarity: "POSITIVE" as const,
        quote: { startOffset: 0, endOffset: passage.length },
      },
    };
    // Preserve the frozen general-purpose fallback contract.
    const exploratory = new LayeredEvidenceAdmissionPipeline({
      semanticReader,
    });
    expect((await exploratory.evaluate(inverse)).verdict.kind).toBe("ANSWERS");
    expect(read).toHaveBeenCalledTimes(1);
    read.mockClear();

    // Only the explicitly opted-in governed path is strict.
    const governed = new LayeredEvidenceAdmissionPipeline({
      semanticReader,
      structuredMismatchPolicy: "ABSTAIN",
    });
    expect(await governed.evaluate(inverse)).toMatchObject({
      layer: "STRUCTURED_PROPOSITION",
      verdict: { kind: "INSUFFICIENT" },
      reason: "STRUCTURED_PROPOSITION_UNRESOLVED",
    });
    expect(read).not.toHaveBeenCalled();

    const differentPredicate = {
      ...inverse,
      queryProposition: {
        ...inverse.queryProposition,
        subject: "restaurant staff",
        predicate: "releases",
      },
    };
    expect(await governed.evaluate(differentPredicate)).toMatchObject({
      verdict: { kind: "INSUFFICIENT" },
      reason: "STRUCTURED_PROPOSITION_UNRESOLVED",
    });
    expect(read).not.toHaveBeenCalled();
  });

  it("governed structured evaluation rejects missing projections before any model request", async () => {
    const passage = "The operations board requires two signatures.";
    const candidate = hit({ excerpt: passage, title: "Operations review" });
    const read = vi.fn(async () => ({
      layer: "SEMANTIC_READER" as const,
      verdict: {
        kind: "ANSWERS" as const,
        quote: { startOffset: 0, endOffset: passage.length },
      },
      reason: "UNAUTHORIZED_MODEL_FALLBACK",
    }));
    const governed = new LayeredEvidenceAdmissionPipeline({
      semanticReader: { id: "should-never-run", read },
      structuredMismatchPolicy: "ABSTAIN",
    });
    const queryProposition = {
      subject: "operations board",
      predicate: "requires",
      object: "two signatures",
      polarity: "POSITIVE" as const,
    };
    const candidateProposition = {
      ...queryProposition,
      quote: { startOffset: 0, endOffset: passage.length },
    };
    const decisions = await governed.evaluateBatch([
      {
        query: "Does the operations board require two signatures?",
        hit: candidate,
        queryProposition,
      },
      {
        query: "Does the operations board require two signatures?",
        hit: candidate,
        candidateProposition,
      },
      {
        query: "Does the operations board require two signatures?",
        hit: candidate,
        queryProposition,
        candidateProposition,
      },
    ]);
    expect(decisions.map((x) => x.verdict.kind)).toEqual([
      "INSUFFICIENT",
      "INSUFFICIENT",
      "ANSWERS",
    ]);
    expect(decisions.map((x) => x.reason)).toEqual([
      "STRUCTURED_PROPOSITION_UNAVAILABLE",
      "STRUCTURED_PROPOSITION_UNAVAILABLE",
      "STRUCTURAL_SOURCE_SPAN_VALID",
    ]);
    expect(read).not.toHaveBeenCalled();
  });

  it("batches only unresolved eligible candidates through semantic ranking", async () => {
    const semantic = hit({
      title: "Retry policy",
      excerpt: "The retry budget is 3 attempts.",
    });
    const structured = hit({
      title: "Review policy",
      excerpt: "Human review is required before publication.",
    });
    const archived = hit({
      lifecycle: "ARCHIVED",
      title: "Archived note",
      excerpt: "The retry budget is 9 attempts.",
    });
    const read = vi.fn(async () => ({
      layer: "SEMANTIC_READER" as const,
      verdict: { kind: "INSUFFICIENT" as const },
      reason: "SINGLE_NOT_EXPECTED",
      readerId: "batch-reader",
    }));
    const readBatch = vi.fn(async () => [
      {
        layer: "SEMANTIC_READER" as const,
        verdict: {
          kind: "ANSWERS" as const,
          quote: { startOffset: 0, endOffset: semantic.excerpt.length },
        },
        reason: "BATCH_SUPPORT",
        readerId: "batch-reader",
      },
    ]);
    const semanticReader: SemanticEvidenceReader = {
      id: "batch-reader",
      read,
      readBatch,
    };
    const pipeline = new LayeredEvidenceAdmissionPipeline({ semanticReader });

    const decisions = await pipeline.evaluateBatch([
      { query: "What is the retry budget?", hit: semantic },
      {
        query: "Is human review required before publication?",
        hit: structured,
        queryProposition: {
          subject: "publication",
          predicate: "requires_review",
          object: "human",
        },
        candidateProposition: {
          subject: "publication",
          predicate: "requires_review",
          object: "human",
          quote: {
            startOffset: 0,
            endOffset: structured.excerpt.length,
          },
        },
      },
      { query: "What is the retry budget?", hit: archived },
    ]);

    expect(read).not.toHaveBeenCalled();
    expect(readBatch).toHaveBeenCalledTimes(1);
    expect(readBatch.mock.calls[0]?.[0]).toHaveLength(1);
    expect(decisions).toMatchObject([
      {
        layer: "SEMANTIC_READER",
        verdict: { kind: "ANSWERS" },
        reason: "BATCH_SUPPORT",
      },
      {
        layer: "STRUCTURED_PROPOSITION",
        verdict: { kind: "ANSWERS" },
        reason: "STRUCTURAL_SOURCE_SPAN_VALID",
      },
      {
        layer: "STRUCTURAL_GUARD",
        verdict: { kind: "INSUFFICIENT" },
        reason: "STRUCTURAL_LIFECYCLE_NOT_ACTIVE",
      },
    ]);
  });
});

describe("G106 attribute–value–date–polarity SOURCE proposition boundary", () => {
  const matcher = new ExactStructuredPropositionMatcher();
  const quote = { startOffset: 0, endOffset: 25 };
  const query = {
    subject: "asset:ZX-91",
    predicate: "battery_charge",
    requestedAnswerRole: "OBJECT" as const,
    temporalScope: "2026-09-30",
    quantityUnit: "%",
    polarity: "POSITIVE" as const,
  };
  const evidence = {
    subject: "asset:ZX-91",
    predicate: "battery_charge",
    object: "82",
    temporalScope: "2026-09-30",
    quantityUnit: "%",
    polarity: "POSITIVE" as const,
    quote,
  };
  it("admits only the independently verified exact attribute tuple", () => {
    expect(matcher.match({ query, candidate: evidence })).toEqual({
      kind: "ANSWERS",
      quote,
    });
  });
  it.each([
    [
      "temperature number masquerading as battery",
      { predicate: "temperature", quantityUnit: "degrees" },
    ],
    ["battery but incompatible unit", { quantityUnit: "degrees" }],
    ["wrong asset's battery", { subject: "asset:ZX-92" }],
    ["battery on wrong day", { temporalScope: "2026-09-29" }],
    ["year missing from source", { temporalScope: undefined }],
    ["negated battery assertion", { polarity: "NEGATIVE" as const }],
    [
      "source conditional not asserted in query",
      { conditions: ["after calibration"] },
    ],
    ["source value unavailable", { object: "" }],
  ])("rejects %s despite any token/number overlap", (_label, mutation) => {
    const proposed = { ...evidence, ...mutation };
    expect(matcher.match({ query, candidate: proposed }).kind).not.toBe(
      "ANSWERS",
    );
  });
  it("does not let a model-supplied positive answer override a SOURCE attribute mismatch", async () => {
    const excerpt =
      "On 2026-09-30, asset ZX-91 passed battery check but temperature rose to 82 degrees.";
    const semanticReader = vi.fn(async () => ({
      layer: "SEMANTIC_READER" as const,
      verdict: {
        kind: "ANSWERS" as const,
        quote: { startOffset: 0, endOffset: excerpt.length },
      },
      reason: "UNVERIFIED_MODEL_ASSERTION",
    }));
    const decision = await new LayeredEvidenceAdmissionPipeline({
      semanticReader: { id: "g106-unverified", read: semanticReader },
      structuredMismatchPolicy: "ABSTAIN",
    }).evaluate({
      query: "What was asset ZX-91 battery charge on September 30, 2026?",
      hit: hit({ excerpt }),
      queryProposition: query,
      candidateProposition: {
        ...evidence,
        predicate: "temperature",
        quantityUnit: "degrees",
        quote: { startOffset: 0, endOffset: excerpt.length },
      },
    });
    expect(decision.verdict.kind).not.toBe("ANSWERS");
    expect(semanticReader).not.toHaveBeenCalled();
  });
});

describe("G124 original-source dated reader citation revalidation", () => {
  const question = "What was H-8 battery level on June 14, 2025?";
  const quote = "unit H-8 measured 82% battery";
  const goodSource =
    "On 2025-06-14, unit H-8 measured 82% battery; unit H-9 measured 63% battery.";
  async function run(source: string, selected: string, answerText = "82%") {
    const verifier = new ReaderEvidenceVerifier({
      reader: {
        id: "g124-fixed-source-reader",
        async judge() {
          return {
            answers: true,
            quote: selected,
            requestedFact: "battery level of H-8",
            extractedAnswer: answerText,
          };
        },
      },
    });
    const pipeline = new LayeredEvidenceAdmissionPipeline({
      semanticReader: new QueryConditionedSemanticEvidenceReader({
        verifier,
      }),
    });
    return pipeline.evaluate({
      query: question,
      hit: hit({
        title: "Monitored asset registry",
        excerpt: source,
      }),
    });
  }
  it("includes only the original date preamble and quoted measurement, without neighboring asset", async () => {
    const decision = await run(goodSource, quote);
    expect(decision.verdict.kind).toBe("ANSWERS");
    if (decision.verdict.kind !== "ANSWERS") throw Error("NO_SPAN");
    expect(decision.verdict.quote).toEqual({
      startOffset: 0,
      endOffset: goodSource.indexOf(quote) + quote.length,
    });
    expect(
      goodSource.slice(
        decision.verdict.quote.startOffset,
        decision.verdict.quote.endOffset,
      ),
    ).toBe("On 2025-06-14, unit H-8 measured 82% battery");
    expect(decision.verdict.answerEvidence).toMatchObject({
      kind: "LITERAL",
      answerText: "82%",
    });
  });
  it.each([
    [
      "wrong day in original source",
      "On 2025-06-13, unit H-8 measured 82% battery.",
      quote,
      "82%",
    ],
    [
      "wrong metric with the only numeric value",
      "On 2025-06-14, H-8 battery check passed and temperature rose to 82 degrees.",
      "H-8 battery check passed and temperature rose to 82 degrees",
      "82",
    ],
    [
      "no adjacent source-owned date",
      "On 2025-06-14, another asset H-9 passed checks; unit H-8 measured 82% battery.",
      quote,
      "82%",
    ],
    [
      "selected quote belongs to other asset",
      goodSource,
      "unit H-9 measured 63% battery",
      "63%",
    ],
  ])("continues to abstain on %s", async (_label, source, selected, answer) => {
    const decision = await run(source, selected, answer);
    expect(decision.verdict.kind).toBe("INSUFFICIENT");
  });
});
