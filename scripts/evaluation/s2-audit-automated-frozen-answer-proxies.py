#!/usr/bin/env python3
"""G47: frozen 200-case *automated* S2 source/citation and risk audit.

Provisional AI labels are useful calibration strata, NOT independent gold.
Do not treat matching tokens, a literal citation, or a model declaration
as proof of entailment, question-role fidelity, or complete answer truth.
This tool is offline, read-only and writes aggregate-only SHA-bound output.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

FROZEN_SCHEMA = "akp.s2.g36-blind-review-packet-freeze-receipt.v1"
CATEGORIES = {"ANSWERABLE_EXPLICIT", "NOT_ANSWERABLE", "AMBIGUOUS"}
REVIEW_FIELDS = (
    "sourceEntailment",
    "answerCompleteness",
    "questionRoleAndConditions",
    "citationIntegrity",
    "abstentionJustified",
    "verdict",
    "independentReviewerId",
    "reviewNotes",
)
NUMERIC_ATOM = re.compile(r"(?<![\w])\d+(?:[.,]\d+)?(?![\w])", re.UNICODE)
SHA256 = re.compile(r"^[0-9a-f]{64}$")


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    rows = []
    with path.open("r", encoding="utf-8") as handle:
        for number, line in enumerate(handle, start=1):
            if not line.strip():
                raise ValueError(f"EMPTY_JSONL_ROW_{number}")
            value = json.loads(line)
            if not isinstance(value, dict):
                raise ValueError(f"INVALID_JSONL_ROW_{number}")
            rows.append(value)
    return rows


def utf16_slice_matches(text: str, start: object, end: object, expected: object) -> bool:
    if not isinstance(text, str) or not isinstance(start, int) or isinstance(start, bool):
        return False
    if not isinstance(end, int) or isinstance(end, bool) or not isinstance(expected, str):
        return False
    raw = text.encode("utf-16-le")
    if start < 0 or end <= start or end * 2 > len(raw):
        return False
    try:
        return raw[start * 2 : end * 2].decode("utf-16-le") == expected
    except UnicodeDecodeError:
        return False


def classify_case(blind: dict[str, Any], after: dict[str, Any]) -> dict[str, Any]:
    """Raise for changed frozen identity, count heuristics only as observations."""
    if (
        blind.get("caseId") != after.get("taskId")
        or blind.get("language") != after.get("language")
        or blind.get("language") not in {"en", "es"}
        or not isinstance(blind.get("question"), str)
        or digest(blind["question"].encode("utf-8")) != blind.get("questionSha256")
        or after.get("category") not in CATEGORIES
        or blind.get("writerStatus") != after.get("writerStatus")
        or after.get("notProductAdmittedContext") is not True
        or after.get("humanWholeAnswerTruthVerified") is not False
        or blind.get("noReferenceLabelsOrExpectedAnswersIncluded") is not True
    ):
        raise ValueError("FROZEN_CASE_IDENTITY_OR_SCOPE_MISMATCH")
    sections = blind.get("sections")
    if not isinstance(sections, list) or len(sections) != 4:
        raise ValueError("FROZEN_EXCERPTS_MISSING")
    section_by_id = {}
    for section in sections:
        if not isinstance(section, dict):
            raise ValueError("MALFORMED_SECTION")
        sid, body, sha = section.get("id"), section.get("text"), section.get("textSha256")
        if not isinstance(sid, str) or not isinstance(body, str) or not body:
            raise ValueError("MALFORMED_SECTION")
        if not SHA256.fullmatch(sha or "") or digest(body.encode("utf-8")) != sha:
            raise ValueError("TAMPERED_FROZEN_EXCERPT")
        if sid in section_by_id:
            raise ValueError("DUPLICATED_SECTION_ID")
        section_by_id[sid] = body
    status = blind.get("writerStatus")
    statements = blind.get("writerStatements")
    if not isinstance(statements, list) or status not in {"REJECTED", "STRUCTURALLY_VALID"}:
        raise ValueError("INVALID_WRITER_METADATA")
    affirmative = status == "STRUCTURALLY_VALID" and blind.get("writerAbstained") is False
    abstained = status == "STRUCTURALLY_VALID" and blind.get("writerAbstained") is True
    rejected = status == "REJECTED"
    if not (affirmative or abstained or rejected):
        raise ValueError("INVALID_WRITER_STATUS")
    if affirmative != after.get("formalAffirmative"):
        raise ValueError("WRITER_AFFIRMATION_SNAPSHOT_MISMATCH")
    answer = blind.get("writerAnswerText")
    if affirmative and (not isinstance(answer, str) or not answer.strip() or not statements):
        raise ValueError("MISSING_WRITER_ANSWER")
    if (abstained or rejected) and statements:
        raise ValueError("UNEXPECTED_STATEMENTS_AFTER_ABSTENTION_OR_REJECTION")
    if rejected and (answer is not None or blind.get("writerAbstained") is not None):
        raise ValueError("INVALID_REJECTED_OUTPUT")
    citations_ok = True
    spans_ok = True
    literal_claims = 0
    numeric_risk = False
    all_spans: list[tuple[int, int]] = []
    for statement in statements:
        if not isinstance(statement, dict):
            raise ValueError("MALFORMED_CLAIM")
        citation = statement.get("citationId")
        claim = statement.get("text")
        span_ok = utf16_slice_matches(
            answer, statement.get("startUtf16"), statement.get("endUtf16"), claim
        )
        spans_ok = spans_ok and span_ok
        citations_ok = citations_ok and isinstance(citation, str) and citation in section_by_id
        if span_ok:
            all_spans.append((statement["startUtf16"], statement["endUtf16"]))
        if citation in section_by_id and isinstance(claim, str):
            body = section_by_id[citation]
            if claim.casefold() in body.casefold():
                literal_claims += 1
            claim_numbers = NUMERIC_ATOM.findall(claim)
            source_numbers = set(NUMERIC_ATOM.findall(body))
            if any(value not in source_numbers for value in claim_numbers):
                numeric_risk = True
    if spans_ok and all_spans:
        all_spans.sort()
        spans_ok = all(
            all_spans[i][1] <= all_spans[i + 1][0]
            for i in range(len(all_spans) - 1)
        )
    if affirmative and (not spans_ok or not citations_ok):
        raise ValueError("WRITER_CITATION_OR_UTF16_INTEGRITY_FAILED")
    return {
        "language": blind["language"],
        "category": after["category"],
        "affirmative": affirmative,
        "abstained": abstained,
        "rejected": rejected,
        "claims": len(statements),
        "allCitationsExist": citations_ok,
        "allAnswerSpansMatch": spans_ok,
        "allClaimTextsVerbatimInCitedSection": bool(statements) and literal_claims == len(statements),
        "numericLiteralMismatchRisk": numeric_risk,
        "affirmativeCitationProxy": after.get("affirmativeQuoteCitationProxy") is True,
        "referenceQuoteVisible": after.get("referenceQuoteVisible") is True,
        "applicationAdmittedHits": after.get("applicationAdmittedHits"),
    }


def summarize(rows: list[dict[str, Any]]) -> dict[str, int]:
    return {
        "cases": len(rows),
        "affirmatives": sum(r["affirmative"] for r in rows),
        "abstentions": sum(r["abstained"] for r in rows),
        "structureRejected": sum(r["rejected"] for r in rows),
        "allClaimCitationIdsValid": sum(
            r["affirmative"] and r["allCitationsExist"] for r in rows
        ),
        "allAnswerUtf16SpansValid": sum(
            r["affirmative"] and r["allAnswerSpansMatch"] for r in rows
        ),
        "allClaimsLiteralInCitedSection": sum(
            r["affirmative"] and r["allClaimTextsVerbatimInCitedSection"] for r in rows
        ),
        "numericLiteralRisk": sum(r["affirmative"] and r["numericLiteralMismatchRisk"] for r in rows),
        "referenceQuoteVisible": sum(r["referenceQuoteVisible"] for r in rows),
        "affirmativeWithReferenceQuoteCitationProxy": sum(
            r["affirmative"] and r["affirmativeCitationProxy"] for r in rows
        ),
        "anyApplicationAdmittedHits": sum(
            isinstance(r["applicationAdmittedHits"], int)
            and r["applicationAdmittedHits"] > 0
            for r in rows
        ),
    }


def audit(base: Path) -> dict[str, Any]:
    receipt_file = base / "G36-200-BLIND-REVIEW-PACKET-RECEIPT.json"
    packet_file = base / "G36-200-BLIND-FULL-ANSWER-REVIEWER-PACKET.jsonl"
    blank_csv = base / "G36-200-BLIND-REVIEWER-VERDICTS-TO-FILL.csv"
    after_file = base / "G36-200-PRIVATE-AFTER-REVIEW-PER-CASE.jsonl"
    receipt = json.loads(receipt_file.read_text(encoding="utf-8"))
    if (
        receipt.get("schema") != FROZEN_SCHEMA
        or receipt.get("questions") != 200
        or receipt.get("sourceOriginals") != 34
        or receipt.get("humanIndependentGoldCertified") is not False
        or receipt.get("releaseGateAccepted") is not False
        or digest(packet_file.read_bytes()) != receipt.get("blindJsonlSha256")
        or digest(blank_csv.read_bytes()) != receipt.get("emptyReviewSheetSha256")
    ):
        raise ValueError("FROZEN_MANIFEST_OR_HASH_INVALID")
    with blank_csv.open("r", encoding="utf-8-sig", newline="") as f:
        csv_rows = list(csv.DictReader(f))
    if len(csv_rows) != 200 or any(
        (row.get(field) or "").strip() for row in csv_rows for field in REVIEW_FIELDS
    ):
        raise ValueError("BLIND_SOURCE_PACKET_REVIEW_WAS_MODIFIED")
    blind_rows = load_jsonl(packet_file)
    after_rows = load_jsonl(after_file)
    blind_by_id = {r.get("caseId"): r for r in blind_rows}
    after_by_id = {r.get("taskId"): r for r in after_rows}
    csv_by_id = {r.get("caseId"): r for r in csv_rows}
    if (
        len(blind_rows) != 200 or len(after_rows) != 200
        or len(blind_by_id) != 200 or len(after_by_id) != 200
        or len(csv_by_id) != 200
        or set(blind_by_id) != set(after_by_id) or set(blind_by_id) != set(csv_by_id)
    ):
        raise ValueError("FROZEN_200_CASE_JOIN_INVALID")
    classified = []
    for case_id, blind in blind_by_id.items():
        if (
            csv_by_id[case_id].get("questionSha256") != blind.get("questionSha256")
            or csv_by_id[case_id].get("language") != blind.get("language")
        ):
            raise ValueError("REVIEW_CSV_CASE_IDENTITY_INVALID")
        classified.append(classify_case(blind, after_by_id[case_id]))
    if Counter(r["language"] for r in classified) != {"en": 100, "es": 100}:
        raise ValueError("FROZEN_BILINGUAL_STRATA_CHANGED")
    result = {
        "schema": "akp.s2.g47.automated-frozen-answer-proxy-audit.v1",
        "inputHashesSha256": {
            "frozenReceipt": digest(receipt_file.read_bytes()),
            "frozenBlindPacket": digest(packet_file.read_bytes()),
            "unfilledReviewerCSV": digest(blank_csv.read_bytes()),
            "posthocProvisionalLabels": digest(after_file.read_bytes()),
        },
        "basis": "G36 original SOURCE excerpt SHA and frozen Qwen output; provisional AI labels",
        "sourceFamilies": 34,
        "queries": 200,
        "sourceExcerptsShaVerified": 800,
        "overall": summarize(classified),
        "byLanguage": {
            language: summarize([r for r in classified if r["language"] == language])
            for language in ("en", "es")
        },
        "byProvisionalCategory": {
            key: summarize([r for r in classified if r["category"] == key])
            for key in ("ANSWERABLE_EXPLICIT", "NOT_ANSWERABLE", "AMBIGUOUS")
        },
        "byLanguageAndProvisionalCategory": {
            language: {
                key: summarize(
                    [r for r in classified if r["language"] == language and r["category"] == key]
                )
                for key in ("ANSWERABLE_EXPLICIT", "NOT_ANSWERABLE", "AMBIGUOUS")
            }
            for language in ("en", "es")
        },
        "classification": {
            "structuralAndCitationIntegrityVerified": True,
            "verbatimClaimEqualsEntailment": False,
            "numericLiteralMismatchEqualsFactualError": False,
            "provisionalNegativeAffirmativeEqualsProvenFalsePositive": False,
            "fullAnswerSemanticCorrectnessMeasured": False,
            "independentHumanGoldRequiredForThisDevelopmentAudit": False,
            "independentHumanGoldPerformed": False,
            "realUserOrProductionResultsTested": False,
            "frozenExploratoryContextProductAdmitted": False,
            "releaseGateAccepted": False,
        },
        "verdict": "AUTOMATED_PROXY_AUDIT_COMPLETE_SEMANTIC_PERFORMANCE_NOT_ESTABLISHED",
    }
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--g36-directory", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = audit(args.g36_directory)
    with args.output.open("x", encoding="utf-8", newline="\n") as file:
        json.dump(result, file, indent=2, ensure_ascii=False)
        file.write("\n")
    print(json.dumps({
        "verdict": result["verdict"],
        "queries": result["queries"],
        "sourceExcerptsShaVerified": result["sourceExcerptsShaVerified"],
        "affirmatives": result["overall"]["affirmatives"],
        "structuralRejected": result["overall"]["structureRejected"],
        "provisionalNegativeAffirmatives": result["byProvisionalCategory"]["NOT_ANSWERABLE"]["affirmatives"],
        "semanticGold": False,
        "releaseGateAccepted": False,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
