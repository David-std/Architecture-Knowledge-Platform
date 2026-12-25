import { createHash } from "node:crypto";
import type {
  SourcePassageCandidate,
  SourceReaderObservation,
} from "@akp/contracts";
import {
  QueryConditionedSemanticEvidenceReader,
  contextualEvidenceSpanText,
  dateYearEvidenceMatches,
  explicitYearBindingsMatch,
  explicitYearValues,
  queryAnswerCues,
  quantitativeEvidenceMatches,
  quantityMeasureScopeMatches,
  type QueryConditionedEvidenceVerifier,
} from "@akp/retrieval";

import {
  locateOriginalSourceSpan,
  locateOriginalSourceSpanFromAnchors,
} from "./original-source-span.js";

export interface SourceOriginalObservationWindow {
  readonly sourceArtifactId: string;
  readonly unitKey: string;
  readonly sourceSha256: string;
  readonly originalUtf8Bytes: Uint8Array;
  readonly startUtf16: number;
  readonly endUtf16: number;
}

function verifiedWindow(
  candidate: SourcePassageCandidate,
  window: SourceOriginalObservationWindow,
) {
  try {
    const digest = (value: string | Uint8Array) =>
      createHash("sha256").update(value).digest("hex");
    if (
      window.sourceArtifactId !== candidate.sourceArtifactId ||
      window.unitKey !== candidate.unitKey ||
      window.sourceSha256 !== candidate.sourceSha256 ||
      window.originalUtf8Bytes.byteLength > 2_000_000 ||
      digest(window.originalUtf8Bytes) !== candidate.sourceSha256 ||
      digest(candidate.body) !== candidate.bodySha256
    )
      return null;
    const original = new TextDecoder("utf-8", { fatal: true }).decode(
      window.originalUtf8Bytes,
    );
    const anchor =
      locateOriginalSourceSpan(original, candidate.body) ??
      locateOriginalSourceSpanFromAnchors(original, candidate.body);
    const { startUtf16: start, endUtf16: end } = window;
    if (
      !anchor ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end > original.length ||
      start > anchor.startUtf16 ||
      end < anchor.endUtf16 ||
      anchor.startUtf16 - start > 512 ||
      end - anchor.endUtf16 > 512
    )
      return null;
    const boundary = (offset: number) =>
      !(
        offset > 0 &&
        offset < original.length &&
        original.charCodeAt(offset - 1) >= 0xd800 &&
        original.charCodeAt(offset - 1) <= 0xdbff &&
        original.charCodeAt(offset) >= 0xdc00 &&
        original.charCodeAt(offset) <= 0xdfff
      );
    if (!boundary(start) || !boundary(end)) return null;
    const passage = original.slice(start, end);
    return {
      passage,
      evidenceFrame: {
        kind: "RAW_ORIGINAL" as const,
        sourceSha256: candidate.sourceSha256,
        startUtf16: start,
        endUtf16: end,
        windowSha256: digest(passage),
      },
    };
  } catch {
    return null;
  }
}

/**
 * Uses the already-installed query-conditioned Reader on exact, verified
 * SOURCE unit bodies or explicitly rebound raw-original windows. Retrieval
 * identity and hashes remain unchanged; window-relative spans carry a distinct
 * original evidence frame. An observation cannot make an assertion admissible.
 * In particular, a proposed SUPPORTS does not license Writer or citations.
 */
export async function observeSourcePassageEvidence(
  query: string,
  candidates: readonly SourcePassageCandidate[],
  verifier?: QueryConditionedEvidenceVerifier,
  originalWindows?: readonly SourceOriginalObservationWindow[],
): Promise<SourceReaderObservation[]> {
  const selected = candidates.slice(0, 3);
  const views = selected.map((candidate, i) =>
    originalWindows
      ? originalWindows[i]
        ? verifiedWindow(candidate, originalWindows[i]!)
        : null
      : { passage: candidate.body, evidenceFrame: undefined },
  );
  if (
    (originalWindows && originalWindows.length !== candidates.length) ||
    views.some((view) => !view)
  )
    return selected.map((candidate) => ({
      sourceArtifactId: candidate.sourceArtifactId,
      unitKey: candidate.unitKey,
      status: "STRUCTURALLY_REJECTED" as const,
      reasonCode: "SOURCE_ORIGINAL_WINDOW_INVALID" as const,
      admitted: false as const,
    }));
  if (!verifier) {
    return selected.map((candidate, i) => ({
      sourceArtifactId: candidate.sourceArtifactId,
      unitKey: candidate.unitKey,
      status: "NOT_CONFIGURED",
      reasonCode: "READER_NOT_CONFIGURED",
      ...(views[i]!.evidenceFrame
        ? { evidenceFrame: views[i]!.evidenceFrame }
        : {}),
      admitted: false,
    }));
  }
  const reader = new QueryConditionedSemanticEvidenceReader({
    verifier,
    timeoutMs: 5000,
  });
  const cues = queryAnswerCues(query);
  const results: SourceReaderObservation[] = [];
  // The existing Reader batch shares one deadline across all three
  // candidates, preserving per-candidate source-bound decisions.
  const decisions = await reader.readBatch(
    selected.map((candidate, i) => ({
      query,
      candidateKey:
        "source:" + candidate.sourceArtifactId + ":" + candidate.unitKey,
      title: candidate.headingPath.at(-1) ?? "",
      headingPath: candidate.headingPath,
      passage: views[i]!.passage,
      unitType: candidate.unitType,
      parentUnitType: null,
      documentType: "source-projection",
    })),
  );
  for (const [index, candidate] of selected.entries()) {
    const passage = views[index]!.passage;
    const base = {
      sourceArtifactId: candidate.sourceArtifactId,
      unitKey: candidate.unitKey,
      ...(views[index]!.evidenceFrame
        ? { evidenceFrame: views[index]!.evidenceFrame }
        : {}),
      admitted: false as const,
    };
    const decision = decisions[index]!;
    const verdict = decision.verdict;
    if (
      verdict.kind === "INSUFFICIENT" ||
      verdict.kind === "RELATED_NOT_ANSWERING"
    ) {
      results.push({
        ...base,
        status: "INSUFFICIENT",
        reasonCode: decision.reason.startsWith("SEMANTIC_READER_ERROR:")
          ? "READER_MALFORMED_OR_TIMEOUT"
          : "READER_INSUFFICIENT",
      });
      continue;
    }
    const quote = verdict.quote;
    const evidence = contextualEvidenceSpanText(passage, quote);
    const span = {
      startOffset: quote.startOffset,
      endOffset: quote.endOffset,
    };
    let reasonCode:
      | "READER_SOURCE_SPAN_VALID"
      | "READER_CONTRADICTION_SOURCE_SPAN_VALID"
      | "SOURCE_EXPLICIT_YEAR_MISSING"
      | "SOURCE_QUANTITY_UNVERIFIED"
      | "SOURCE_YEAR_VALUE_UNVERIFIED"
      | "SOURCE_NON_ASSERTION"
      | "SOURCE_REQUIRED_FACT_MISSING" =
      verdict.kind === "ANSWERS"
        ? "READER_SOURCE_SPAN_VALID"
        : "READER_CONTRADICTION_SOURCE_SPAN_VALID";
    if (
      !evidence.valueText.trim() ||
      /[?？؟]\s*$/u.test(evidence.valueText.trim())
    ) {
      reasonCode = "SOURCE_NON_ASSERTION";
    } else if (
      !explicitYearBindingsMatch(evidence.scopedText, query) ||
      explicitYearValues(query).some(
        (year) => !explicitYearValues(evidence.scopedText).includes(year),
      )
    ) {
      reasonCode = "SOURCE_EXPLICIT_YEAR_MISSING";
    } else if (verdict.kind === "ANSWERS") {
      const literal =
        verdict.answerEvidence?.kind === "LITERAL" &&
        verdict.answerEvidence.valueSpan
          ? passage.slice(
              verdict.answerEvidence.valueSpan.startOffset,
              verdict.answerEvidence.valueSpan.endOffset,
            )
          : null;
      if (
        cues.includes("QUANTITY") &&
        (literal === null ||
          !quantityMeasureScopeMatches(query, evidence.scopedText) ||
          !quantitativeEvidenceMatches(literal, query, evidence.scopedText))
      ) {
        reasonCode = "SOURCE_QUANTITY_UNVERIFIED";
      } else if (
        cues.includes("DATE_YEAR") &&
        (literal === null || !dateYearEvidenceMatches(literal, query))
      ) {
        reasonCode = "SOURCE_YEAR_VALUE_UNVERIFIED";
      }
    }
    const rejected = !reasonCode.startsWith("READER_");
    results.push({
      ...base,
      status: rejected
        ? "STRUCTURALLY_REJECTED"
        : verdict.kind === "ANSWERS"
          ? "READER_PROPOSED_SUPPORT"
          : "READER_PROPOSED_CONTRADICTION",
      reasonCode,
      ...(rejected ? {} : { evidenceSpan: span }),
    });
  }
  return results;
}
