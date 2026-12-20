import type { SearchHit } from "@akp/contracts";
import {
  evidenceCandidateDiagnostic,
  type EvidenceRetrievalStageSnapshot,
  type RetrievalCandidate,
} from "@akp/retrieval";

/**
 * Metadata-only snapshot of each retrieval stage after scope and truth
 * filtering: only the channel candidates whose fused hit stayed readable are
 * reported, and no stage carries source bytes.
 */
export function retrievalStageSnapshot(input: {
  retrievalCandidates: readonly RetrievalCandidate[];
  fusionIds: readonly string[];
  projectedEntries: readonly { fusionId: string; hit: SearchHit }[];
  projectedHits: readonly SearchHit[];
  results: readonly SearchHit[];
  readyHits: readonly SearchHit[];
  finalResults: readonly SearchHit[];
}): EvidenceRetrievalStageSnapshot {
  const {
    retrievalCandidates,
    projectedEntries,
    projectedHits,
    results,
    readyHits,
    finalResults,
  } = input;
  const fusionProjection = { fusionIds: input.fusionIds };
  const fullPool = projectedHits;
  const allowedFusionIds = new Set(
    projectedEntries.map((entry) => entry.fusionId),
  );
  const authorizedChannelCandidates = retrievalCandidates.filter(
    (_candidate, index) =>
      allowedFusionIds.has(fusionProjection.fusionIds[index]!),
  );
  return {
    channelCandidates: authorizedChannelCandidates.map((candidate) => ({
      documentId: candidate.documentId ?? candidate.candidateId,
      unitId: candidate.unitId ?? null,
    })),
    channelCandidateTrace: authorizedChannelCandidates.map((candidate) => ({
      documentId: candidate.documentId ?? candidate.candidateId,
      unitId: candidate.unitId ?? null,
      channel: candidate.channel,
      rank: candidate.rank,
      rawScore: candidate.rawScore ?? null,
      selectionReason:
        typeof candidate.selectionReason === "string"
          ? candidate.selectionReason
          : "structured-reason",
    })),
    fusedCandidates: fullPool.map((hit, index) =>
      evidenceCandidateDiagnostic(hit, index + 1),
    ),
    beforeRerank: results.map((hit, index) =>
      evidenceCandidateDiagnostic(hit, index + 1),
    ),
    afterRerank: readyHits.map((hit, index) =>
      evidenceCandidateDiagnostic(hit, index + 1),
    ),
    returned: finalResults.map((hit) => ({
      documentId: hit.documentId,
      unitId: hit.unitId ?? null,
    })),
  };
}
