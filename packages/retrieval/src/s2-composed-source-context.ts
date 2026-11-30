import {
  selectS2AdaptiveOriginalWindows,
  type S2AdaptiveWindowSelectionOutput,
  type S2AdaptiveWindowStrategy,
} from "./s2-adaptive-original-windows.js";
import {
  fuseS2SourceBoundCandidates,
  type S2SourceBoundFusionInput,
  type S2SourceBoundFusedCandidate,
} from "./s2-source-bound-candidate-fusion.js";

/**
 * G18 shadow-only composition of validated multisignal RRF candidates and
 * source-bound adaptive passage packing.
 *
 * The two modules require original bytes but never authenticate a principal.
 * This pure plan is not a ContextPacket, evidence proof, or a Writer request.
 * The authenticated SOURCE service alone may supply the authorized corpus
 * and MUST recheck it after any LLM or external-provider call.
 */
export interface S2ComposedSourceContextInput {
  readonly question: string;
  readonly fusion: Omit<S2SourceBoundFusionInput, "topK">;
  readonly packingStrategy: S2AdaptiveWindowStrategy;
}

export interface S2ComposedSourceContextOutput {
  readonly rankedCandidatesFromRrf: number;
  readonly selectedCandidates: readonly S2SourceBoundFusedCandidate[];
  readonly packing: S2AdaptiveWindowSelectionOutput;
  readonly candidateOnly: true;
  readonly evidenceAdmitted: false;
  readonly sourceAuthorizationRecheckedAfterInference: false;
  readonly productionEnabled: false;
}

const identity = (c: {
  documentId: string;
  revision: string;
  sourceSha256: string;
  startUtf16: number;
  endUtf16: number;
}) =>
  JSON.stringify([
    c.documentId,
    c.revision,
    c.sourceSha256,
    c.startUtf16,
    c.endUtf16,
  ]);

export function composeS2SourceBoundContextCandidates(
  input: S2ComposedSourceContextInput,
): S2ComposedSourceContextOutput {
  if (
    !input ||
    typeof input.question !== "string" ||
    !input.fusion ||
    Object.prototype.hasOwnProperty.call(input.fusion, "topK")
  ) {
    throw new Error("S2_COMPOSED_CONTEXT_INPUT_INVALID");
  }
  const ranked = fuseS2SourceBoundCandidates({
    ...input.fusion,
    topK: 4,
  });
  const packed = selectS2AdaptiveOriginalWindows({
    question: input.question,
    scopeId: input.fusion.scopeId,
    authorizedOriginals: input.fusion.authorizedOriginals,
    rankedCandidates: ranked.map((candidate, i) => ({
      rank: i + 1,
      scopeId: candidate.scopeId,
      documentId: candidate.documentId,
      revision: candidate.revision,
      sourceSha256: candidate.sourceSha256,
      startUtf16: candidate.startUtf16,
      endUtf16: candidate.endUtf16,
      text: candidate.text,
    })),
    strategy: input.packingStrategy,
  });
  const full = new Map(ranked.map((c) => [identity(c), c]));
  const selectedCandidates = packed.candidates.map((selected) => {
    const candidate = full.get(identity(selected));
    if (!candidate) {
      throw new Error("S2_COMPOSED_CONTEXT_RRF_IDENTITY_MISSING");
    }
    return candidate;
  });
  return {
    rankedCandidatesFromRrf: ranked.length,
    selectedCandidates,
    packing: packed,
    candidateOnly: true,
    evidenceAdmitted: false,
    sourceAuthorizationRecheckedAfterInference: false,
    productionEnabled: false,
  };
}
