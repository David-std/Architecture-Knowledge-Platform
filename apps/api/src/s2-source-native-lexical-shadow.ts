import { createHash } from "node:crypto";
import {
  selectS2NativeLexicalWindow,
  type S2NativeLexicalWindowCandidate,
  type S2PreviouslyAdmittedWindow,
} from "@akp/retrieval";

/**
 * Diagnostic-only computation over originals that the authenticated SOURCE
 * route already resolved, checksum-verified and authorized. It neither
 * changes the Writer context nor creates any authorization/claim verdict.
 */
export interface S2NativeSourceShadowInput {
  readonly caseSha256: string;
  readonly question: string;
  readonly sources: readonly {
    readonly vaultId: string;
    readonly sourceId: string;
    readonly artifactRevision: string;
    readonly sourceSha256: string;
    readonly originalText: string;
    readonly existingStartUtf16: number;
    readonly existingEndUtf16: number;
    readonly existingText: string;
  }[];
}

export interface S2PrivateNativeSourceShadowObservation {
  readonly schemaVersion: "akp.s2.source-native-lexical-shadow.v1";
  readonly caseSha256: string;
  readonly verifiedSourceReferences: number;
  readonly sourceWindowCandidateCount: number;
  readonly selectedCandidateSha256: string | null;
  readonly selectedDistinctTerms: number | null;
  readonly originalOnly: true;
  readonly candidateOnly: true;
  readonly sourceAuthorizationRecheckedAfterModel: true;
  readonly humanClaimGoldVerified: false;
  readonly productionAdmission: false;
  readonly releaseGateAccepted: false;
}
export type S2PrivateNativeSourceShadowSink = (
  observation: S2PrivateNativeSourceShadowObservation,
) => void | Promise<void>;

const digest = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");
const HASH = /^[a-f0-9]{64}$/u;

/**
 * Never accepts unverified client-side source references: this function is
 * deliberately called only after the existing raw-SOURCE custody boundary.
 */
export function observeS2NativeSourceLexicalShadow(
  input: S2NativeSourceShadowInput,
): Omit<
  S2PrivateNativeSourceShadowObservation,
  "sourceAuthorizationRecheckedAfterModel"
> {
  if (
    !input ||
    !HASH.test(input.caseSha256) ||
    typeof input.question !== "string" ||
    !Array.isArray(input.sources) ||
    input.sources.length < 1 ||
    input.sources.length > 4
  ) {
    throw new Error("S2_NATIVE_SOURCE_SHADOW_INPUT_INVALID");
  }
  // Several projected units may refer to the same approved original.
  // Treat all its previously supplied windows as one exclusion set; otherwise
  // a second reference can rediscover evidence already supplied by the first.
  const groups = new Map<
    string,
    {
      source: S2NativeSourceShadowInput["sources"][number];
      existingWindows: S2PreviouslyAdmittedWindow[];
    }
  >();
  for (const item of input.sources) {
    const identity = JSON.stringify([
      item.vaultId,
      item.sourceId,
      item.artifactRevision,
      item.sourceSha256,
    ]);
    const existing = groups.get(identity);
    if (existing && existing.source.originalText !== item.originalText) {
      throw new Error("S2_NATIVE_SHADOW_DUPLICATE_SOURCE_DRIFT");
    }
    const group: {
      source: S2NativeSourceShadowInput["sources"][number];
      existingWindows: S2PreviouslyAdmittedWindow[];
    } = existing ?? { source: item, existingWindows: [] };
    group.existingWindows.push({
      scopeId: item.vaultId,
      revision: item.artifactRevision,
      sourceSha256: item.sourceSha256,
      startUtf16: item.existingStartUtf16,
      endUtf16: item.existingEndUtf16,
      text: item.existingText,
    });
    groups.set(identity, group);
  }

  let best: S2NativeLexicalWindowCandidate | null = null;
  let found = 0;
  for (const [, group] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const item = group.source;
    const result = selectS2NativeLexicalWindow({
      question: input.question,
      scopeId: item.vaultId,
      authorizedOriginals: [
        {
          documentId: item.sourceId,
          scopeId: item.vaultId,
          revision: item.artifactRevision,
          sourceSha256: item.sourceSha256,
          originalText: item.originalText,
        },
      ],
      existingWindows: group.existingWindows,
    });
    if (result.status === "NO_CANDIDATE") continue;
    found++;
    if (
      best === null ||
      result.candidate.distinctQuestionTerms > best.distinctQuestionTerms ||
      (result.candidate.distinctQuestionTerms === best.distinctQuestionTerms &&
        result.candidate.candidateId < best.candidateId)
    ) {
      best = result.candidate;
    }
  }

  return {
    schemaVersion: "akp.s2.source-native-lexical-shadow.v1",
    caseSha256: input.caseSha256,
    verifiedSourceReferences: input.sources.length,
    sourceWindowCandidateCount: found,
    selectedCandidateSha256: best ? digest(best.candidateId) : null,
    selectedDistinctTerms: best?.distinctQuestionTerms ?? null,
    originalOnly: true,
    candidateOnly: true,
    humanClaimGoldVerified: false,
    productionAdmission: false,
    releaseGateAccepted: false,
  };
}
