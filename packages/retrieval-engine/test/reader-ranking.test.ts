import { randomUUID } from "node:crypto";
import type { SearchHit } from "@akp/contracts";
import type {
  EvidenceAdmissionDecision,
  LayeredEvidenceAdmissionEvaluator,
  LayeredEvidenceAdmissionInput,
} from "@akp/retrieval";
import { describe, expect, it, vi } from "vitest";
import {
  applyReaderRanking,
  assessCandidateAnswerability,
  retrievalDependenciesForRequest,
  type RetrievalRuntimeDependencies,
} from "../src/answerability-assessment.js";
import {
  rankByReaderVerdicts,
  READER_RANKING_DEGRADED_WARNING,
  READER_RANKING_UNAVAILABLE_WARNING,
} from "../src/reader-ranking.js";
import {
  READER_RESIDENCY_WITHHELD,
  ResidencyBoundedAdmission,
  UnavailableReaderAdmission,
  readerMayRead,
  type ReaderDocumentBoundary,
} from "../src/reader-residency.js";

const QUERY = "Which limit applies to the queue?";

type Verdict =
  | "ANSWERS"
  | "NO_ANSWER"
  | "PARTIAL"
  | "NOT_SHORTLISTED"
  | "ERROR"
  | "CONTRADICTS";

function hit(label: string): SearchHit {
  const traceReason = `fused:${label}`;
  return {
    documentId: randomUUID(),
    vaultId: randomUUID(),
    unitId: randomUUID(),
    unitType: "PARAGRAPH",
    document: {
      externalId: `doc-${label}`,
      path: `notes/${label}.md`,
      title: `Note ${label}`,
    },
    revision: "reader-ranking-test",
    title: `Note ${label}`,
    type: "note",
    trust: "MACHINE_SUPPORTED",
    lifecycle: "ACTIVE",
    refreshStatus: "CURRENT",
    score: 1,
    reasons: ["test"],
    excerpt: `Passage ${label} states a value of the queue.`,
    citations: [],
    retrievalTrace: {
      authorization: {
        decision: "SCOPED_INTERNAL",
        spaceId: randomUUID(),
        vaultId: randomUUID(),
        pathRestricted: false,
      },
      truth: {
        state: "UNANNOTATED",
        consistency: "STRICT",
        revisionHash: null,
        capturedAt: new Date(0).toISOString(),
      },
      temporal: { lifecycle: "ACTIVE", refreshStatus: "CURRENT" },
      contributions: [
        {
          channel: "lexical",
          rank: 1,
          rawScore: 1,
          weightedContribution: 1,
        } as never,
      ],
      fusion: { score: 1, reasons: [] },
      finalSelectionReason: traceReason,
    },
  };
}

function decision(input: LayeredEvidenceAdmissionInput, verdict: Verdict) {
  const passage = input.hit.excerpt;
  const quote = { startOffset: 0, endOffset: passage.length };
  const reader = (
    value: EvidenceAdmissionDecision["verdict"],
    reason: string,
  ): EvidenceAdmissionDecision => ({
    layer: "SEMANTIC_READER",
    verdict: value,
    reason,
    readerId: "reader:fake",
  });
  switch (verdict) {
    case "ANSWERS":
      return reader({ kind: "ANSWERS", quote }, "READER_QUOTED_ANSWER");
    case "CONTRADICTS":
      return reader({ kind: "CONTRADICTS", quote }, "READER_CONTRADICTS");
    case "NO_ANSWER":
      return reader({ kind: "INSUFFICIENT" }, "READER_FOUND_NO_ANSWER");
    case "PARTIAL":
      return reader(
        { kind: "INSUFFICIENT" },
        "READER_QUOTE_SUFFICIENCY_NOT_DEMONSTRATED",
      );
    case "NOT_SHORTLISTED":
      return reader({ kind: "INSUFFICIENT" }, "NOT_SHORTLISTED_FOR_READING");
    case "ERROR":
      return reader({ kind: "INSUFFICIENT" }, "SEMANTIC_READER_TIMEOUT");
  }
}

/** A fake layered pipeline judging each passage by its position label. */
function fakePipeline(
  verdicts: Record<string, Verdict>,
): LayeredEvidenceAdmissionEvaluator & { seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    async evaluateBatch(inputs) {
      return inputs.map((input) => {
        seen.push(input.hit.document.externalId);
        const label = input.hit.document.externalId.replace(/^doc-/u, "");
        return decision(input, verdicts[label] ?? "NOT_SHORTLISTED");
      });
    },
  };
}

function layered(
  pipeline: LayeredEvidenceAdmissionEvaluator,
  readerRankingMode?: RetrievalRuntimeDependencies["readerRankingMode"],
): RetrievalRuntimeDependencies {
  return {
    evidenceVerifierMode: "LAYERED",
    evidenceAdmissionPipeline: pipeline,
    ...(readerRankingMode ? { readerRankingMode } : {}),
  };
}

async function ranked(
  labels: string[],
  verdicts: Record<string, Verdict>,
  mode: RetrievalRuntimeDependencies["readerRankingMode"],
  maxCandidates?: number,
) {
  const pool = labels.map(hit);
  const dependencies = {
    ...layered(fakePipeline(verdicts), mode),
    ...(maxCandidates ? { evidenceVerifierMaxCandidates: maxCandidates } : {}),
  };
  const assessment = await assessCandidateAnswerability(
    dependencies,
    pool,
    QUERY,
    { comparisonHits: pool },
  );
  const result = applyReaderRanking(dependencies, pool, assessment);
  return {
    ...result,
    order: result.hits.map((item) =>
      item.document.externalId.replace(/^doc-/u, ""),
    ),
  };
}

describe("Reader-informed ranking", () => {
  it("leaves the fused order untouched when ranking is OFF", async () => {
    const result = await ranked(
      ["a", "b", "c"],
      { c: "ANSWERS", a: "NO_ANSWER" },
      "OFF",
    );
    expect(result.order).toEqual(["a", "b", "c"]);
    expect(result.warnings).toEqual([]);
    expect(result.hits[0]!.retrievalTrace?.readerRanking).toBeUndefined();
  });

  it("promotes confirmed passages and keeps fused order within each group", async () => {
    const result = await ranked(
      ["a", "b", "c", "d", "e"],
      { b: "NO_ANSWER", c: "ANSWERS", e: "ANSWERS", d: "PARTIAL" },
      "PROMOTE_CONFIRMED",
    );
    // Rejections stay in place under PROMOTE_CONFIRMED.
    expect(result.order).toEqual(["c", "e", "a", "b", "d"]);
    expect(result.moved).toBe(5);
    const first = result.hits[0]!.retrievalTrace!;
    expect(first.readerRanking).toEqual({
      mode: "PROMOTE_CONFIRMED",
      verdict: "CONFIRMED",
      preRank: 3,
      postRank: 1,
    });
    expect(first.finalSelectionReason).toBe("fused:c; reader:confirmed");
    expect(result.hits[3]!.retrievalTrace!.readerRanking?.verdict).toBe(
      "UNJUDGED",
    );
  });

  it("demotes passages the Reader judged not to answer, partial ones included", async () => {
    const result = await ranked(
      ["a", "b", "c", "d", "e"],
      { a: "NO_ANSWER", b: "PARTIAL", d: "ANSWERS", e: "CONTRADICTS" },
      "PROMOTE_AND_DEMOTE",
    );
    // c is unshortlisted, e contradicts: both are unjudged, not rejected.
    expect(result.order).toEqual(["d", "c", "e", "a", "b"]);
    expect(
      result.hits.map((item) => item.retrievalTrace!.readerRanking!.verdict),
    ).toEqual(["CONFIRMED", "UNJUDGED", "UNJUDGED", "REJECTED", "REJECTED"]);
    expect(result.hits[4]!.retrievalTrace!.finalSelectionReason).toBe(
      "fused:b; reader:rejected",
    );
  });

  it("breaks ties by the earlier fused position and is deterministic", async () => {
    const verdicts: Record<string, Verdict> = {
      a: "ANSWERS",
      b: "ANSWERS",
      c: "NO_ANSWER",
      d: "NO_ANSWER",
    };
    const first = await ranked(
      ["c", "a", "d", "b"],
      verdicts,
      "PROMOTE_AND_DEMOTE",
    );
    const second = await ranked(
      ["c", "a", "d", "b"],
      verdicts,
      "PROMOTE_AND_DEMOTE",
    );
    expect(first.order).toEqual(["a", "b", "c", "d"]);
    expect(second.order).toEqual(first.order);
  });

  it("never promotes beyond the admission window", async () => {
    const result = await ranked(
      ["a", "b", "c"],
      { c: "ANSWERS" },
      "PROMOTE_CONFIRMED",
      2,
    );
    // c is outside the two-candidate window, so it was never judged.
    expect(result.order).toEqual(["a", "b", "c"]);
  });

  it("keeps the fused order with a warning when the Reader errors or times out", async () => {
    const partial = await ranked(
      ["a", "b", "c"],
      { c: "ANSWERS", a: "ERROR" },
      "PROMOTE_AND_DEMOTE",
    );
    expect(partial.order).toEqual(["a", "b", "c"]);
    expect(partial.warnings).toEqual([READER_RANKING_DEGRADED_WARNING]);

    const pool = ["a", "b"].map(hit);
    const failing = layered(
      {
        evaluateBatch: vi.fn(async () => {
          throw new Error("SEMANTIC_READER_TIMEOUT");
        }),
      },
      "PROMOTE_CONFIRMED",
    );
    const assessment = await assessCandidateAnswerability(
      failing,
      pool,
      QUERY,
      {},
    );
    const result = applyReaderRanking(failing, pool, assessment);
    expect(result.hits).toEqual(pool);
    expect(result.warnings).toEqual([READER_RANKING_DEGRADED_WARNING]);
  });

  it("does not rank from a shadow verifier or without Reader verdicts", async () => {
    const pool = ["a", "b"].map(hit);
    const shadow: RetrievalRuntimeDependencies = {
      evidenceVerifier: {
        id: "reader:shadow",
        verify: async () => ({ decision: "INSUFFICIENT", reason: "x" }),
      },
      evidenceVerifierMode: "SHADOW",
      readerRankingMode: "PROMOTE_CONFIRMED",
    };
    expect(
      applyReaderRanking(shadow, pool, { candidateSignals: [] }).warnings,
    ).toEqual([READER_RANKING_UNAVAILABLE_WARNING]);
    expect(
      rankByReaderVerdicts(pool, { candidateSignals: [] }, "PROMOTE_CONFIRMED")
        .warnings,
    ).toEqual([READER_RANKING_UNAVAILABLE_WARNING]);
  });

  it("takes the knowledge base mode over the deployment default", async () => {
    const base: RetrievalRuntimeDependencies = {
      readerRankingMode: "OFF",
      resolveRequestReader: async ({ reader }) =>
        reader?.readPassages === 8
          ? { evidenceAdmissionPipeline: new UnavailableReaderAdmission() }
          : {},
    };
    const resolved = await retrievalDependenciesForRequest(base, {
      spaceId: randomUUID(),
      settings: {
        reader: { rankingMode: "PROMOTE_CONFIRMED", readPassages: 8 },
      },
    });
    expect(resolved.readerRankingMode).toBe("PROMOTE_CONFIRMED");
    expect(resolved.evidenceAdmissionPipeline).toBeInstanceOf(
      UnavailableReaderAdmission,
    );
    const deployment = await retrievalDependenciesForRequest(base, {
      spaceId: randomUUID(),
      settings: {},
    });
    expect(deployment.readerRankingMode).toBe("OFF");
  });

  it("lets the knowledge base decide when the query transformer runs", async () => {
    const queryTransformer = {
      id: "translator",
      kind: "MULTI_QUERY" as const,
      transform: async () => {
        throw new Error("unused");
      },
    };
    const resolve = (
      queryTransform?: "OFF" | "ALWAYS" | "ON_WEAK_RETRIEVAL",
      base: RetrievalRuntimeDependencies = {
        queryTransformer,
        queryTransformMode: "ALWAYS",
      },
    ) =>
      retrievalDependenciesForRequest(base, {
        spaceId: randomUUID(),
        settings: queryTransform ? { queryTransform } : {},
      });
    expect((await resolve("OFF")).queryTransformer).toBeUndefined();
    expect(await resolve("ON_WEAK_RETRIEVAL")).toMatchObject({
      queryTransformer,
      queryTransformMode: "ON_WEAK_RETRIEVAL",
    });
    expect((await resolve()).queryTransformMode).toBe("ALWAYS");
    expect((await resolve("ALWAYS", {})).queryTransformer).toBeUndefined();
  });
});

describe("Reader residency", () => {
  const external = { residency: "EXTERNAL_ALLOWED", paid: true } as const;
  const local = { residency: "LOCAL_ONLY", paid: false } as const;
  const open: ReaderDocumentBoundary = {
    modelResidency: "EXTERNAL_ALLOWED",
    modelCostPolicy: "PAID_ALLOWED",
  };

  it("lets a local Reader read everything and refuses a hosted one where any boundary forbids it", () => {
    expect(readerMayRead(local, "LOCAL_ONLY", undefined)).toBe(true);
    expect(readerMayRead(external, "EXTERNAL_ALLOWED", open)).toBe(true);
    expect(readerMayRead(external, "LOCAL_ONLY", open)).toBe(false);
    expect(readerMayRead(external, null, open)).toBe(false);
    expect(readerMayRead(external, "EXTERNAL_ALLOWED", undefined)).toBe(false);
    expect(
      readerMayRead(external, "EXTERNAL_ALLOWED", {
        ...open,
        modelResidency: "LOCAL_ONLY",
      }),
    ).toBe(false);
    expect(
      readerMayRead(external, "EXTERNAL_ALLOWED", {
        ...open,
        modelResidency: "ORG_APPROVED",
      }),
    ).toBe(false);
    expect(
      readerMayRead(external, "EXTERNAL_ALLOWED", {
        ...open,
        modelCostPolicy: "NO_PAID",
      }),
    ).toBe(false);
  });

  it("never sends a LOCAL_ONLY source passage to a hosted Reader", async () => {
    const restricted = hit("restricted");
    const allowed = hit("allowed");
    const inner = fakePipeline({ restricted: "ANSWERS", allowed: "ANSWERS" });
    const guard = new ResidencyBoundedAdmission(
      inner,
      external,
      "EXTERNAL_ALLOWED",
      async () =>
        new Map([
          [restricted.documentId, { ...open, modelResidency: "LOCAL_ONLY" }],
          [allowed.documentId, open],
        ]),
    );
    const decisions = await guard.evaluateBatch([
      { query: QUERY, hit: restricted },
      { query: QUERY, hit: allowed },
    ]);
    expect(inner.seen).toEqual(["doc-allowed"]);
    expect(decisions[0]).toMatchObject({
      layer: "STRUCTURAL_GUARD",
      verdict: { kind: "INSUFFICIENT" },
      reason: READER_RESIDENCY_WITHHELD,
    });
    expect(decisions[1]!.verdict.kind).toBe("ANSWERS");
  });

  it("withholds every passage when the boundary lookup fails", async () => {
    const inner = fakePipeline({ a: "ANSWERS" });
    const guard = new ResidencyBoundedAdmission(
      inner,
      external,
      "EXTERNAL_ALLOWED",
      async () => {
        throw new Error("lookup failed");
      },
    );
    const decisions = await guard.evaluateBatch([
      { query: QUERY, hit: hit("a") },
    ]);
    expect(inner.seen).toEqual([]);
    expect(decisions[0]!.reason).toBe(READER_RESIDENCY_WITHHELD);
  });

  it("ranks withheld passages as unjudged, not rejected", async () => {
    const pool = ["a", "b"].map(hit);
    const dependencies = layered(
      new ResidencyBoundedAdmission(
        fakePipeline({ a: "ANSWERS", b: "ANSWERS" }),
        external,
        "EXTERNAL_ALLOWED",
        async () => new Map([[pool[1]!.documentId, open]]),
      ),
      "PROMOTE_AND_DEMOTE",
    );
    const assessment = await assessCandidateAnswerability(
      dependencies,
      pool,
      QUERY,
      {},
    );
    const result = applyReaderRanking(dependencies, pool, assessment);
    expect(
      result.hits.map((item) => [
        item.document.externalId,
        item.retrievalTrace!.readerRanking!.verdict,
      ]),
    ).toEqual([
      ["doc-b", "CONFIRMED"],
      ["doc-a", "UNJUDGED"],
    ]);
  });
});
