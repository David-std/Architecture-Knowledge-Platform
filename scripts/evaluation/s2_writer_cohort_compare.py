#!/usr/bin/env python3
"""Compare two complete, frozen 120+120 SOURCE Writer HTTP cohorts.

Diagnostic only. Does not judge generated answers or source entailment.
"""
from __future__ import annotations

import argparse
import collections
import hashlib
import json
import zipfile
from pathlib import Path

DISPOSITIONS = ("EXPLICITLY_DECIDABLE", "NOT_SUPPORTED")
CANDIDATE = "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED"
ABSTENTION = "SOURCE_WRITER_ABSTAINED"
OLD_SHARED_REASON = "CLAIM_GAP_OR_UNAUTHORIZED_CITATION"
SPLIT_REASONS = (
    "CLAIM_SHAPE_INVALID",
    "CLAIM_CITATION_UNAUTHORIZED",
    "CLAIM_TEXT_GAP_OR_MISMATCH",
)


def read_manifest(path: Path) -> tuple[str, dict[str, dict]]:
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    with zipfile.ZipFile(path) as archive:
        corpus = json.loads(archive.read("owner-case-proposals-240.json"))["cases"]
    expected = {}
    for item in corpus:
        key = item["questionKeySha256"]
        if key in expected or item["proposedDisposition"] not in DISPOSITIONS:
            raise ValueError("INVALID_FROZEN_CASE_MANIFEST")
        expected[key] = item
    if len(expected) != 240:
        raise ValueError("NOT_A_240_CASE_MANIFEST")
    return digest, expected


def read_arm(files: list[Path], dataset_digest: str, manifest: dict,
             label: str) -> dict[str, dict]:
    observed: dict[str, dict] = {}
    evaluator = None
    for file in files:
        report = json.loads(file.read_text(encoding="utf8"))
        if (
            report.get("datasetSha256") != dataset_digest
            or report.get("selection") != "ALL"
            or report.get("familyFilter") is not None
            or report.get("candidateLimit") != 4
            or report.get("productionAnswerAccuracyMeasured") is not False
            or report.get("claimsIndependentlyAdjudicated") is not False
        ):
            raise ValueError(f"{label}: FROZEN_INPUT_OR_AUTHORITY_DRIFT")
        if evaluator is None:
            evaluator = report["evaluatorSha256"]
        if report["evaluatorSha256"] != evaluator:
            raise ValueError(f"{label}: EVALUATOR_DRIFT")
        rows = report.get("cases", [])
        if not (
            len(rows) == report.get("completedCaseCount")
            and len(rows) <= report.get("plannedCaseCount")
            and (len(rows) == report["plannedCaseCount"]) == report.get("batchComplete")
        ):
            raise ValueError(f"{label}: PARTIAL_BATCH_MISLABELED")
        disposition = report.get("disposition")
        if disposition not in DISPOSITIONS:
            raise ValueError(f"{label}: DISPOSITION_INVALID")
        for item in rows:
            key = item.get("questionKeySha256")
            frozen = manifest.get(key)
            if (
                not frozen or key in observed
                or item.get("proposedDisposition") != disposition
                or frozen["proposedDisposition"] != disposition
                or item.get("sourceFamily") != frozen["sourceFamily"]
                or item.get("language") != frozen["language"]
                or item.get("productionAdmission") is not False
                or item.get("releaseGateAccepted") is not False
            ):
                raise ValueError(f"{label}: CASE_IDENTITY_OR_AUTHORITY_INVALID")
            observed[key] = item
    if set(observed) != set(manifest):
        raise ValueError(f"{label}: INCOMPLETE_OR_EXTRA_CASE_SET count={len(observed)}")
    return observed


def compare(baseline: dict[str, dict], current: dict[str, dict]) -> dict:
    if baseline.keys() != current.keys():
        raise ValueError("COHORT_DIFFERENCE")
    groups = {}
    transitions = collections.Counter()
    split = collections.Counter()
    for disposition in DISPOSITIONS:
        for language in ("en", "es"):
            keys = [key for key, row in baseline.items()
                    if row["proposedDisposition"] == disposition and row["language"] == language]
            old = collections.Counter(baseline[k]["status"] for k in keys)
            new = collections.Counter(current[k]["status"] for k in keys)
            for k in keys:
                prev, next_ = baseline[k], current[k]
                transitions[(disposition, language, prev["status"], next_["status"])] += 1
                if prev.get("reasonCode") == OLD_SHARED_REASON:
                    split[(disposition, next_.get("reasonCode") or "(none)")] += 1
            groups[disposition + ":" + language] = {
                "cases": len(keys),
                "baselineStatuses": dict(sorted(old.items())),
                "candidateStatuses": dict(sorted(new.items())),
                "candidatePositiveDelta": new[CANDIDATE] - old[CANDIDATE],
                "newAffirmativeOnProposedNegatives":
                    sum(current[k]["status"] == CANDIDATE for k in keys)
                    if disposition == "NOT_SUPPORTED" else None,
            }
    return {
        "schemaVersion": "akp.s2.source-writer-paired-cohort.v1",
        "cases": len(current),
        "groups": groups,
        "transitions": [
            {"disposition": d, "language": l, "before": b, "after": a, "count": n}
            for (d, l, b, a), n in sorted(transitions.items())
        ],
        "formerCombinedRejectReasonFollowup": [
            {"disposition": d, "currentReason": reason, "count": n}
            for (d, reason), n in sorted(split.items())
        ],
        "diagnosticOnly": True,
        "independentSemanticCorrectnessMeasured": False,
        "ownerLabelsIndependentlyVerified": False,
        "releaseGateAccepted": False,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--baseline", type=Path, nargs="+", required=True)
    parser.add_argument("--candidate", type=Path, nargs="+", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        raise ValueError("COMPARISON_OUTPUT_EXISTS")
    if args.output.resolve() in {p.resolve() for p in
                                [args.dataset, *args.baseline, *args.candidate]}:
        raise ValueError("COMPARISON_OUTPUT_OVERWRITES_INPUT")
    dataset_digest, manifest = read_manifest(args.dataset)
    before = read_arm(args.baseline, dataset_digest, manifest, "BASELINE")
    after = read_arm(args.candidate, dataset_digest, manifest, "CANDIDATE")
    report = compare(before, after)
    report["datasetSha256"] = dataset_digest
    report["baselineInputSha256"] = [hashlib.sha256(p.read_bytes()).hexdigest()
                                     for p in args.baseline]
    report["candidateInputSha256"] = [hashlib.sha256(p.read_bytes()).hexdigest()
                                      for p in args.candidate]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2), encoding="utf8")
    print(json.dumps({
        "cases": report["cases"],
        "groups": report["groups"],
        "followupReasons": report["formerCombinedRejectReasonFollowup"],
        "semanticCorrectnessMeasured": False,
    }))


if __name__ == "__main__":
    main()
