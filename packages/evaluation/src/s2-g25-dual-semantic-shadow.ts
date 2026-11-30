import { createHash } from "node:crypto";
import {
  proposeS2G24ReviewedClaimComposition,
  type S2G24WriterSnapshot,
} from "./s2-g24-reviewed-claim-composer.js";
import {
  assessS2QuoteSemantics,
  type S2SemanticEvidenceConfig,
  type S2SemanticEvidenceAssessment,
} from "./s2-semantic-evidence.js";
import type { S2ExactQuoteOriginal } from "./s2-exact-quote-attribution.js";

const sha = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");
const hex = /^[0-9a-f]{64}$/u;
const family = /^[a-z][a-z0-9-]{2,79}$/u;

/**
 * Two separately pinned *proposals*, not a claim of genuine model independence.
 * The adapter accepts no model-scored SOURCE authority or reviewer approvals.
 */
export interface S2G25SemanticModel {
  readonly modelFamily: string;
  readonly modelDigestSha256: string;
  readonly config: S2SemanticEvidenceConfig;
}

/** Reuse an existing actor/vault/revision-aware SOURCE reauthorization gate. */
export interface S2G25SourceRevalidator {
  (identity: {
    readonly sectionId: string;
    readonly originalSha256: string;
    readonly requestSha256: string;
    readonly questionSha256: string;
  }): Promise<boolean>;
}

export interface S2G25ClaimShadowObservation {
  readonly claimIndex: number;
  readonly claimSha256: string;
  readonly sectionId: string;
  readonly originalSha256: string;
  readonly witnessSha256: string;
  readonly requiredQualifiedFacets: readonly string[];
  readonly reviewers: readonly {
    readonly modelFamily: string;
    readonly modelDigestSha256: string;
    readonly semanticStatus: S2SemanticEvidenceAssessment["status"];
    readonly questionDecision: string | null;
    readonly entailmentDecision: string | null;
    readonly reason: string;
  }[];
  readonly status:
    | "DUAL_SUPPORT_PROPOSAL_ONLY"
    | "WITHHELD_MODEL_DISAGREEMENT"
    | "WITHHELD_SEMANTIC_CONTRADICTION"
    | "WITHHELD_SEMANTIC_UNCERTAINTY";
  readonly independentlyAdjudicated: false;
  readonly sourcePermissionReauthenticatedByRealHttp: false;
}

export interface S2G25DualSemanticResult {
  readonly schema: "akp.s2.g25-dual-semantic-source-shadow.v1";
  readonly status:
    | "WITHHELD_CANDIDATE_INVALID"
    | "WITHHELD_UNPINNED_OR_COLLIDING_REVIEWERS"
    | "WITHHELD_SOURCE_REVALIDATION_UNAVAILABLE"
    | "WITHHELD_SOURCE_REVOKED_OR_CHANGED"
    | "WITHHELD_SEMANTIC_VETO"
    | "WITHHELD_MULTI_CLAIM_CONSISTENCY_UNREVIEWED"
    | "DUAL_SUPPORT_REVIEW_PROPOSAL_ONLY";
  readonly reason: string;
  readonly claimObservations: readonly S2G25ClaimShadowObservation[];
  readonly sourceChecksBeforeAndAfter: number;
  readonly answerText: null;
  readonly allClaimsSemanticallyVerified: false;
  readonly independentHumanReviewVerified: false;
  readonly sourcePermissionReauthenticatedByRealHttp: false;
  readonly productionAdmission: false;
  readonly releaseGateAccepted: false;
}

const reviewerInputValid = (input: readonly S2G25SemanticModel[]): boolean => {
  if (!Array.isArray(input) || input.length !== 2) return false;
  const families = new Set<string>(),
    hashes = new Set<string>(),
    ids = new Set<string>(),
    verifyFunctions = new Set<unknown>();
  for (const reviewer of input) {
    const c = reviewer?.config;
    if (
      !reviewer ||
      !family.test(reviewer.modelFamily) ||
      !hex.test(reviewer.modelDigestSha256) ||
      !c?.questionRelevanceProbe?.id?.includes("@") ||
      !c?.claimEntailmentProbe?.id?.includes("@") ||
      typeof c.questionRelevanceProbe.verify !== "function" ||
      typeof c.claimEntailmentProbe.verify !== "function" ||
      c.questionRelevanceProbe === c.claimEntailmentProbe ||
      families.has(reviewer.modelFamily) ||
      hashes.has(reviewer.modelDigestSha256)
    )
      return false;
    for (const p of [c.questionRelevanceProbe, c.claimEntailmentProbe]) {
      if (ids.has(p.id) || verifyFunctions.has(p.verify)) return false;
      ids.add(p.id);
      verifyFunctions.add(p.verify);
    }
    families.add(reviewer.modelFamily);
    hashes.add(reviewer.modelDigestSha256);
  }
  return true;
};

function originalQuestion(snapshot: S2G24WriterSnapshot): string | null {
  try {
    const payload = JSON.parse(
      new TextDecoder("utf8", { fatal: true }).decode(snapshot.requestBytes),
    ) as { messages?: { content: string }[] };
    const parts = payload.messages?.[1]?.content?.split("\n\n") ?? [];
    const marker = parts.indexOf("Question (answer the original language):");
    return marker > 0 && marker + 1 < parts.length ? parts[marker + 1]! : null;
  } catch {
    return null;
  }
}

/**
 * Shadow-only semantic sufficiency proposal over G24 original/response-verified
 * witnesses. It never manufactures G24 external review packets or answers.
 * SOURCE revalidator should be the *actual* authenticated backend callback.
 * A mock callback is allowed in tests but does not certify real ACL.
 */
export async function assessS2G25DualSemanticShadow(input: {
  readonly snapshot: S2G24WriterSnapshot;
  readonly reviewers: readonly S2G25SemanticModel[];
  readonly revalidateSource?: S2G25SourceRevalidator;
}): Promise<S2G25DualSemanticResult> {
  const create = (
    status: S2G25DualSemanticResult["status"],
    reason: string,
    claimObservations: readonly S2G25ClaimShadowObservation[] = [],
    sourceChecksBeforeAndAfter = 0,
  ): S2G25DualSemanticResult => ({
    schema: "akp.s2.g25-dual-semantic-source-shadow.v1",
    status,
    reason,
    claimObservations,
    sourceChecksBeforeAndAfter,
    answerText: null,
    allClaimsSemanticallyVerified: false,
    independentHumanReviewVerified: false,
    sourcePermissionReauthenticatedByRealHttp: false,
    productionAdmission: false,
    releaseGateAccepted: false,
  });
  const proposed = proposeS2G24ReviewedClaimComposition(input.snapshot);
  if (
    proposed.status !== "REVIEW_REQUIRED_VERBATIM_CANDIDATE" &&
    proposed.status !== "REVIEW_REQUIRED_NON_VERBATIM_CANDIDATE"
  )
    return create("WITHHELD_CANDIDATE_INVALID", proposed.status);
  if (!reviewerInputValid(input.reviewers))
    return create(
      "WITHHELD_UNPINNED_OR_COLLIDING_REVIEWERS",
      "TWO_DISTINCT_PINNED_SEMANTIC_MODELS_REQUIRED",
    );
  if (typeof input.revalidateSource !== "function")
    return create(
      "WITHHELD_SOURCE_REVALIDATION_UNAVAILABLE",
      "SOURCE_ACL_CALLBACK_REQUIRED_BEFORE_MODEL",
    );

  const question = originalQuestion(input.snapshot);
  if (!question || sha(question) !== proposed.questionSha256)
    return create("WITHHELD_CANDIDATE_INVALID", "QUESTION_SHA_REPLAY_INVALID");

  const bySection = new Map(
    input.snapshot.originals.map((x) => [x.sectionId, x]),
  );
  // Pre-validate every original BEFORE transmitting any sensitive text to
  // local models; fail closed on source revoke, actor change, DB errors.
  let checks = 0;
  const readable = async (sectionId: string, originalSha256: string) => {
    checks++;
    try {
      return (
        (await input.revalidateSource!({
          sectionId,
          originalSha256,
          requestSha256: proposed.requestSha256!,
          questionSha256: proposed.questionSha256!,
        })) === true
      );
    } catch {
      return false;
    }
  };
  for (const w of proposed.boundWitnesses)
    if (!(await readable(w.sectionId, w.originalSha256)))
      return create(
        "WITHHELD_SOURCE_REVOKED_OR_CHANGED",
        "PRE_INFERENCE_SOURCE_REVALIDATION_FAILED",
        [],
        checks,
      );

  const observations: S2G25ClaimShadowObservation[] = [];
  for (const w of proposed.boundWitnesses) {
    const source = bySection.get(w.sectionId);
    const claim = input.snapshot.observation.statements[w.claimIndex];
    if (!source || !claim || sha(claim.text) !== w.claimSha256)
      return create(
        "WITHHELD_CANDIDATE_INVALID",
        "CLAIM_OR_SECTION_NOT_PINNED",
        [],
        checks,
      );
    const exactQuote = new TextDecoder("utf8", {
      fatal: true,
      ignoreBOM: true,
    })
      .decode(source.originalUtf8)
      .slice(w.originalWitnessStartUtf16, w.originalWitnessEndUtf16);
    if (sha(exactQuote) !== w.exactWitnessSha256)
      return create(
        "WITHHELD_CANDIDATE_INVALID",
        "WITNESS_SHA_REPLAY_INVALID",
        [],
        checks,
      );
    const pinned: S2ExactQuoteOriginal = {
      assignedSourceId: w.sectionId,
      sourceSha256: source.originalSha256,
      exactUtf8Bytes: source.originalUtf8,
      bodyStartUtf16: source.startUtf16,
      bodyEndUtf16: source.endUtf16,
    };
    const approvals: S2G25ClaimShadowObservation["reviewers"][number][] = [];
    for (const model of input.reviewers) {
      let assessment: S2SemanticEvidenceAssessment;
      try {
        assessment = await assessS2QuoteSemantics(
          question,
          {
            answerText: claim.text,
            evidenceQuote: exactQuote,
            sourceId: w.sectionId,
            abstained: false,
          },
          [pinned],
          model.config,
        );
      } catch {
        return create(
          "WITHHELD_SEMANTIC_VETO",
          "SEMANTIC_PROVIDER_EXCEPTION",
          observations,
          checks,
        );
      }
      approvals.push({
        modelFamily: model.modelFamily,
        modelDigestSha256: model.modelDigestSha256,
        semanticStatus: assessment.status,
        questionDecision: assessment.questionRelevance?.decision ?? null,
        entailmentDecision: assessment.claimEntailment?.decision ?? null,
        reason: assessment.reason,
      });
    }
    const statuses = approvals.map((v) => v.semanticStatus);
    const status: S2G25ClaimShadowObservation["status"] =
      statuses.includes("CONTRADICTED") ||
      statuses.includes("CLAIM_CONTRADICTION_QUESTION_DISPUTED")
        ? "WITHHELD_SEMANTIC_CONTRADICTION"
        : statuses.every((s) => s === "SUPPORTED_CANDIDATE")
          ? "DUAL_SUPPORT_PROPOSAL_ONLY"
          : statuses[0] !== statuses[1]
            ? "WITHHELD_MODEL_DISAGREEMENT"
            : "WITHHELD_SEMANTIC_UNCERTAINTY";
    observations.push({
      claimIndex: w.claimIndex,
      claimSha256: w.claimSha256,
      sectionId: w.sectionId,
      originalSha256: w.originalSha256,
      witnessSha256: w.exactWitnessSha256,
      requiredQualifiedFacets: w.requiredQualifiedFacets,
      reviewers: approvals,
      status,
      independentlyAdjudicated: false,
      sourcePermissionReauthenticatedByRealHttp: false,
    });
  }
  // Re-read scope after BOTH model calls: a source can be revoked mid-flight.
  for (const w of proposed.boundWitnesses)
    if (!(await readable(w.sectionId, w.originalSha256)))
      return create(
        "WITHHELD_SOURCE_REVOKED_OR_CHANGED",
        "POST_INFERENCE_SOURCE_REVALIDATION_FAILED",
        observations,
        checks,
      );
  if (observations.some((v) => v.status !== "DUAL_SUPPORT_PROPOSAL_ONLY"))
    return create(
      "WITHHELD_SEMANTIC_VETO",
      "MODEL_PROPOSALS_DISAGREE_OR_INSUFFICIENT",
      observations,
      checks,
    );
  // Individual entailment of two passages never proves the propositions
  // jointly answer a single coherent question (different units, revisions,
  // authority, time or contradictory quantities). Hold every multi-claim
  // answer until a separately reviewed WHOLE-ANSWER consistency gate exists.
  if (observations.length > 1)
    return create(
      "WITHHELD_MULTI_CLAIM_CONSISTENCY_UNREVIEWED",
      "MULTI_CLAIM_GLOBAL_ANSWER_CONSISTENCY_NOT_REVIEWED",
      observations,
      checks,
    );
  // Even unanimous model proposals cannot certify factual entailment,
  // answer-role correctness, human review or actual HTTP authorization.
  return create(
    "DUAL_SUPPORT_REVIEW_PROPOSAL_ONLY",
    "TWO_MODELS_PROPOSE_SOURCE_SUPPORT_HUMAN_FACETS_STILL_REQUIRED",
    observations,
    checks,
  );
}
