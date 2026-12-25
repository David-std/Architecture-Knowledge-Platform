import { localized, t } from "./i18n";
export type JsonRecord = Record<string, unknown>;

export function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

export function asRecords(value: unknown): JsonRecord[] {
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is JsonRecord =>
          Boolean(entry) && typeof entry === "object" && !Array.isArray(entry),
      )
    : [];
}

export function asStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export interface NormalizedReviewManifest {
  reviewContext: JsonRecord;
  identity: JsonRecord;
  evidence: JsonRecord[];
  existingCandidates: JsonRecord[];
  candidates: JsonRecord[];
  contradictions: JsonRecord[];
  proposedChanges: JsonRecord[];
  probes: JsonRecord[];
  evidenceIds: string[];
  impactedIds: string[];
  warnings: string[];
}

export function normalizeReviewManifest(
  impactValue: unknown,
  validationValue: unknown,
): NormalizedReviewManifest {
  const impact = asRecord(impactValue);
  const validation = asRecord(validationValue);
  const reviewContext = asRecord(impact.reviewContext ?? impact.review_context);
  const evidence = asRecords(reviewContext.evidence ?? impact.evidence);
  const evidenceIds = [
    ...new Set([
      ...evidence
        .map((entry) => entry.id)
        .filter((entry): entry is string => typeof entry === "string"),
      ...asStrings(impact.evidenceIds ?? impact.evidence_ids),
    ]),
  ];

  return {
    reviewContext,
    identity: asRecord(reviewContext.identity ?? impact.identity),
    evidence,
    existingCandidates: asRecords(
      reviewContext.existingCandidates ?? reviewContext.existing_candidates,
    ),
    candidates: asRecords(
      reviewContext.knowledgeCandidates ??
        reviewContext.knowledge_candidates ??
        impact.knowledgeCandidates ??
        impact.knowledge_candidates ??
        impact.candidates,
    ),
    contradictions: asRecords(
      reviewContext.contradictions ?? impact.contradictions ?? impact.conflicts,
    ),
    proposedChanges: asRecords(
      impact.proposedChanges ?? impact.proposed_changes,
    ),
    probes: asRecords(validation.probeResults ?? impact.probes),
    evidenceIds,
    impactedIds: asStrings(
      impact.impactedDocumentIds ?? impact.impacted_document_ids,
    ),
    warnings: asStrings(reviewContext.warnings ?? impact.warnings),
  };
}

/** Where an agent's promotion came from, when the review is one. */
export interface PromotionOrigin {
  sessionId: string;
  findingEventIds: string[];
  targetLayers: string[];
}

export function promotionOrigin(impact: unknown): PromotionOrigin | null {
  const request = asRecord(asRecord(impact).promotionRequest);
  const sessionId =
    typeof request.sessionId === "string" ? request.sessionId : "";
  if (!sessionId) return null;
  return {
    sessionId,
    findingEventIds: asStrings(request.evidenceEventIds),
    targetLayers: asStrings(asRecord(request.targetScope).knowledgeLayers),
  };
}

/**
 * What the proposal says about contradictions with approved knowledge. An
 * agent's promotion states when nobody compared them, which is not the same
 * as finding none.
 */
export function contradictionsChecked(impact: unknown): boolean {
  const conflicts = asRecord(
    asRecord(asRecord(impact).promotionRequest).conflicts,
  );
  return conflicts.status !== "NOT_EVALUATED";
}

const LOCATOR_WORDS: ReadonlyArray<[key: string, word: string]> = localized(
  () => [
    ["page", t("página")],
    ["slide", t("diapositiva")],
    ["table", t("tabla")],
    ["paragraph", t("párrafo")],
    ["start_line", t("línea")],
  ],
);

/** Where a passage is, in words; null when only technical data says it. */
export function locatorText(value: unknown): string | null {
  const locator = asRecord(value);
  const places = LOCATOR_WORDS.flatMap(([key, word]) => {
    const at = locator[key];
    return typeof at === "string" || typeof at === "number"
      ? [`${word} ${at}`]
      : [];
  });
  if (!places.length) return null;
  const text = places.join(", ");
  return text[0]!.toUpperCase() + text.slice(1);
}
