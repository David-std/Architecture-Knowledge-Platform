#!/usr/bin/env python3
"""G50 owner-selected AUTOMATED-ONLY S2 evidence matrix, not release admission.

Combines existing immutable DEV evidence and an author-constructed oracle.
No human certificate required. Provisional labels, model judges and literal
quotes can NOT substitute for actual end-to-end factual precision/FAR.
No private questions or SOURCE strings are loaded or written.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path


def load(path: Path) -> dict:
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError("INVALID_AGGREGATE")
    return value


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def wilson(k: int, n: int, z: float = 1.959963984540054) -> tuple[float, float]:
    if not isinstance(k, int) or not isinstance(n, int) or n <= 0 or k < 0 or k > n:
        raise ValueError("INVALID_WILSON_INPUT")
    p = k / n
    s = z * z
    denominator = 1 + s / n
    center = (p + s / (2 * n)) / denominator
    radius = z * math.sqrt(p * (1 - p) / n + s / (4 * n * n)) / denominator
    return (max(0, center - radius), min(1, center + radius))


def evaluate(paths: dict[str, Path]) -> dict:
    data = {name: load(path) for name, path in paths.items()}
    g47, g48, g49, g44, g45 = (
        data["g47"], data["g48"], data["g49"], data["g44"], data["g45"]
    )
    if (
        g47.get("schema") != "akp.s2.g47.automated-frozen-answer-proxy-audit.v1"
        or g47.get("queries") != 200
        or g47.get("sourceExcerptsShaVerified") != 800
        or g47["classification"].get("releaseGateAccepted") is not False
        or g47["classification"].get("fullAnswerSemanticCorrectnessMeasured") is not False
        or g48.get("schema") != "akp.s2.g48.automated-model-judge-postrun-scoring.v1"
        or g48["overall"].get("samples") != 24
        or g48.get("releaseGateAccepted") is not False
        or g48.get("modelFamilyIndependentFromWriter") is not False
        or g48.get("exactCrossModelSemanticTruthKnown") is not False
        or g49.get("schema") != "akp.s2.g49.synthetic-direct-relation-real-qwen-results.v1"
        or g49["overall"].get("cases") != 16
        or g49.get("releaseGateAccepted") is not False
        or g44.get("schema") != "akp.s2.g44.real-context-writer-postrun-audit.v1"
        or g44.get("sampleCount") != 12
        or g44.get("releaseGateAccepted") is not False
        or g45.get("schema") != "akp.s2.g45.failure-classification-postrun-audit.v1"
        or g45.get("observedSampleCount") != 12
        or g45.get("releaseGateAccepted") is not False
    ):
        raise ValueError("INVALID_OR_MISSING_FROZEN_EVIDENCE")
    overall, negative = g47["overall"], g47["byProvisionalCategory"]["NOT_ANSWERABLE"]
    positives = g47["byProvisionalCategory"]["ANSWERABLE_EXPLICIT"]
    pos_oracle = g49["byExpected"]["POSITIVE_EXPLICIT"]
    inverse_oracle = g49["byExpected"]["INVERTED_NOT_DEMONSTRATED"]
    integrity = (
        overall["cases"] == 200
        and overall["affirmatives"] == 109
        and overall["allClaimCitationIdsValid"] == 109
        and overall["allAnswerUtf16SpansValid"] == 109
        and g47["sourceFamilies"] == 34
    )
    inverse = (
        inverse_oracle["cases"] == 8
        and inverse_oracle["abstained"] == 8
        and inverse_oracle["invertedFalseSupportCandidates"] == 0
    )
    positive = (
        pos_oracle["cases"] == 8
        and pos_oracle["positiveCandidates"] == 8
    )
    g48_valid = g48["overall"]["wellFormed"] == 24
    if not all((integrity, inverse, positive, g48_valid)):
        raise ValueError("AUTOMATED_EVIDENCE_INCONSISTENT")
    negative_risk_rate = negative["affirmatives"] / negative["cases"]
    writer_form_rejection = overall["structureRejected"] / overall["cases"]
    # This 95% bound is only for *eight synthetic inverse questions*, never
    # representative of true user-query FAR.
    inverse_wilson = wilson(0, 8)
    proposed = {
        "schema": "akp.s2.g50.automated-dev-evidence-decision.v1",
        "ownerScope": {
            "requireHumanCertificationForDevelopment": False,
            "adjudicationMode": "AUTOMATED_PROXY_AND_SECOND_MODEL_AND_STRUCTURED_ORACLE",
            "requiresExplicitOwnerDecisionForProduction": True,
        },
        "inputSha256": {k: sha(v) for k, v in paths.items()},
        "gates": {
            "G47_FROZEN_HASH_CITATION_INTEGRITY": {
                "status": "PASS",
                "questions": 200, "sections": 800, "affirmativeCitations": 109
            },
            "G49_SYNTHETIC_INVERSE_ROLE_GUARD": {
                "status": "PASS_ON_NARROW_SYNTHETIC_SCOPE",
                "inverseAbstentions": 8, "inverseAffirmativeCandidates": 0,
                "syntheticWilson95UpperRate": inverse_wilson[1],
                "notProductFalseAdmissionRate": True,
            },
            "G49_SYNTHETIC_POSITIVE_FORM": {
                "status": "PASS_ON_FORM_AND_CITATIONS_ONLY",
                "citedAffirmativeCandidates": 8, "cases": 8,
                "fullClaimRoleAndAnswerCorrectnessNotMeasured": True,
            },
            "G47_PROVISIONAL_NEGATIVE_ANSWER_RISK": {
                "status": "ELEVATED_NOT_CERTIFIED_FAR",
                "affirmatives": negative["affirmatives"],
                "provisionalNegatives": negative["cases"],
                "rate": negative_risk_rate,
                "notProvenFalsePositiveRate": True,
            },
            "G47_BILINGUAL_PRODUCTION_SEARCH": {
                "status": "LOW_ADMISSION_COVERAGE_IN_DEV",
                "casesWithAnyAdmittedHit": overall["anyApplicationAdmittedHits"],
                "cases": 200,
                "enAdmitted": g47["byLanguage"]["en"]["anyApplicationAdmittedHits"],
                "esAdmitted": g47["byLanguage"]["es"]["anyApplicationAdmittedHits"],
            },
            "G47_WRITER_STRUCTURAL_REJECTION": {
                "status": "QUALITY_RISK",
                "rejected": overall["structureRejected"],
                "cases": 200,
                "rate": writer_form_rejection,
                "positiveAffirmatives": positives["affirmatives"],
                "positiveCases": positives["cases"],
            },
            "G48_INTER_MODEL_SEMANTIC_JUDGMENT": {
                "status": "DISCORDANT_AUTOMATED_HYPOTHESES",
                "cases": 24,
                "qwen35SupportedComplete": g48["qwen35ClaimsSupportedComplete"],
                "qwen35SupportedOnProvisionalNegatives": g48["qwen35ClaimsSupportedOnProvisionalNegative"],
                "independentTruthNotMeasured": True,
            },
            "G44_G45_AUTH_CONTEXT_WRITER": {
                "status": "RELIABILITY_NOT_STABLE_ENOUGH_TO_ACCEPT",
                "g44Http503": g44["outcomeCounts"]["http503"],
                "g44Cases": g44["sampleCount"],
                "g45Http503": g45["http503"],
                "g45Cases": g45["observedSampleCount"],
                "g44EndToEndP95Ms": g44["endToEndP95Ms"],
                "g45EndToEndP95Ms": g45["endToEndP95Ms"],
                "referenceDegradedRateCeiling": 0.05,
                "notRepresentativeProductionLatency": True,
            },
            "S2_FULL_ANSWER_SEMANTIC_PRECISION_AND_REAL_FAR": {
                "status": "NOT_MEASURED_ON_INDEPENDENT_RELIABLE_REFERENCE",
                "precision": None,
                "falseAdmissionRate": None,
                "humanCertificationRequired": False,
                "verifiedStructuredOracleMayReplaceHumanReviewIfRepresentative": True,
            },
            "S2_1_UNIFIED_TYPED_AUTHORIZED_RETRIEVAL": {
                "status": "INTEGRATION_CUTOVER_OPEN",
            },
        },
        "decision": "AUTOMATED_EVIDENCE_NOT_YET_SUFFICIENT_FOR_S2_RELEASE",
        "reasonNotHumanCertification": True,
        "fullUserAnswerCorrectnessEstablished": False,
        "releaseGateAccepted": False,
        "humanIndependentGoldClaimed": False,
        "productionDefaultsChanged": False,
    }
    return proposed


def main():
    p = argparse.ArgumentParser()
    for key in ("g47", "g48", "g49", "g44", "g45"):
        p.add_argument("--" + key, required=True, type=Path)
    p.add_argument("--output", required=True, type=Path)
    args = p.parse_args()
    paths = {k: getattr(args, k) for k in ("g47", "g48", "g49", "g44", "g45")}
    result = evaluate(paths)
    with args.output.open("x", encoding="utf-8") as f:
        json.dump(result, f, indent=2, ensure_ascii=False)
        f.write("\n")
    print(json.dumps({
        "decision": result["decision"],
        "requiresHumanCertification": False,
        "sourceIntegrity": result["gates"]["G47_FROZEN_HASH_CITATION_INTEGRITY"]["status"],
        "syntheticInverse": result["gates"]["G49_SYNTHETIC_INVERSE_ROLE_GUARD"]["status"],
        "realWriter503G44": result["gates"]["G44_G45_AUTH_CONTEXT_WRITER"]["g44Http503"],
        "trueFARMeasured": False,
        "releaseGateAccepted": False,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
