#!/usr/bin/env python3
"""Independently audit WP04 pilot identity/blank review intake; no AI gold labels.

Checks are local-only, and do not certify reviewer independence, SOURCE truth,
semantic support, or the user's authorization to share private excerpts.
"""
from __future__ import annotations
from copy import deepcopy
from csv import DictReader
from hashlib import sha256
from pathlib import Path
import argparse
import json
import sys

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "reports/local/esa/wp04-human-pilot-20261110"
G36 = ROOT / "reports/local/s2-g36-dev200-current-20261106"
EXPECTED_G62 = "9611a1a4382662440ce8dd111276d72e56a0591d96d6e930c8a43f3a0be56a73"
VALID_VERDICT_COLUMNS = (
    "questionVerdict", "answerType", "questionClauseCount",
    "candidateP1", "candidateP2", "candidateP3", "candidateP4",
    "fullAnswerSupported", "relationChecked", "temporalConditionsChecked",
    "negationChecked", "supportedAnswer", "evidencePassageIds",
    "notes", "confidence",
)


def require(condition: bool, code: str):
    if not condition:
        raise ValueError("WP04_REVIEW_VALIDATION_" + code)


def digest(blob: bytes):
    return sha256(blob).hexdigest()


def read_jsonl(name: str):
    return [json.loads(line) for line in
            (OUT / name).read_text(encoding="utf-8").splitlines() if line]


def csv_rows(name: str):
    with (OUT / name).open("r", encoding="utf-8-sig", newline="") as stream:
        return list(DictReader(stream))


def check_manifest(manifest: dict):
    require(manifest.get("status") ==
            "BLIND_HUMAN_QUEUES_FROZEN_NO_HUMAN_VERDICTS",
            "UNSUPPORTED_STATUS")
    require(manifest.get("pilotCases") == 24 and
            manifest.get("humanReviewerCount") == 0 and
            manifest.get("humanGoldCount") == 0 and
            manifest.get("arbiterDecisions") == 0 and
            manifest.get("sampleNotFullT2OrT3") is True and
            manifest.get("releaseGateAccepted") is False,
            "PREMATURE_GOLD")
    require(manifest.get("requireHumanConfidentialityAndSourceAuthorizationBeforeSharing")
            is True, "SOURCE_SHARING_GATE")
    require(sum(manifest.get("strataSampleCounts", {}).values()) == 24 and
            len(manifest["strataSampleCounts"]) == 4 and
            all(v == 6 for v in manifest["strataSampleCounts"].values()),
            "STRATA_INCONSISTENT")
    for name, item in manifest.get("artifacts", {}).items():
        data = (OUT / name).read_bytes()
        require(item["sha256"] == digest(data) and item["bytes"] == len(data),
                "ARTIFACT_TAMPER")
    require(len(manifest["artifacts"]) == 8, "ARTIFACT_COUNT")
    return True


def audit():
    manifest = json.loads((OUT / "PILOT-MANIFEST.json").read_text(encoding="utf-8"))
    check_manifest(manifest)
    g62 = ROOT / "reports/local/s2-g42-preflight-20261106/G62-EXACT-QUOTE-GATE-REASONS-20261107.json"
    require(digest(g62.read_bytes()) == EXPECTED_G62, "G62_ORIGIN_CHANGED")
    for key, name in (
        ("A", "REVIEWER-A-BLIND-G62-24.jsonl"),
        ("B", "REVIEWER-B-BLIND-G62-24.jsonl")
    ):
        require(name in manifest["artifacts"], "MISSING_PACKET_" + key)
    a = read_jsonl("REVIEWER-A-BLIND-G62-24.jsonl")
    b = read_jsonl("REVIEWER-B-BLIND-G62-24.jsonl")
    sealed = read_jsonl("SEALED-G62-24-CASE-MAP.jsonl")
    require(a == b and len(a) == len(b) == len(sealed) == 24,
            "REVIEWER_PACKET_DIVERGENCE")
    by_id = {item["reviewCaseId"]: item for item in sealed}
    require(len(by_id) == 24, "DUPLICATE_SEALED_ID")
    for packet in a:
        case = by_id.get(packet["reviewCaseId"])
        require(case is not None, "UNKNOWN_BLIND_ID")
        require(set(packet) == {"schema", "reviewCaseId", "language",
                                "question", "passages", "note"},
                "LEAKED_BLIND_ATTRIBUTES")
        require(packet["schema"] == "akp.s2.wp04.human-pilot-blind.v1" and
                digest(packet["question"].encode()) == case["questionSha256"] and
                packet["language"] == case["language"], "QUESTION_NOT_SOURCE_BOUND")
        require(len(packet["passages"]) == len(case["passageCustody"]) == 4,
                "PASSAGE_COUNT")
        passages = {p["passageId"]: p for p in packet["passages"]}
        require(set(passages) == {"P" + str(i) for i in range(1, 5)},
                "PASSAGE_IDS")
        for p in case["passageCustody"]:
            original = passages.get(p["passageId"])
            require(original is not None and
                    set(original) == {"passageId", "text"} and
                    digest(original["text"].encode()) == p["excerptSha256"],
                    "PASSAGE_SHA_OR_VISIBILITY")
        require(case["priorVisibleQuoteReviewerPassageId"] in passages and
                case["independentlyAdjudicated"] is False and
                case["previousLabelsNotReleasedToReviewers"] is True,
                "PRIOR_LABEL_LEAK")
    for reviewer in "AB":
        name = f"REVIEWER-{reviewer}-G62-24-VERDICTS.csv"
        rows = csv_rows(name)
        require(len(rows) == 24 and
                {row["reviewCaseId"] for row in rows} == set(by_id),
                "PILOT_CSV_CASE_SET")
        for row in rows:
            require(set(VALID_VERDICT_COLUMNS).issubset(row) and
                    all(row[column] == "" for column in VALID_VERDICT_COLUMNS),
                    "PILOT_FORM_NOT_BLANK")
        full_name = f"REVIEWER-{reviewer}-G36-200-EXTENDED-VERDICTS.csv"
        rows = csv_rows(full_name)
        require(len(rows) == 200 and
                {"questionClauseCount", "expectedAnswerType"}.issubset(rows[0]) and
                all(not row[k] for row in rows
                    for k in row if k not in
                    ("caseId", "language", "questionSha256")),
                "G36_FORM_NOT_BLANK")
    arbiter = csv_rows("SEALED-G62-24-ARBITER-TO-FILL.csv")
    require(len(arbiter) == 24 and
            all(not row[k] for row in arbiter
                for k in row if k != "reviewCaseId"), "ARBITER_NOT_BLANK")
    return {
        "schema": "akp.s2.wp04.human-pilot.custody-check.v1",
        "status": "BLIND_QUEUE_CUSTODY_PASS_NO_ADJUDICATION",
        "sample": 24,
        "sourceFamilies": manifest["sourceFamilyCount"],
        "reviewersFormed": 2,
        "independentHumanReviewersVerified": 0,
        "reviewerVerdicts": 0,
        "independentSemanticGold": False,
        "sourceSharingAuthorizationVerified": False,
        "releaseGateAccepted": False,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    require(args.verify != args.self_test, "CHOOSE_ONE_MODE")
    if args.self_test:
        original = json.loads((OUT / "PILOT-MANIFEST.json").read_text(encoding="utf-8"))
        require(check_manifest(original), "ORIGINAL_MANIFEST_INVALID")
        modified = deepcopy(original)
        name = "REVIEWER-A-BLIND-G62-24.jsonl"
        modified["artifacts"][name]["sha256"] = "0" * 64
        try:
            check_manifest(modified)
        except ValueError as error:
            require(str(error).endswith("ARTIFACT_TAMPER"),
                    "INCORRECT_TAMPER_REJECTION")
        else:
            raise ValueError("WP04_REVIEW_VALIDATION_TAMPER_NOT_CAUGHT")
        print("WP04_CUSTODY_SELF_TEST_PASS 2")
    else:
        print(json.dumps(audit(), sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Never log reviewer questions, SOURCE or original names.
        print(str(error).split("\n")[0] if isinstance(error, ValueError)
              else "WP04_REVIEW_VALIDATION_FAILED_CLOSED", file=sys.stderr)
        sys.exit(1)
