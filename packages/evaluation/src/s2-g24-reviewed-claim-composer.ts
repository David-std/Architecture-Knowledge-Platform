import { createHash } from "node:crypto";
import { explicitClaimNumbersBoundToQuote } from "./s2-claim-numeric-integrity.js";
import { s2ExplicitQualifierReviewHints } from "./s2-complete-answer-evidence.js";
import { observeS2AtomicNativeWriter } from "./s2-atomic-native-writer.js";
import type {
  AtomicNativeWriterFreeze,
  AtomicNativeWriterObservation,
} from "./s2-atomic-native-writer.js";

const sha = (v: string | Uint8Array): string =>
  createHash("sha256").update(v).digest("hex");
const record = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
const wellFormed = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xdc00 && c <= 0xdfff) return false;
    if (c >= 0xd800 && c <= 0xdbff) {
      if (++i >= s.length) return false;
      const next = s.charCodeAt(i);
      if (next < 0xdc00 || next > 0xdfff) return false;
    }
  }
  return true;
};
const word = /[\p{L}\p{M}\p{N}_]/u;
const boundary = (s: string, start: number, end: number): boolean =>
  wellFormed(s.slice(start, end)) &&
  !(start && word.test(s[start - 1]!) && word.test(s[start]!)) &&
  !(end < s.length && word.test(s[end - 1]!) && word.test(s[end]!));

/**
 * A SOURCE span must already have passed actor/vault/revision authorization
 * upstream. This evaluation-only function proves SHA and offsets, NOT live ACL.
 */
export interface S2G24FrozenSectionOriginal {
  readonly sectionId: string;
  readonly originalSha256: string;
  readonly originalUtf8: Uint8Array;
  readonly startUtf16: number;
  readonly endUtf16: number;
}

export interface S2G24BoundWitness {
  readonly claimIndex: number;
  readonly sectionId: string;
  readonly originalSha256: string;
  readonly sectionSha256: string;
  readonly claimSha256: string;
  readonly exactWitnessSha256: string;
  readonly witnessStartUtf16: number;
  readonly witnessEndUtf16: number;
  readonly originalWitnessStartUtf16: number;
  readonly originalWitnessEndUtf16: number;
  readonly numericAtomsNotContradicted: true;
  readonly witnessKind:
    "CLAIM_LITERAL_IN_SECTION" | "CITED_SECTION_SEMANTIC_REVIEW_REQUIRED";
  /** If question/claim/witness includes explicit qualifiers, NOT_APPLICABLE is unsafe. */
  readonly requiredQualifiedFacets: readonly S2G24Facet[];
}

export type S2G24Facet =
  | "subject"
  | "predicate"
  | "direction"
  | "polarity"
  | "answerRole"
  | "modality"
  | "temporal"
  | "conditions";

const coreFacets = [
  "subject",
  "predicate",
  "direction",
  "polarity",
  "answerRole",
] as const;
const allFacets = [
  ...coreFacets,
  "modality",
  "temporal",
  "conditions",
] as const;

/** External human/validated-review verdict, not something the Writer emits. */
export interface S2G24ExternalClaimReview {
  readonly claimIndex: number;
  readonly reviewerId: string;
  readonly questionSha256: string;
  readonly requestSha256: string;
  readonly responseSha256: string;
  readonly claimSha256: string;
  readonly sectionId: string;
  readonly originalSha256: string;
  readonly exactWitnessSha256: string;
  readonly decision: "SUPPORTS" | "CONTRADICTS" | "INSUFFICIENT";
  readonly facets: readonly {
    readonly facet: S2G24Facet;
    readonly result: "ALIGNED" | "NOT_APPLICABLE" | "CONFLICT" | "UNKNOWN";
  }[];
}

export interface S2G24AtomicCandidateResult {
  readonly status:
    | "WITHHELD_INVALID_SOURCE_OR_REQUEST"
    | "WITHHELD_INVALID_WRITER_OUTPUT"
    | "WITHHELD_MODEL_ABSTAINED"
    | "WITHHELD_CLAIM_NOT_VERBATIM_IN_CITED_SECTION"
    | "WITHHELD_CLAIM_NUMERIC_CONFLICT"
    | "REVIEW_REQUIRED_VERBATIM_CANDIDATE"
    | "REVIEW_REQUIRED_NON_VERBATIM_CANDIDATE";
  readonly reason: string;
  readonly requestSha256: string | null;
  readonly responseSha256: string | null;
  readonly questionSha256: string | null;
  readonly boundWitnesses: readonly S2G24BoundWitness[];
  /** Never directly return model prose from candidate-only validation. */
  readonly answerText: null;
  readonly semanticEntailmentVerified: false;
  readonly sourcePermissionReauthenticated: false;
  readonly productionAdmission: false;
  readonly releaseGateAccepted: false;
}

export interface S2G24ReviewedAtomicComposition {
  readonly status:
    | "WITHHELD_CANDIDATE_INVALID"
    | "WITHHELD_REVIEW_MISSING_OR_INVALID"
    | "WITHHELD_REVIEW_CONFLICT_OR_UNKNOWN"
    | "WITHHELD_AUTHORIZATION_FAILED"
    | "REVIEWED_COMPOSITION_EVALUATION_ONLY";
  readonly reason: string;
  readonly answerText: string | null;
  readonly citations: readonly {
    readonly claimIndex: number;
    readonly sectionId: string;
    readonly originalSha256: string;
    readonly exactWitnessSha256: string;
  }[];
  readonly fullyReviewedByExternalEvidence: boolean;
  /** No cryptographic/human independence attestation is possible in this port. */
  readonly independentHumanReviewVerified: false;
  readonly sourcePermissionReauthenticatedByProvidedCallback: boolean;
  /** Still not authenticated SQL/HTTP, even for a passing test mock. */
  readonly productionAdmission: false;
  readonly releaseGateAccepted: false;
}

export interface S2G24WriterSnapshot {
  readonly freeze: AtomicNativeWriterFreeze;
  readonly requestBytes: Uint8Array;
  readonly observation: AtomicNativeWriterObservation;
  readonly providerResponseBytes: Uint8Array;
  readonly originals: readonly S2G24FrozenSectionOriginal[];
}

/**
 * Complete candidate-only preflight; never an entailment verdict.
 * The entire native Writer response must be structurally accepted first.
 * A verbatim claim is a useful witness, but may be irrelevant to the question.
 */
export function proposeS2G24ReviewedClaimComposition(
  input: S2G24WriterSnapshot,
): S2G24AtomicCandidateResult {
  const freeze = input?.freeze;
  const observation = input?.observation;
  const base = {
    requestSha256: freeze?.exactRequestSha256 ?? null,
    responseSha256: observation?.responseSha256 ?? null,
    questionSha256: null as string | null,
    boundWitnesses: [] as S2G24BoundWitness[],
    answerText: null,
    semanticEntailmentVerified: false,
    sourcePermissionReauthenticated: false,
    productionAdmission: false,
    releaseGateAccepted: false,
  } as const;
  const fail = (
    status: S2G24AtomicCandidateResult["status"],
    reason: string,
  ): S2G24AtomicCandidateResult => ({ ...base, status, reason });
  if (
    !freeze ||
    !observation ||
    freeze.status !== "EVALUATION_ONLY_NO_PRODUCTION_ADMISSION" ||
    freeze.releaseGateAccepted !== false ||
    freeze.independentGoldVerified !== false ||
    freeze.answerContract !== "DUPLICATED_ANSWER" ||
    !Array.isArray(input.originals) ||
    input.originals.length !== freeze.exactSourcePassages.length ||
    input.originals.length < 1 ||
    input.originals.length > 16 ||
    !ArrayBuffer.isView(input.requestBytes) ||
    sha(input.requestBytes) !== freeze.exactRequestSha256 ||
    observation.requestSha256 !== freeze.exactRequestSha256
  )
    return fail(
      "WITHHELD_INVALID_SOURCE_OR_REQUEST",
      "FROZEN_IDENTITY_INVALID",
    );
  // Defense in depth: the observation is untrusted metadata unless we can
  // independently replay the exact native auditor on the pinned raw provider
  // bytes. Otherwise a forged STRUCTURALLY_VALID object could bypass it.
  if (
    !(input.providerResponseBytes instanceof Uint8Array) ||
    sha(input.providerResponseBytes) !== observation.responseSha256
  )
    return fail(
      "WITHHELD_INVALID_WRITER_OUTPUT",
      "RAW_PROVIDER_REPLY_NOT_BOUND",
    );
  let replayed: AtomicNativeWriterObservation;
  try {
    replayed = observeS2AtomicNativeWriter(
      freeze,
      input.requestBytes,
      input.providerResponseBytes,
    );
  } catch {
    return fail(
      "WITHHELD_INVALID_WRITER_OUTPUT",
      "NATIVE_OBSERVER_REPLAY_FAILED",
    );
  }
  if (JSON.stringify(replayed) !== JSON.stringify(observation))
    return fail(
      "WITHHELD_INVALID_WRITER_OUTPUT",
      "OBSERVATION_NOT_REPRODUCIBLE",
    );
  if (
    observation.status !== "STRUCTURALLY_VALID" ||
    observation.releaseGateAccepted !== false ||
    observation.allClaimsSemanticallyVerified !== false ||
    observation.sourceAuthorityVerifiedByModel !== false
  )
    return fail(
      "WITHHELD_INVALID_WRITER_OUTPUT",
      "WRITER_NOT_STRUCTURALLY_ACCEPTED",
    );
  if (observation.abstained === true)
    return fail("WITHHELD_MODEL_ABSTAINED", "MODEL_RETURNED_ABSTENTION");
  if (
    observation.abstained !== false ||
    !observation.statements.length ||
    !observation.answerText
  )
    return fail("WITHHELD_INVALID_WRITER_OUTPUT", "AFFIRMATIVE_CLAIMS_MISSING");
  // The native auditor already checked this. Reconfirm complete, source-bound
  // offsets here without requiring the model's whitespace to be canonical.
  let answerCursor = 0;
  for (const item of observation.statements) {
    if (
      !Number.isSafeInteger(item.startUtf16) ||
      !Number.isSafeInteger(item.endUtf16) ||
      item.startUtf16 < answerCursor ||
      item.endUtf16 > observation.answerText.length ||
      observation.answerText.slice(item.startUtf16, item.endUtf16) !==
        item.text ||
      !/^\s*$/u.test(
        observation.answerText.slice(answerCursor, item.startUtf16),
      )
    )
      return fail("WITHHELD_INVALID_WRITER_OUTPUT", "CLAIM_OFFSETS_OR_GAP");
    answerCursor = item.endUtf16;
  }
  if (!/^\s*$/u.test(observation.answerText.slice(answerCursor)))
    return fail("WITHHELD_INVALID_WRITER_OUTPUT", "UNCITED_SUFFIX");

  let req: unknown;
  try {
    req = JSON.parse(
      new TextDecoder("utf8", { fatal: true }).decode(input.requestBytes),
    );
  } catch {
    return fail("WITHHELD_INVALID_SOURCE_OR_REQUEST", "REQUEST_UNREADABLE");
  }
  if (
    !record(req) ||
    !Array.isArray(req.messages) ||
    !record(req.messages[1]) ||
    typeof req.messages[1].content !== "string"
  )
    return fail(
      "WITHHELD_INVALID_SOURCE_OR_REQUEST",
      "REQUEST_USER_PROMPT_MISSING",
    );
  const chunks = (req.messages[1].content as string).split("\n\n");
  if (chunks[0] !== "Authorized, original-byte verified source sections:")
    return fail("WITHHELD_INVALID_SOURCE_OR_REQUEST", "SOURCE_HEADER_INVALID");
  const marker = chunks.indexOf("Question (answer the original language):");
  if (marker !== input.originals.length + 1 || marker + 1 >= chunks.length)
    return fail(
      "WITHHELD_INVALID_SOURCE_OR_REQUEST",
      "QUESTION_BOUNDARY_INVALID",
    );
  const question = chunks[marker + 1]!;
  if (!question.trim() || question.length > 2048 || !wellFormed(question))
    return fail("WITHHELD_INVALID_SOURCE_OR_REQUEST", "QUESTION_INVALID");
  const questionHash = sha(question);
  const sourceText = new Map<
    string,
    {
      text: string;
      sha256: string;
      originalSha256: string;
      originalStartUtf16: number;
    }
  >();
  for (let i = 0; i < input.originals.length; i++) {
    const ref = input.originals[i]!;
    const bound = freeze.exactSourcePassages[i]!;
    let text: string, original: string;
    try {
      const raw = ref.originalUtf8;
      if (!(raw instanceof Uint8Array) || sha(raw) !== ref.originalSha256)
        throw Error("ORIGINAL_HASH");
      original = new TextDecoder("utf8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(raw);
      if (
        !wellFormed(original) ||
        !Number.isSafeInteger(ref.startUtf16) ||
        !Number.isSafeInteger(ref.endUtf16) ||
        ref.startUtf16 < 0 ||
        ref.endUtf16 <= ref.startUtf16 ||
        ref.endUtf16 > original.length ||
        !wellFormed(original.slice(ref.startUtf16, ref.endUtf16))
      )
        throw Error("INVALID_ORIGINAL_OFFSETS");
      text = original.slice(ref.startUtf16, ref.endUtf16);
    } catch {
      return fail(
        "WITHHELD_INVALID_SOURCE_OR_REQUEST",
        "ORIGINAL_SHA_OR_OFFSETS",
      );
    }
    if (
      sourceText.has(ref.sectionId) ||
      bound.id !== ref.sectionId ||
      bound.originalSourceSha256 !== ref.originalSha256 ||
      bound.sha256 !== sha(text) ||
      bound.sourceOriginalBound !== true
    )
      return fail(
        "WITHHELD_INVALID_SOURCE_OR_REQUEST",
        "FROZEN_SECTION_IDENTITY",
      );
    let onWire: unknown;
    try {
      onWire = JSON.parse(chunks[i + 1]!);
    } catch {
      return fail(
        "WITHHELD_INVALID_SOURCE_OR_REQUEST",
        "SOURCE_SECTION_NOT_JSON",
      );
    }
    if (
      !record(onWire) ||
      Object.keys(onWire).sort().join(",") !== "id,text" ||
      onWire.id !== ref.sectionId ||
      onWire.text !== text
    )
      return fail(
        "WITHHELD_INVALID_SOURCE_OR_REQUEST",
        "SOURCE_SECTION_CHANGED",
      );
    sourceText.set(ref.sectionId, {
      text,
      sha256: bound.sha256,
      originalSha256: ref.originalSha256,
      originalStartUtf16: ref.startUtf16,
    });
  }
  const witnesses: S2G24BoundWitness[] = [];
  for (let i = 0; i < observation.statements.length; i++) {
    const claim = observation.statements[i]!;
    const src = sourceText.get(claim.citationId);
    if (
      !src ||
      !claim.text ||
      claim.text.length > 4096 ||
      !wellFormed(claim.text)
    )
      return fail(
        "WITHHELD_INVALID_WRITER_OUTPUT",
        "CLAIM_OR_CITATION_INVALID",
      );
    const at = src.text.indexOf(claim.text);
    const literal = at >= 0 && boundary(src.text, at, at + claim.text.length);
    // A paraphrase can still be supported. Preserve the complete pinned
    // section as a *review witness*, not as automatically supporting proof.
    // Enforce bounded semantics: unbounded sections cannot be offered as gold.
    if (!literal && src.text.length > 12000)
      return fail(
        "WITHHELD_CLAIM_NOT_VERBATIM_IN_CITED_SECTION",
        "NON_LITERAL_SECTION_EXCEEDS_REVIEW_BUDGET",
      );
    const witness = literal ? claim.text : src.text;
    const start = literal ? at : 0;
    const numeric = explicitClaimNumbersBoundToQuote(src.text, claim.text);
    if (!numeric.eligible)
      return fail("WITHHELD_CLAIM_NUMERIC_CONFLICT", numeric.reason);
    witnesses.push({
      claimIndex: i,
      sectionId: claim.citationId,
      originalSha256: src.originalSha256,
      sectionSha256: src.sha256,
      claimSha256: sha(claim.text),
      exactWitnessSha256: sha(witness),
      witnessStartUtf16: start,
      witnessEndUtf16: start + witness.length,
      originalWitnessStartUtf16: src.originalStartUtf16 + start,
      originalWitnessEndUtf16: src.originalStartUtf16 + start + witness.length,
      witnessKind: literal
        ? "CLAIM_LITERAL_IN_SECTION"
        : "CITED_SECTION_SEMANTIC_REVIEW_REQUIRED",
      requiredQualifiedFacets: s2ExplicitQualifierReviewHints(
        question + "\n" + claim.text,
        witness,
      ),
      numericAtomsNotContradicted: true,
    });
  }
  const hasParaphrase = witnesses.some(
    (x) => x.witnessKind === "CITED_SECTION_SEMANTIC_REVIEW_REQUIRED",
  );
  return {
    ...base,
    questionSha256: questionHash,
    boundWitnesses: witnesses,
    status: hasParaphrase
      ? "REVIEW_REQUIRED_NON_VERBATIM_CANDIDATE"
      : "REVIEW_REQUIRED_VERBATIM_CANDIDATE",
    reason: hasParaphrase
      ? "PARAPHRASED_CLAIM_NEEDS_ENTAILMENT_AND_ANSWER_ROLE_REVIEW"
      : "EXACT_ORIGINAL_PROVENANCE_ONLY_NO_ENTAILMENT",
  };
}

/**
 * External review is required for every complete claim and every semantic
 * facet. A supplied test reviewer is not independent gold; this API is always
 * evaluation-only and NEVER grants product SOURCE access.
 */
export async function composeS2G24ReviewedAtomicAnswer(input: {
  readonly snapshot: S2G24WriterSnapshot;
  readonly reviews: readonly S2G24ExternalClaimReview[];
  readonly reauthorizeSource?: (source: {
    sectionId: string;
    originalSha256: string;
  }) => Promise<boolean>;
}): Promise<S2G24ReviewedAtomicComposition> {
  const pre = proposeS2G24ReviewedClaimComposition(input.snapshot);
  const withheld = (
    status: S2G24ReviewedAtomicComposition["status"],
    reason: string,
  ): S2G24ReviewedAtomicComposition => ({
    status,
    reason,
    answerText: null,
    citations: [],
    fullyReviewedByExternalEvidence: false,
    independentHumanReviewVerified: false,
    sourcePermissionReauthenticatedByProvidedCallback: false,
    productionAdmission: false,
    releaseGateAccepted: false,
  });
  if (
    pre.status !== "REVIEW_REQUIRED_VERBATIM_CANDIDATE" &&
    pre.status !== "REVIEW_REQUIRED_NON_VERBATIM_CANDIDATE"
  )
    return withheld("WITHHELD_CANDIDATE_INVALID", pre.status);
  if (
    !Array.isArray(input.reviews) ||
    input.reviews.length !== pre.boundWitnesses.length ||
    new Set(input.reviews.map((x) => x?.claimIndex)).size !==
      input.reviews.length
  )
    return withheld(
      "WITHHELD_REVIEW_MISSING_OR_INVALID",
      "CLAIM_REVIEW_COVERAGE_MISSING",
    );
  for (const witness of pre.boundWitnesses) {
    const review = input.reviews.find(
      (x) => x.claimIndex === witness.claimIndex,
    );
    if (
      !review ||
      !/^[A-Za-z0-9_.:-]{2,80}$/u.test(review.reviewerId) ||
      review.questionSha256 !== pre.questionSha256 ||
      review.requestSha256 !== pre.requestSha256 ||
      review.responseSha256 !== pre.responseSha256 ||
      review.claimSha256 !== witness.claimSha256 ||
      review.sectionId !== witness.sectionId ||
      review.originalSha256 !== witness.originalSha256 ||
      review.exactWitnessSha256 !== witness.exactWitnessSha256 ||
      !Array.isArray(review.facets) ||
      review.facets.length !== allFacets.length ||
      new Set(
        review.facets.map(
          (x: S2G24ExternalClaimReview["facets"][number]) => x.facet,
        ),
      ).size !== allFacets.length ||
      review.facets.some(
        (x: S2G24ExternalClaimReview["facets"][number]) =>
          !allFacets.includes(x.facet) ||
          !["ALIGNED", "NOT_APPLICABLE", "CONFLICT", "UNKNOWN"].includes(
            x.result,
          ),
      ) ||
      coreFacets.some(
        (x) =>
          review.facets.find(
            (v: S2G24ExternalClaimReview["facets"][number]) => v.facet === x,
          )?.result !== "ALIGNED",
      ) ||
      witness.requiredQualifiedFacets.some(
        (x) =>
          review.facets.find(
            (v: S2G24ExternalClaimReview["facets"][number]) => v.facet === x,
          )?.result !== "ALIGNED",
      )
    )
      return withheld(
        "WITHHELD_REVIEW_MISSING_OR_INVALID",
        "REVIEW_IDENTITY_OR_CORE_FACETS",
      );
    if (
      review.decision !== "SUPPORTS" ||
      review.facets.some(
        (x: S2G24ExternalClaimReview["facets"][number]) =>
          x.result === "CONFLICT" || x.result === "UNKNOWN",
      )
    )
      return withheld(
        "WITHHELD_REVIEW_CONFLICT_OR_UNKNOWN",
        "SEMANTIC_VERDICT_WITHHELD",
      );
  }
  if (typeof input.reauthorizeSource !== "function")
    return withheld(
      "WITHHELD_AUTHORIZATION_FAILED",
      "POST_REVIEW_SOURCE_REVALIDATION_REQUIRED",
    );
  for (const w of pre.boundWitnesses) {
    let authorized = false;
    try {
      authorized =
        (await input.reauthorizeSource({
          sectionId: w.sectionId,
          originalSha256: w.originalSha256,
        })) === true;
    } catch {
      authorized = false;
    }
    if (!authorized)
      return withheld(
        "WITHHELD_AUTHORIZATION_FAILED",
        "SOURCE_REVOKED_OR_NOT_AUTHORIZED",
      );
  }
  const answerText = input.snapshot.observation.statements
    .map((x) => x.text)
    .join(" ");
  if (!answerText || answerText.length > 4096)
    return withheld("WITHHELD_CANDIDATE_INVALID", "CANONICAL_ANSWER_BUDGET");
  return {
    status: "REVIEWED_COMPOSITION_EVALUATION_ONLY",
    reason: "EVERY_CLAIM_EXTERNALLY_REVIEWED_AND_SOURCE_CALLBACK_ACCEPTED",
    answerText,
    citations: pre.boundWitnesses.map((w) => ({
      claimIndex: w.claimIndex,
      sectionId: w.sectionId,
      originalSha256: w.originalSha256,
      exactWitnessSha256: w.exactWitnessSha256,
    })),
    fullyReviewedByExternalEvidence: true,
    independentHumanReviewVerified: false,
    sourcePermissionReauthenticatedByProvidedCallback: true,
    productionAdmission: false,
    releaseGateAccepted: false,
  };
}
