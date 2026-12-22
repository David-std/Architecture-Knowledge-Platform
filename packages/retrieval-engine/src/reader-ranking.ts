import type { ReaderRankingMode, SearchHit } from "@akp/contracts";
import {
  READER_NEGATIVE_JUDGMENT_REASONS,
  retrievalAnswerabilityCandidateKey,
  type QueryConditionedEvidenceTrace,
  type RetrievalAnswerabilityAssessment,
} from "@akp/retrieval";
import { telemetry } from "./telemetry.js";

export type ReaderRankingVerdict = "CONFIRMED" | "UNJUDGED" | "REJECTED";

/** Ranking was asked for, but no Reader verdicts exist for the pool. */
export const READER_RANKING_UNAVAILABLE_WARNING =
  "READER_RANKING_UNAVAILABLE:NO_READER_VERDICTS";
/** A Reader error or timeout: the fused order is returned unchanged. */
export const READER_RANKING_DEGRADED_WARNING =
  "READER_RANKING_DEGRADED:VERIFIER_ERROR";

const GROUP_ORDER: Record<ReaderRankingVerdict, number> = {
  CONFIRMED: 0,
  UNJUDGED: 1,
  REJECTED: 2,
};
const NEGATIVE_REASONS = new Set(READER_NEGATIVE_JUDGMENT_REASONS);
const MAX_SELECTION_REASON = 8192;

/**
 * The ranking verdict of one candidate's Reader trace. Only a source-bound
 * SUPPORTS (after quote confirmation when it is enabled) confirms; under
 * PROMOTE_AND_DEMOTE a Reader that read the passage and found no answer, or
 * whose quote did not answer alone, rejects it. Everything else (outside
 * the admission window, not shortlisted, structural refusals, residency
 * withholding, contradictions) is unjudged and keeps its place.
 */
export function readerRankingVerdict(
  trace: QueryConditionedEvidenceTrace | undefined,
  mode: Exclude<ReaderRankingMode, "OFF">,
): ReaderRankingVerdict {
  if (!trace) return "UNJUDGED";
  if (trace.decision === "SUPPORTS" && trace.evidenceSpan) return "CONFIRMED";
  if (
    mode === "PROMOTE_AND_DEMOTE" &&
    trace.decision === "INSUFFICIENT" &&
    NEGATIVE_REASONS.has(trace.reason)
  )
    return "REJECTED";
  return "UNJUDGED";
}

export interface ReaderRankingResult {
  hits: SearchHit[];
  warnings: string[];
  /** Candidates whose position changed. */
  moved: number;
}

/**
 * Reorders a candidate pool by the Reader's verdicts in `assessment`:
 * confirmed passages first, then unjudged ones, then (PROMOTE_AND_DEMOTE)
 * rejected ones; within a group the incoming (fused, reranked) order is
 * kept, so ties break by the earlier position. Any Reader error leaves the
 * order unchanged with a warning, as does a pool without Reader verdicts.
 * The Reader is never called here: it is bounded by the admission window
 * and timeout that produced `assessment`.
 */
export function rankByReaderVerdicts(
  pool: readonly SearchHit[],
  assessment: Pick<RetrievalAnswerabilityAssessment, "candidateSignals">,
  mode: ReaderRankingMode,
): ReaderRankingResult {
  if (mode === "OFF" || pool.length === 0)
    return { hits: [...pool], warnings: [], moved: 0 };
  const traces = new Map<string, QueryConditionedEvidenceTrace>();
  for (const signal of assessment.candidateSignals) {
    if (signal.queryConditionedEvidence)
      traces.set(signal.candidateKey, signal.queryConditionedEvidence);
  }
  if (traces.size === 0) {
    telemetry.counter("retrieval_reader_ranking", 1, {
      mode,
      outcome: "UNAVAILABLE",
    });
    return {
      hits: [...pool],
      warnings: [READER_RANKING_UNAVAILABLE_WARNING],
      moved: 0,
    };
  }
  if (
    [...traces.values()].some((trace) => trace.decision === "VERIFIER_ERROR")
  ) {
    telemetry.counter("retrieval_reader_ranking", 1, {
      mode,
      outcome: "DEGRADED",
    });
    return {
      hits: [...pool],
      warnings: [READER_RANKING_DEGRADED_WARNING],
      moved: 0,
    };
  }
  const ranked = pool
    .map((hit, index) => ({
      hit,
      index,
      verdict: readerRankingVerdict(
        traces.get(retrievalAnswerabilityCandidateKey(hit)),
        mode,
      ),
    }))
    .sort(
      (left, right) =>
        GROUP_ORDER[left.verdict] - GROUP_ORDER[right.verdict] ||
        left.index - right.index,
    );
  let moved = 0;
  const hits = ranked.map((entry, position) => {
    if (entry.index !== position) moved += 1;
    return annotate(entry.hit, mode, entry.verdict, entry.index, position);
  });
  telemetry.counter("retrieval_reader_ranking", 1, {
    mode,
    outcome: moved > 0 ? "REORDERED" : "UNCHANGED",
  });
  return { hits, warnings: [], moved };
}

function annotate(
  hit: SearchHit,
  mode: Exclude<ReaderRankingMode, "OFF">,
  verdict: ReaderRankingVerdict,
  index: number,
  position: number,
): SearchHit {
  const trace = hit.retrievalTrace;
  if (!trace) return hit;
  const reason = `${trace.finalSelectionReason}; reader:${verdict.toLowerCase()}`;
  return {
    ...hit,
    retrievalTrace: {
      ...trace,
      readerRanking: {
        mode,
        verdict,
        preRank: index + 1,
        postRank: position + 1,
      },
      finalSelectionReason:
        reason.length <= MAX_SELECTION_REASON
          ? reason
          : trace.finalSelectionReason,
    },
  };
}
