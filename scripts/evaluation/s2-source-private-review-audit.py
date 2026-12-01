#!/usr/bin/env python3
"""Verify original-byte custody in a private S2 Writer review sample.

Reads ONLY a locally controlled capture; emits hashes and counts, never the
raw SOURCE, question or generated answer. This is NOT semantic adjudication.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
from collections import Counter
from pathlib import Path


def sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf8")).hexdigest()


def audit(input_file: Path, output_file: Path, review_csv: Path | None = None, source_review_csv: Path | None = None) -> dict:
    private_root = input_file.resolve().parent
    destinations = [output_file.resolve()]
    for target in (review_csv, source_review_csv):
        if target is not None:
            if not target.resolve().is_relative_to(private_root):
                raise ValueError("PRIVATE_REVIEW_CSV_MUST_REMAIN_WITH_PRIVATE_INPUT")
            destinations.append(target.resolve())
    if input_file.resolve() in destinations or len(set(destinations)) != len(destinations):
        raise ValueError("PRIVATE_REVIEW_OUTPUT_COLLISION")
    source_rows = []
    rows = [json.loads(line) for line in input_file.read_text("utf8").splitlines() if line.strip()]
    if not rows:
        raise ValueError("PRIVATE_REVIEW_INPUT_EMPTY")
    reports = []
    review_rows: list[dict] = []
    for row in rows:
        if row.get("schemaVersion") != "akp.s2.private-shadow-review-sample.v1":
            raise ValueError("PRIVATE_REVIEW_SCHEMA_MISMATCH")
        excerpts = {}
        for passage in row["passages"]:
            original = passage["originalSourceText"]
            start, end = passage["startUtf16"], passage["endUtf16"]
            # Python uses Unicode code points, whereas SOURCE locators are
            # UTF-16 units. Work with an equivalent UTF-16LE code-unit slice.
            encoded = original.encode("utf-16-le")
            if not (isinstance(start, int) and isinstance(end, int) and 0 <= start < end <= len(encoded)//2):
                raise ValueError("PRIVATE_ORIGINAL_SPAN_OUT_OF_RANGE")
            extracted = encoded[start*2:end*2].decode("utf-16-le")
            if extracted != passage["sourceText"] or sha(original) != passage["originalSourceSha256"]:
                raise ValueError("PRIVATE_REVIEW_ORIGINAL_CUSTODY_INVALID")
            cid = passage["citationId"]
            if cid in excerpts:
                raise ValueError("PRIVATE_REVIEW_CITATION_DUPLICATE")
            excerpts[cid] = passage
        originals = {}
        for passage in excerpts.values():
            originals[passage["originalSourceSha256"]] = passage["originalSourceText"]
        source_rows.append({
            "case_sha256": row["caseSha256"], "language": row["language"],
            "question": row["question"],
            "review_scope": "PRESENTED_ORIGINALS_NOT_ENTIRE_CORPUS",
            "verified_originals": json.dumps(originals, ensure_ascii=False),
            "source_answerability": "", "reviewer_evidence_quote": "",
            "independent_reviewer_id": "", "reviewed_at_utc": "",
        })
        writer = row["writer"]
        statements = writer.get("statements", [])
        if any(item.get("citationId") not in excerpts for item in statements):
            raise ValueError("PRIVATE_REVIEW_UNBOUND_CITATION")
        if writer["abstained"] and statements:
            raise ValueError("PRIVATE_REVIEW_ABSTENTION_HAS_CLAIMS")
        if row["review"].get("semanticGoldVerified") or row["review"].get("releaseGateAccepted"):
            raise ValueError("PRIVATE_REVIEW_PREAPPROVED_GOLD")
        claims = []
        for item in statements:
            passage = excerpts[item["citationId"]]
            claim_text = item["text"]
            literal = claim_text.strip() in passage["sourceText"]
            claims.append({
                "claimSha256": sha(claim_text),
                "citationId": item["citationId"],
                "originalSourceSha256": passage["originalSourceSha256"],
                "originalBytesVerified": True,
                "claimLiterallyPresentInCitation": literal,
                "sourceSupportsClaim": None,
                "claimAnswersQuestion": None,
                "independentReviewerVerified": False,
            })
        # Reviewer sees the question, generated claim and its verified
        # original excerpt only. No proposed expected answer, no model rank
        # or draft verdict is sent to the blinded adjudicator.
        for item in statements or [{"text": "", "citationId": ""}]:
            cited = excerpts.get(item["citationId"])
            review_rows.append({
                "case_sha256": row["caseSha256"],
                "language": row["language"],
                "question": row["question"],
                "writer_answer": writer["answerText"],
                "writer_abstained": str(bool(writer["abstained"])).lower(),
                "statement": item["text"],
                "citation_id": item["citationId"],
                "original_source_sha256": cited["originalSourceSha256"] if cited else "",
                "start_utf16": cited["startUtf16"] if cited else "",
                "end_utf16": cited["endUtf16"] if cited else "",
                "verified_source_excerpt": cited["sourceText"] if cited else "",
                "verified_source_passages": json.dumps([
                    {key: passage[key] for key in (
                        "citationId", "originalSourceSha256", "startUtf16",
                        "endUtf16", "sourceText",
                    )} for passage in excerpts.values()
                ], ensure_ascii=False),
                "source_answerability": "",
                "claim_faithfulness": "",
                "answer_addresses_question": "",
                "abstention_justified": "",
                "independent_reviewer_id": "",
                "reviewed_at_utc": "",
            })
        reports.append({
            "caseSha256": row["caseSha256"],
            "language": row["language"],
            "questionSha256": sha(row["question"]),
            "answerSha256": sha(writer["answerText"]),
            "originalPassageCount": len(excerpts),
            "claimCount": len(claims),
            "claims": claims,
            "sourceAnswerability": None,
            "claimFaithfulness": None,
            "abstentionJustified": None,
            "semanticGoldVerified": False,
            "releaseGateAccepted": False,
        })
    counts = Counter()
    for row in reports:
        counts["cases"] += 1
        counts["claims"] += row["claimCount"]
        counts["literal_claims"] += sum(claim["claimLiterallyPresentInCitation"] for claim in row["claims"])
        counts["cited_original_passages"] += row["originalPassageCount"]
    result = {
        "schemaVersion": "akp.s2.private-original-custody-audit.v1",
        "independentlyAdjudicated": False,
        "correctAnswersMeasured": False,
        "counts": dict(counts),
        "cases": reports,
    }
    output_file.parent.mkdir(parents=True, exist_ok=True)
    output_file.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf8")
    if review_csv is not None:
        review_csv = review_csv.resolve()
        if not review_csv.is_relative_to(input_file.resolve().parent):
            raise ValueError("PRIVATE_REVIEW_CSV_MUST_REMAIN_WITH_PRIVATE_INPUT")
        fields = [
            "case_sha256", "language", "question", "writer_answer",
            "writer_abstained", "statement", "citation_id",
            "original_source_sha256", "start_utf16", "end_utf16",
            "verified_source_excerpt", "verified_source_passages", "source_answerability",
            "claim_faithfulness", "answer_addresses_question",
            "abstention_justified", "independent_reviewer_id", "reviewed_at_utc",
        ]
        with review_csv.open("w", encoding="utf8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=fields, lineterminator="\n")
            writer.writeheader()
            writer.writerows(review_rows)
    if source_review_csv is not None:
        with source_review_csv.open("w", encoding="utf8", newline="") as handle:
            source_writer = csv.DictWriter(handle, fieldnames=list(source_rows[0]), lineterminator="\n")
            source_writer.writeheader()
            source_writer.writerows(sorted(source_rows, key=lambda row: row["case_sha256"]))
    print("ORIGINAL_CUSTODY_AUDIT", json.dumps(result["counts"]), "independent_gold=False")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--review-csv", type=Path)
    parser.add_argument("--source-review-csv", type=Path)
    arguments = parser.parse_args()
    audit(arguments.input, arguments.output, arguments.review_csv, arguments.source_review_csv)
