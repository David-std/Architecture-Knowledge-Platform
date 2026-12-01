#!/usr/bin/env python3
"""G58: inspectable benchmark lineage, not a product release decision.

Compare S2 source-quote *retrieval* benchmarks and current S2 search/Writer
stages without mixing metrics, gold type, datasets or authorization policy.
All private inputs remain local; outputs are aggregate-only SHA-bound JSON.
"""
from __future__ import annotations

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path


def sha_file(path: Path) -> str:
    return sha256(path.read_bytes()).hexdigest()


def sha_text(text: str) -> str:
    return sha256(text.encode("utf-8")).hexdigest()


def json_file(path: Path) -> dict:
    obj = json.loads(path.read_text("utf-8"))
    if not isinstance(obj, dict):
        raise ValueError("INVALID_AGGREGATE_FORMAT")
    return obj


def json_rows(path: Path) -> list[dict]:
    with path.open("r", encoding="utf-8") as f:
        values = [json.loads(line) for line in f if line.strip()]
    if not all(isinstance(x, dict) for x in values):
        raise ValueError("INVALID_PRIVATE_ROWS")
    return values


def check(value: bool, code: str) -> None:
    if not value:
        raise ValueError("G58_INCOMPATIBLE_FROZEN_EVIDENCE:" + code)


def percent(n: int, total: int) -> float:
    if total <= 0 or n < 0 or n > total:
        raise ValueError("RATE_DENOMINATOR_INVALID")
    return round(100.0 * n / total, 2)


def current_funnel(rows: list[dict]) -> dict:
    by_group = {}
    group_keys = ("all", "en", "es")
    for key in group_keys:
        group = [
            r for r in rows
            if key == "all" or r["language"] == key
        ]
        if not group and key != "all":
            continue
        pos = [r for r in group if r["category"] == "ANSWERABLE_EXPLICIT"]
        neg = [r for r in group if r["category"] == "NOT_ANSWERABLE"]
        amb = [r for r in group if r["category"] == "AMBIGUOUS"]
        visible = [r for r in pos if r["referenceQuoteVisible"] is True]
        admitted = [r for r in group if r["applicationAdmittedHits"] > 0]
        pair = [
            r for r in visible if r["applicationAdmittedHits"] > 0
        ]
        omitted = [
            r for r in visible if r["applicationAdmittedHits"] == 0
        ]
        invalid = [
            r for r in group if r["writerStatus"] == "REJECTED"
        ]
        check(len(group) == len(pos) + len(neg) + len(amb), "ROW_PARTITION_" + key)
        by_group[key] = {
            "questions": len(group),
            "provisionalSourcePositiveQuestions": len(pos),
            "provisionalSourceNegativeQuestions": len(neg),
            "provisionalSourceAmbiguousQuestions": len(amb),
            "http200": sum(r["httpStatus"] == 200 for r in group),
            "searchAnyAdmittedQuestions": len(admitted),
            "searchAnyAdmittedRateOfAllQuestionsPct": percent(len(admitted), len(group)),
            "positiveLiteralReferenceVisibleTop4": len(visible),
            "positiveLiteralQuoteVisibilityRatePct": percent(len(visible), len(pos)),
            "positiveVisibleAndSomeHitAdmitted": len(pair),
            "positiveVisibleButNoSearchAdmission": len(omitted),
            "positiveNotVisibleTop4": len(pos) - len(visible),
            "positiveSomeHitAdmitted": sum(r["applicationAdmittedHits"] > 0 for r in pos),
            "negativeSomeHitAdmitted": sum(r["applicationAdmittedHits"] > 0 for r in neg),
            "writerStructurallyRejected": len(invalid),
            "writerStructurallyValid": len(group) - len(invalid),
            "positiveFormalAffirmativesNotValidatedAsTruth": sum(
                r["formalAffirmative"] is True for r in pos
            ),
            "positiveFormalAffirmativeCitationQuoteProxy": sum(
                r["affirmativeQuoteCitationProxy"] is True for r in pos
            ),
            "negativeFormalAffirmativesRequireReview": sum(
                r["formalAffirmative"] is True for r in neg
            ),
            "ambiguousFormalAffirmativesRequireReview": sum(
                r["formalAffirmative"] is True for r in amb
            ),
            "writerExecutedOnExploratoryNotProductAdmitted": all(
                r["notProductAdmittedContext"] is True for r in group
            ),
        }
    return by_group


def build(root: Path) -> dict:
    p = root / "reports/local"
    q = p / "s2-qdrant-1162-hybrid-frozen215-20261102"
    rf = p / "s2-ragflow-100rc3-full-corpus-20261102"
    g17 = p / "s2-g17-native-lexical-20261103"
    g35 = p / "s2-g35-real215-query-window-20261105"
    g36 = p / "s2-g36-dev200-current-20261106"
    g42 = p / "s2-g42-preflight-20261106"
    paths = {
        "qdrantQuote215": q / "paired-quote-v1.json",
        "qdrantDetails215": q / "aggregate-only.json",
        "ragflow215": rf / "ragflow-215-aggregate.json",
        "ragflowKeyword215": rf / "ragflow-215-keyword-hybrid-aggregate.json",
        "nativeLexical215": g17 / "G17-PARTIAL-VS-CONJUNCTIVE-OFFLINE-AGGREGATE.json",
        "g35Writer16": g35 / "G35-32-PAIRED-QWEN-SUMMARY.json",
        "g35Quote215": g35 / "G35-REAL215-QUOTE-RESULT.json",
        "g36Report200": g36 / "G36-200-NATIVE-WRITER-POSTREVIEW.json",
        "g36Http200": g36 / "G36-200-NATIVE-HTTP-PRIVATE.jsonl",
        "g36Posthoc200": g36 / "G36-200-PRIVATE-AFTER-REVIEW-PER-CASE.jsonl",
        "g36Blind200": g36 / "G36-200-BLIND-FULL-ANSWER-REVIEWER-PACKET.jsonl",
        "g36BlankSheet": g36 / "G36-200-BLIND-REVIEWER-VERDICTS-TO-FILL.csv",
        "g36BlindReceipt": g36 / "G36-200-BLIND-REVIEW-PACKET-RECEIPT.json",
        "g37RankGate200": g36 / "G37-CAUSAL-DIAGNOSIS.json",
        "g57Pilot12": g42 / "G57-ORIGINAL-QUOTE-12-AUTO-SCORE-20261107.json",
    }
    evidence_sha = {name: sha_file(path) for name, path in paths.items()}
    Q = json_file(paths["qdrantQuote215"])
    Q2 = json_file(paths["qdrantDetails215"])
    R = json_file(paths["ragflow215"])
    RH = json_file(paths["ragflowKeyword215"])
    L = json_file(paths["nativeLexical215"])
    G35 = json_file(paths["g35Writer16"])
    G35Q = json_file(paths["g35Quote215"])
    D = json_file(paths["g36Report200"])
    g37 = json_file(paths["g37RankGate200"])
    w = json_file(paths["g36BlindReceipt"])
    G57 = json_file(paths["g57Pilot12"])
    check(
        Q.get("schema") == "akp.s2.external-retrieval-paired-human-quote-v1"
        and Q.get("question_count") == 215
        and Q.get("same_verified_source_originals") == 12
        and Q.get("posthoc_quote_proxy_only") is True
        and Q.get("not_model_answer_accuracy") is True
        and Q.get("production_admission") is False,
        "QDRANT_SCOPE",
    )
    q = Q["groups"]["all"]
    check(q == {
        "answerable_questions": 93,
        "baseline_hit": 69,
        "qdrant_quote_union": 83,
        "haystack_quote_union": 77,
        "e5_quote_union": 81,
        "lexical_quote_union": 80,
        "bm25_quote_union": 77,
        "qdrant_haystack_same_window": 52,
    }, "QDRANT_QUOTE_METRIC_VALUES")
    check(
        Q2.get("frozen_captured_questions") == 215
        and Q2.get("frozen_authorized_originals") == 12
        and Q2.get("frozen_1100_codepoint_windows") == 2057
        and Q2.get("writer_inference_executed") is False
        and Q2.get("production_admission") is False,
        "QDRANT_CANDIDATE_ONLY",
    )
    check(
        R.get("all_cases_completed") == 215
        and R.get("corpus_originals") == 12
        and R.get("cases_answerable") == 93
        and R.get("cases_not_answerable") == 122
        and R.get("answer_quality_verified") is False
        and RH.get("all_cases_completed") == 215
        and RH.get("positive_quote_metrics", {}).get("writer_plus_ragflow_top1_hits") == 78
        and R.get("positive_quote_metrics", {}).get("writer_plus_ragflow_top1_hits") == 78
        and R.get("negative_question_response_quality_not_evaluated") is True,
        "RAGFLOW_RETRIEVAL_ONLY",
    )
    check(
        L.get("cohortSize") == 215
        and L.get("positiveCount") == 93
        and L.get("negativeCount") == 122
        and L.get("originalsVerified") == 12
        and L.get("byGroup", {}).get("all", {}).get("NATIVE_OR_PARTIAL_TOP1", {}).get(
            "literalGoldQuotePositiveHitsWriterPlusWindow"
        ) == 80
        and L.get("G17NoActualSQL_OR_Executed") is True
        and L.get("G17NoLLMOrAnswerEvaluation") is True,
        "LEXICAL_OFFLINE_SELECTOR_ONLY",
    )
    check(
        G35Q.get("all", {}).get("positive") == 93
        and G35Q["all"]["positiveQuoteBaseline"] == 69
        and G35Q["all"]["positiveQuoteAugmented"] == 78
        and G35Q.get("claimEntailmentMeasured") is False
        and G35Q.get("authHttpRerun") is False
        and G35.get("cases") == 16
        and G35.get("realPinnedQwenCalls") == 32
        and G35.get("acceptedAnswerTruthNotVerified") is True
        and G35.get("sameCaseSourceModelAndPromptExceptOneWindow") is True,
        "G35_SOURCE_VS_WRITER",
    )
    baseline = G35["byArm"]["ORIGINAL_SECTIONS"]
    augmented = G35["byArm"]["PLUS_QUERY_WINDOW"]
    check(
        baseline["positive"] == augmented["positive"] == 8
        and baseline["negative"] == augmented["negative"] == 8
        and baseline["structurallyValid"] == 16
        and augmented["structurallyValid"] == 13
        and baseline["acceptedPositiveAffirmative"] == 8
        and augmented["acceptedPositiveAffirmative"] == 5
        and baseline["negativeFormalAbstentions"] == augmented["negativeFormalAbstentions"] == 8,
        "G35_PAIRED_WRITER_STAGE_REGRESSION",
    )

    B = json_rows(paths["g36Blind200"])
    H = json_rows(paths["g36Http200"])
    A = json_rows(paths["g36Posthoc200"])
    check(
        len(B) == len(H) == len(A) == 200
        and w.get("questions") == 200
        and w.get("sourceOriginals") == 34
        and w.get("blindJsonlSha256") == evidence_sha["g36Blind200"]
        and w.get("emptyReviewSheetSha256") == evidence_sha["g36BlankSheet"]
        and w.get("humanIndependentGoldCertified") is False
        and w.get("sourceNotProductAdmitted") is True,
        "G36_BLIND_COHORT",
    )
    bm = {r["caseId"]: r for r in B}
    hm = {r["taskId"]: r for r in H}
    am = {r["taskId"]: r for r in A}
    check(len(bm) == len(hm) == len(am) == 200 and set(bm) == set(hm) == set(am),
          "G36_CASE_IDENTITY_COLLISION")
    for cid, b in bm.items():
        h, a = hm[cid], am[cid]
        check(
            b["language"] == h["language"] == a["language"]
            and b["questionSha256"] == h["questionSha256"] == sha_text(b["question"])
            and h["status"] == a["httpStatus"] == 200
            and h.get("shadow", {}).get("gateAccepted") is False
            and len(h["responseRaw"]["hits"]) == a["applicationAdmittedHits"]
            and len(h["responseRaw"]["exploratoryHits"]) == 10
            and a["verifiedExploratoryPassages"] == 4
            and a["notProductAdmittedContext"] is True
            and a["humanWholeAnswerTruthVerified"] is False,
            "G36_CASE_STAGE_INTEGRITY",
        )
    by_group = current_funnel(A)
    overall = by_group["all"]
    check(
        overall["questions"] == 200
        and overall["provisionalSourcePositiveQuestions"] == 126
        and overall["provisionalSourceNegativeQuestions"] == 66
        and overall["provisionalSourceAmbiguousQuestions"] == 8
        and overall["http200"] == 200
        and overall["searchAnyAdmittedQuestions"] == 58
        and overall["positiveLiteralReferenceVisibleTop4"] == 77
        and overall["positiveVisibleButNoSearchAdmission"] == 73
        and overall["writerStructurallyRejected"] == 41
        and overall["positiveFormalAffirmativesNotValidatedAsTruth"] == 80
        and overall["negativeFormalAffirmativesRequireReview"] == 27
        and by_group["en"]["searchAnyAdmittedQuestions"] == 9
        and by_group["es"]["searchAnyAdmittedQuestions"] == 49,
        "G36_AGGREGATE_METRIC_VALUES",
    )
    check(
        D.get("taskCount") == 200
        and D.get("sourceOriginals") == 34
        and D.get("oldProvisionalAIReferenceNotIndependentHuman") is True
        and D.get("nativeExploratoryWriterNOTCurrentProductionAdmitted") is True
        and D.get("humanWholeAnswerSufficiencyAdjudicated") is False
        and D["overall"]["nativeHitsAdmittedNonempty"] == 58
        and D["overall"]["positiveReferenceQuoteVisibleInExperimentalContext"] == 77
        and D.get("releaseGateAccepted") is False,
        "G36_PUBLIC_SUMMARY_CONSISTENCY",
    )
    check(
        g37.get("schema") == "akp.s2.g37-retrospective-causal-rank-admission.v1"
        and g37.get("oldAIGoldOnlyUsedPostRanking") is True
        and g37["all"]["positiveGoldDocAtTop10"] == 99
        and g37["all"]["positiveGoldQuoteAtTop10"] == 81
        and g37["all"]["positiveGoldQuoteTop4"] == 77
        and g37["all"]["goldTop4ButNothingAdmitted"] == 73
        and g37["byLanguage"]["en"]["goldTop4ButNothingAdmitted"] == 49
        and g37["byLanguage"]["es"]["goldTop4ButNothingAdmitted"] == 24
        and sum(g37["all"]["top1Reason"].values()) == 200
        and sum(g37["all"]["allCandidateReasons"].values()) == 12800,
        "G37_RANK_AND_ADMISSION",
    )
    check(
        G57.get("observedCases") == 12
        and G57["byStratum"]["all"].get("ORIGINAL_EXACT_QUOTE_CANDIDATE") == 10
        and G57["byStratum"]["all"].get("MODEL_ABSTAINED") == 1
        and G57["byStratum"]["all"].get("MODEL_INVALID_QUOTE") == 1
        and G57.get("referenceLabelsAIProvisional") is True
        and G57.get("quotePresenceIsNotFullAnswerSemanticTruth") is True,
        "G57_PROVENANCE_NOT_ENTAILMENT",
    )

    return {
        "schema": "akp.s2.g58.benchmark-comparability-and-stage-funnel.v1",
        "frozenInputSha256": evidence_sha,
        "historical215": {
            "corpus": "12 original publisher engineering documents",
            "questions": 215,
            "sourceOnlyPositiveReferenceQuestions": 93,
            "sourceOnlyNegativeReferenceQuestions": 122,
            "evaluatedMetric": "LITERAL_SOURCE_QUOTE_PRESENT_IN_ORIGINAL_WRITER_CONTEXT_PLUS_ONE_RETRIEVED_CHUNK",
            "writerOriginalQuotePresence": 69,
            "sourceQuotePresenceByMethodOneExtra": {
                "AKP_BM25_HAYSTACK": 77,
                "AKP_NATIVE_LEXICAL": 80,
                "AKP_E5": 81,
                "QDRANT_HYBRID": 83,
                "RAGFLOW_DEFAULT": 78,
                "RAGFLOW_KEYWORD_TRUE": 78,
            },
            "differentChunkingAndEmbeddings": True,
            "allRetrievalOutputQualityNotVerifiedAsAnswer": True,
            "negativeAnswerSafetyNotMeasured": True,
            "g35SameCasesWriterPairedDiagnostic16": {
                "realProviderCalls": 32,
                "baselineStructurallyValidOf16": 16,
                "withExtraWindowStructurallyValidOf16": 13,
                "baselinePositiveFormalAffirmativeOf8": 8,
                "withExtraWindowPositiveFormalAffirmativeOf8": 5,
                "negativeFormalAbstentionsInEachArmOf8": 8,
                "semanticAnswerTruthNotMeasured": True,
                "selectionConditionalNotRepresentative": True,
            },
        },
        "current200": {
            "corpus": "34 original owner-Obsidian family-disjoint documents, not publisher corpus",
            "questions": 200,
            "labelOrigin": "AI-provisional, no independently verified full-answer gold",
            "searchMode": "CURRENT_NATIVE_HTTP_SHADOW_READER_DISABLED",
            "writerMode": "REAL_PINNED_QWEN_FROM_SHA_BOUND_EXPLORATORY_NOT_PRODUCT_ADMITTED_TOP4",
            "byGroup": by_group,
            "rankingAndGate": {
                "positiveWithReferenceLiteralInTop10": g37["all"]["positiveGoldQuoteAtTop10"],
                "positiveWithReferenceLiteralInTop4": g37["all"]["positiveGoldQuoteTop4"],
                "positiveQuoteVisibleButNoAdmittedSearch": g37["all"]["goldTop4ButNothingAdmitted"],
                "top1SupportReasonByClass": g37["all"]["top1Reason"],
                "all64CandidateReasons": g37["all"]["allCandidateReasons"],
            },
        },
        "recentModelQuote12": {
            "population": "12 case-provisional-source-labels, 12 different families",
            "exactSourceLiteralCitations": 10,
            "positiveGroupExactQuotesOf6": 5,
            "negativeGroupExactQuotesOf6": 5,
            "modelsAbstained": 1,
            "modelInvalidQuotes": 1,
            "fullAnswerCorrectnessNotEstablished": True,
        },
        "comparisonGuardrails": {
            "the215And200CohortsAreNotTheSameQuestions": True,
            "the215And200CorporaAreDifferent": True,
            "the215And200DenominatorsDiffer": True,
            "the215RetrievalAnd200AdmissionMetricsAreDifferent": True,
            "the200WriterWasNotFedWithProductAdmittedContext": True,
            "aRealQuoteIsNotSemanticEntailment": True,
            "currentProductPrecisionAndRealFARUnmeasured": True,
            "rateComparisonAcrossThoseMetricsForbidden": True,
            "humanCertificationNotRequiredForDevelopment": True,
        },
        "decision": "DIFFERENT_STAGES_VALID_RETRIEVAL_RESULTS_NO_END_TO_END_RELEASE_INFERENCE",
        "productionDefaultsChanged": False,
        "releaseGateAccepted": False,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    a = parser.parse_args()
    result = build(a.root)
    with a.output.open("x", encoding="utf-8") as f:
        json.dump(result, f, indent=2, ensure_ascii=False, sort_keys=True)
        f.write("\n")
    print(
        "G58_BENCHMARK_RECONCILIATION "
        + json.dumps(
            {
                "retrieval215QuotePresenceByMethod": result["historical215"][
                    "sourceQuotePresenceByMethodOneExtra"
                ],
                "g35WriterAcceptedPositive": result["historical215"][
                    "g35SameCasesWriterPairedDiagnostic16"
                ]["withExtraWindowPositiveFormalAffirmativeOf8"],
                "current200Admission": result["current200"]["byGroup"]["all"][
                    "searchAnyAdmittedQuestions"
                ],
                "current200PositiveVisibleButUnadmitted": result["current200"][
                    "byGroup"
                ]["all"]["positiveVisibleButNoSearchAdmission"],
                "current200NegativeFormalAffirmatives": result["current200"][
                    "byGroup"
                ]["all"]["negativeFormalAffirmativesRequireReview"],
                "answerAccuracyNotMeasured": True,
                "comparability": "DIFFERENT_COHORT_DIFFERENT_METRIC",
                "releaseGateAccepted": False,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
