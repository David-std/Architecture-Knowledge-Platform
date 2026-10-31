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

/**
 * Uses the already-installed query-conditioned Reader on exact, verified
 * SOURCE unit bodies. An observation cannot make an assertion admissible.
 * In particular, a proposed SUPPORTS does not license Writer or citations.
 */
export async function observeSourcePassageEvidence(
  query: string,
  candidates: readonly SourcePassageCandidate[],
  verifier?: QueryConditionedEvidenceVerifier,
): Promise<SourceReaderObservation[]> {
  const selected = candidates.slice(0, 3);
  if (!verifier) {
    return selected.map((candidate) => ({
      sourceArtifactId: candidate.sourceArtifactId,
      unitKey: candidate.unitKey,
      status: "NOT_CONFIGURED",
      reasonCode: "READER_NOT_CONFIGURED",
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
    selected.map((candidate) => ({
      query,
      candidateKey:
        "source:" + candidate.sourceArtifactId + ":" + candidate.unitKey,
      title: candidate.headingPath.at(-1) ?? "",
      headingPath: candidate.headingPath,
      passage: candidate.body,
      unitType: candidate.unitType,
      parentUnitType: null,
      documentType: "source-projection",
    })),
  );
  for (const [index, candidate] of selected.entries()) {
    const base = {
      sourceArtifactId: candidate.sourceArtifactId,
      unitKey: candidate.unitKey,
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
    const evidence = contextualEvidenceSpanText(candidate.body, quote);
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
          ? candidate.body.slice(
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
