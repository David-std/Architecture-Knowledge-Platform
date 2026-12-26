export interface RetrievalCaseResult {
  caseId: string;
  rankedDocumentIds: string[];
  goldDocumentIds: string[];
}

export * from "./dataset.js";
export * from "./benchmark.js";
export * from "./offline.js";
export * from "./curated.js";
export * from "./agent-ab.js";
export * from "./tool-ergonomics.js";
export * from "./capability-acceptance.js";
export * from "./agent-arena.js";
export * from "./competitive-arena.js";
export * from "./parity-exclusion.js";
export * from "./source-span.js";
export * from "./section-paired.js";
export * from "./section-blind-review.js";
export * from "./dual-axis.js";
export * from "./writer-semantic-packets.js";
export * from "./writer-semantic-audit.js";
export * from "./writer-review-compat.js";
export * from "./holdout-freeze.js";
export * from "./owner-holdout.js";
export * from "./owner-review-audit.js";
export * from "./native-structured-writer.js";
export * from "./retrieved-writer-bridge.js";
export * from "./authenticated-http-writer-bridge.js";
export * from "./exact-quote-attribution.js";
export * from "./semantic-evidence.js";
export * from "./semantic-probes.js";
export * from "./complete-answer-evidence.js";
export * from "./writer-citation-reconciliation.js";
export * from "./question-answer-claim.js";
export * from "./quote-evidence-choice.js";
export * from "./frozen-reader-source-bridge.js";
export * from "./atomic-original-window-choice.js";
export * from "./http-admitted-frozen-reader.js";
export * from "./claim-corroboration.js";
export * from "./claim-answer-anchor.js";
export * from "./paired-semantic-probe.js";
export * from "./claim-numeric-integrity.js";
export * from "./evidence-window-selection.js";
export * from "./http-evidence-replay.js";
export * from "./bm25-same-pool-shadow.js";
export * from "./local-multilingual-nli-evidence.js";

export interface RetrievalMetrics {
  recallAtK: number;
  precisionAtK: number;
  reciprocalRank: number;
  ndcgAtK: number;
  hit: boolean;
}

export {
  parseExternalIntakeCsv,
  preflightIndependentIntake,
} from "./independent-intake.js";
export { scorePairedSemanticArms } from "./prospective-paired-score.js";
export type {
  PairedAdjudicatedCase,
  EvaluatedArm,
} from "./prospective-paired-score.js";
export { clusterStratifiedPairedBootstrap } from "./family-stratified-bootstrap.js";
export { auditProspectiveSourceReview } from "./prospective-source-review-audit.js";
export { preparePreInferenceBlindReview } from "./preinference-blind-review.js";
export { buildPrivateUnseenReviewKit } from "./private-unseen-review.js";
export type { PrivateSourceReviewPacket } from "./private-unseen-review.js";

export function scoreRetrieval(
  result: RetrievalCaseResult,
  k: number,
): RetrievalMetrics {
  // Several passages of one document are one document found.
  const top = [...new Set(result.rankedDocumentIds)].slice(0, k);
  const gold = new Set(result.goldDocumentIds);
  const relevant = top.filter((id) => gold.has(id));
  const first = top.findIndex((id) => gold.has(id));
  const dcg = top.reduce(
    (sum, id, index) => sum + (gold.has(id) ? 1 / Math.log2(index + 2) : 0),
    0,
  );
  const idealHits = Math.min(gold.size, k);
  const idealDcg = Array.from({ length: idealHits }).reduce<number>(
    (sum, _value, index) => sum + 1 / Math.log2(index + 2),
    0,
  );

  return {
    recallAtK: gold.size === 0 ? 1 : relevant.length / gold.size,
    precisionAtK: top.length === 0 ? 0 : relevant.length / top.length,
    reciprocalRank: first < 0 ? 0 : 1 / (first + 1),
    ndcgAtK: idealDcg === 0 ? 1 : dcg / idealDcg,
    hit: relevant.length > 0,
  };
}
