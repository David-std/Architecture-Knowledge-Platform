import { createHash } from "node:crypto";
import type { SearchHit } from "@akp/contracts";
import {
  bindGovernedLayeredPropositionInput,
  ExactStructuredPropositionMatcher,
  type GovernedLayeredPropositionPort,
  type EvidenceVerdict,
  type StructuredPropositionQuery,
} from "@akp/retrieval";
import { reviewedS2QueryProposition } from "./s2-reviewed-source-proposition-service.js";

const sha = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");
const hex = /^[0-9a-f]{64}$/u;

/**
 * Server-side, opt-in observation of a model-proposed question projection
 * against an independently approved SOURCE proposition for ANOTHER question.
 *
 * Only the trusted GovernedLayeredPropositionPort can resolve the reviewed
 * SOURCE. A model's proposed query projection is NOT a reviewed fact, is NOT
 * a trust grant, and cannot authorize an answer even when all roles align.
 * Never construct this port from client payload or a raw model citation.
 */
export interface S2UnreviewedQuestionProjection {
  readonly questionSha256: string;
  readonly reviewedAnchorQuestionSha256: string;
  readonly proposedQueryProposition: unknown;
}

export type S2ProjectedQuestionShadowStatus =
  | "WITHHELD_INVALID_INPUT"
  | "WITHHELD_INVALID_PROJECTION"
  | "WITHHELD_REVIEWED_SOURCE_UNAVAILABLE"
  | "QUESTION_PROJECTION_CANDIDATE";

export interface S2ProjectedQuestionShadowResult {
  readonly status: S2ProjectedQuestionShadowStatus;
  readonly relation: EvidenceVerdict["kind"] | null;
  readonly questionSha256: string | null;
  readonly reviewedAnchorSha256: string | null;
  readonly originalSourceSha256: string | null;
  readonly citedQuoteSha256: string | null;
  readonly projectionSource: "UNTRUSTED_MODEL_CANDIDATE";
  readonly actualSourceVerifiedByPort: boolean;
  readonly newQuestionIndependentlyReviewed: false;
  readonly semanticTruthIndependentlyVerified: false;
  readonly productionAdmission: false;
  readonly releaseGateAccepted: false;
}

function result(
  status: S2ProjectedQuestionShadowStatus,
  extra?: Partial<
    Pick<
      S2ProjectedQuestionShadowResult,
      | "relation"
      | "questionSha256"
      | "reviewedAnchorSha256"
      | "originalSourceSha256"
      | "citedQuoteSha256"
      | "actualSourceVerifiedByPort"
    >
  >,
): S2ProjectedQuestionShadowResult {
  return {
    status,
    relation: extra?.relation ?? null,
    questionSha256: extra?.questionSha256 ?? null,
    reviewedAnchorSha256: extra?.reviewedAnchorSha256 ?? null,
    originalSourceSha256: extra?.originalSourceSha256 ?? null,
    citedQuoteSha256: extra?.citedQuoteSha256 ?? null,
    projectionSource: "UNTRUSTED_MODEL_CANDIDATE",
    actualSourceVerifiedByPort: extra?.actualSourceVerifiedByPort ?? false,
    newQuestionIndependentlyReviewed: false,
    semanticTruthIndependentlyVerified: false,
    productionAdmission: false,
    releaseGateAccepted: false,
  };
}

const wellFormed = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
};

export async function observeS2ProjectedQuestionAgainstReviewedSource(input: {
  readonly originalQuestion: string;
  readonly approvedAnchorQuestion: string;
  readonly projected: S2UnreviewedQuestionProjection;
  readonly hit: SearchHit;
  readonly port: GovernedLayeredPropositionPort;
  readonly principalId: string;
  readonly spaceId: string;
}): Promise<S2ProjectedQuestionShadowResult> {
  const {
    originalQuestion,
    approvedAnchorQuestion,
    projected,
    hit,
    port,
    principalId,
    spaceId,
  } = input;
  if (
    !principalId?.trim() ||
    !spaceId?.trim() ||
    !port?.resolve ||
    !hit?.documentId ||
    !hit.vaultId ||
    !originalQuestion?.trim() ||
    !approvedAnchorQuestion?.trim() ||
    originalQuestion === approvedAnchorQuestion ||
    originalQuestion.length > 4096 ||
    approvedAnchorQuestion.length > 4096 ||
    !wellFormed(originalQuestion) ||
    !wellFormed(approvedAnchorQuestion) ||
    !projected ||
    !hex.test(projected.questionSha256) ||
    !hex.test(projected.reviewedAnchorQuestionSha256) ||
    projected.questionSha256 !== sha(originalQuestion) ||
    projected.reviewedAnchorQuestionSha256 !== sha(approvedAnchorQuestion)
  ) {
    return result("WITHHELD_INVALID_INPUT");
  }
  const query = reviewedS2QueryProposition.safeParse(
    projected.proposedQueryProposition,
  );
  if (!query.success) return result("WITHHELD_INVALID_PROJECTION");

  // The source anchor is not supplied by the model. Resolve it through the
  // same grant-scoped, CURRENT, immutable raw-object port used in R5.
  let proof: Awaited<ReturnType<GovernedLayeredPropositionPort["resolve"]>>;
  try {
    proof = await port.resolve({
      originalQuestion: approvedAnchorQuestion,
      hit,
      principalId,
      spaceId,
    });
  } catch {
    proof = null;
  }
  const bound = bindGovernedLayeredPropositionInput(
    approvedAnchorQuestion,
    hit,
    proof,
  );
  if (!bound?.candidateProposition || !proof) {
    return result("WITHHELD_REVIEWED_SOURCE_UNAVAILABLE");
  }
  // Zod's optional keys may be materialized as undefined, whereas the
  // matcher deliberately distinguishes omitted qualifiers from supplied
  // qualifiers under exactOptionalPropertyTypes.
  const q = query.data;
  const candidateQuery: StructuredPropositionQuery = {
    subject: q.subject,
    predicate: q.predicate,
    ...(q.object === undefined ? {} : { object: q.object }),
    ...(q.polarity === undefined ? {} : { polarity: q.polarity }),
    ...(q.requestedAnswerRole === undefined
      ? {}
      : { requestedAnswerRole: q.requestedAnswerRole }),
    ...(q.temporalScope === undefined
      ? {}
      : { temporalScope: q.temporalScope }),
    ...(q.conditions === undefined ? {} : { conditions: q.conditions }),
    ...(q.modality === undefined ? {} : { modality: q.modality }),
    ...(q.quantityUnit === undefined ? {} : { quantityUnit: q.quantityUnit }),
  };
  const proposedRelation = new ExactStructuredPropositionMatcher().match({
    query: candidateQuery,
    candidate: bound.candidateProposition,
  });
  const quote = bound.candidateProposition.quote;
  const citation = hit.excerpt.slice(quote.startOffset, quote.endOffset);

  // A match only says a model-proposed question projection is compatible
  // with one independently approved SOURCE proposition. The model could
  // intentionally or accidentally invent the query roles. No admission.
  return result("QUESTION_PROJECTION_CANDIDATE", {
    relation: proposedRelation.kind,
    questionSha256: sha(originalQuestion),
    reviewedAnchorSha256: sha(approvedAnchorQuestion),
    originalSourceSha256: proof.originalSourceSha256,
    citedQuoteSha256: sha(citation),
    actualSourceVerifiedByPort: true,
  });
}
