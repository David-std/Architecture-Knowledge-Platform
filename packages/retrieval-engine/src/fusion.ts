import { withSpan } from "@akp/observability";
import {
  BOUNDED_UNIT_RECALL_SELECTION_MARKER,
  applyDocumentLengthPrior,
  asksSomething,
  projectUnitAwareFusionCandidates,
  propagateGraphRelevance,
  reciprocalRankFusion,
  retrievalCandidatesToRankedChannels,
  retrievalFusionIdentity,
  type RetrievalCandidate,
  type RetrievalPolicy,
} from "@akp/retrieval";
import {
  readDocumentUnitCounts,
  type KnowledgeRetrievalScope,
  type Postgres,
} from "@akp/postgres";
import type { GraphCandidateRow } from "./channel-rows.js";
import { UUID_PATTERN } from "./scope-policy.js";

/**
 * Fuses the channel candidates of one request: reciprocal rank fusion of the
 * direct channels, graph relevance propagated from each path's seed, then the optional document-length prior. The bounded pool
 * keeps the first `internalCandidateLimit` fused items plus the supplemental
 * recall items (assertion and bounded unit recall) that fell below them.
 */
export async function fuseRetrievalCandidates(input: {
  db: Postgres;
  retrievalScope: KnowledgeRetrievalScope;
  retrievalCandidates: readonly RetrievalCandidate[];
  retrievalPolicy: RetrievalPolicy;
  query: string;
  graphRows: readonly GraphCandidateRow[];
  internalCandidateLimit: number;
}) {
  const {
    db,
    retrievalScope,
    retrievalCandidates,
    retrievalPolicy,
    internalCandidateLimit,
  } = input;
  const fusionProjection =
    projectUnitAwareFusionCandidates(retrievalCandidates);
  // The graph does not vote as an independent ranked list: under RRF any
  // second vote outweighs a first place in one channel, so every neighbor of
  // a weak match would outrank a strong direct match. Graph relevance is
  // propagated from the fused direct score of each path's seed instead.
  const rankedChannels = retrievalCandidatesToRankedChannels(
    fusionProjection.candidates,
    retrievalPolicy,
    { everyWordIsAVote: !asksSomething(input.query) },
  ).filter((channel) => channel.channel !== "graph");
  const fusionTarget = (fusionId: string) => {
    const target = fusionProjection.targetsByFusionId.get(fusionId);
    if (!target) throw new Error("FUSION_TARGET_MISSING");
    return target;
  };
  // Answerability operates on a bounded internal pool independent from the
  // visual/API presentation limit. A small presentation request must not hide
  // a support-bearing semantic unit before passage verification runs.
  const fusedRanked = await withSpan("retrieve.fuse", {}, async () => {
    const propagated = propagateGraphRelevance({
      fused: reciprocalRankFusion(rankedChannels),
      documentOf: (fusionId) => fusionTarget(fusionId).documentId,
      documentFusionId: (documentId) => retrievalFusionIdentity(documentId),
      channels: [
        {
          channel: "graph",
          weight: retrievalPolicy.channels.GRAPH_TYPED.enabled
            ? (retrievalPolicy.channels.GRAPH_TYPED.weight ?? 1)
            : 0,
          reason: "graph:bounded-path",
          paths: input.graphRows.flatMap((row) => row.provenance),
        },
      ],
    });
    if (retrievalPolicy.documentLengthPrior <= 0) return propagated;
    const documentOf = (fusionId: string) => fusionTarget(fusionId).documentId;
    const complete = new Set(
      fusionProjection.candidates
        .filter((candidate) => candidate.hasEveryWord)
        .map((candidate) => candidate.candidateId),
    );
    return applyDocumentLengthPrior({
      fused: propagated,
      documentOf,
      unitCounts: await readDocumentUnitCounts(db, retrievalScope, [
        ...new Set(
          propagated
            .map((item) => documentOf(item.id))
            .filter((id) => UUID_PATTERN.test(id)),
        ),
      ]),
      strength: retrievalPolicy.documentLengthPrior,
      hasEveryWord: (fusionId) => complete.has(fusionId),
    });
  });

  const fusedPrimary = fusedRanked.slice(0, internalCandidateLimit);
  const fusedPrimaryIds = new Set(fusedPrimary.map((item) => item.id));
  const supplementalRecallFusionIds = new Set(
    fusionProjection.candidates
      .filter(
        (candidate) =>
          candidate.channel === "LEXICAL" &&
          typeof candidate.selectionReason === "string" &&
          (candidate.selectionReason.includes("lexical:assertion-recall:") ||
            candidate.selectionReason.includes(
              BOUNDED_UNIT_RECALL_SELECTION_MARKER,
            )),
      )
      .map((candidate) => candidate.candidateId),
  );
  const fusedSupplementalRecall = fusedRanked
    .filter(
      (item) =>
        supplementalRecallFusionIds.has(item.id) &&
        !fusedPrimaryIds.has(item.id),
    )
    .slice(0, internalCandidateLimit);
  const fused = [...fusedPrimary, ...fusedSupplementalRecall];
  return { fusionProjection, fusionTarget, fusedRanked, fused };
}
