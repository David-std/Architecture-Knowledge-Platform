#!/usr/bin/env python3
"""Auditable S2 SOURCE retrieval and Writer scorecard; owner labels are not semantic gold."""
from __future__ import annotations

import argparse
import collections
import hashlib
import json
import math
import statistics
from pathlib import Path

from s2_writer_cohort_compare import (
    ABSTENTION,
    CANDIDATE,
    read_arm,
    read_manifest,
)

RANKS = (1, 5, 10, 20)
POSITIVE = "EXPLICITLY_DECIDABLE"
NEGATIVE = "NOT_SUPPORTED"
WITHHELD = "WITHHELD_SOURCE_WRITER_OUTPUT"


def wilson_95(success: int, total: int) -> list[float] | None:
    if total == 0:
        return None
    z = 1.959963984540054
    p = success / total
    d = 1 + z * z / total
    mid = (p + z * z / (2 * total)) / d
    span = z * math.sqrt((p * (1 - p) + z * z / (4 * total)) / total) / d
    return [round(100 * (mid - span), 2), round(100 * (mid + span), 2)]


def rate(success: int, total: int) -> dict:
    return {"numerator": success, "denominator": total,
            "percent": round(100 * success / total, 2) if total else None,
            "wilson95Percent": wilson_95(success, total)}


def percentile(values: list[float], fraction: float) -> float | None:
    if not values:
        return None
    return round(sorted(values)[math.ceil(len(values) * fraction) - 1], 2)


def measured_boolean_rate(cases: dict[str, dict], keys: list[str], field: str) -> dict | None:
    """Never treat an older report's missing context metric as a retrieval miss."""
    present = [cases[key].get(field) for key in keys]
    if any(type(value) is not bool for value in present):
        return None
    return rate(sum(present), len(keys))


def load_retrieval(path: Path, expected: dict[str, dict]) -> tuple[dict, dict[str, dict]]:
    report = json.loads(path.read_text(encoding="utf8"))
    if (report.get("schemaVersion") != "akp.s2.http-original-source-recall.v1"
            or report.get("readOnlyEvaluation") is not True
            or report.get("productionAnswerCorrectnessMeasured") is not False
            or report.get("goldKind") != "OWNER_PROPOSED_UNADJUDICATED_ORIGINAL_QUOTATIONS"
            or report.get("kValues") != list(RANKS)
            or report.get("sourceCount") != 12
            or report.get("projectedSourceCount") != 12
            or report.get("route") not in ("/v1/source-passages/search", "/v1/search")):
        raise ValueError("RETRIEVAL_AUTHORITY_OR_SCHEMA_INVALID")
    rows = report.get("perCase")
    if not isinstance(rows, list) or len(rows) != 120:
        raise ValueError("RETRIEVAL_COHORT_INCOMPLETE")
    cases = {}
    for row in rows:
        key = row.get("questionKeySha256")
        gold = expected.get(key)
        if (key in cases or not gold or gold["proposedDisposition"] != POSITIVE
                or row.get("language") != gold["language"]
                or row.get("sourceFamily") != gold["sourceFamily"]
                or type(row.get("http")) is not int
                or type(row.get("latencyMs")) not in (int, float)
                or row["latencyMs"] < 0):
            raise ValueError("RETRIEVAL_CASE_IDENTITY_OR_LATENCY_INVALID")
        for metric in ("sourceFamily", "goldQuote90Original"):
            previous = False
            for k in RANKS:
                current = row.get(f"{metric}@{k}")
                if type(current) is not bool or (previous and not current):
                    raise ValueError("RETRIEVAL_RANK_METRIC_INVALID")
                previous = current
        for k in RANKS:
            if row[f"goldQuote90Original@{k}"] and not row[f"sourceFamily@{k}"]:
                raise ValueError("RETRIEVAL_QUOTE_WITHOUT_SOURCE_FAMILY")
        cases[key] = row
    if set(cases) != {k for k, c in expected.items() if c["proposedDisposition"] == POSITIVE}:
        raise ValueError("RETRIEVAL_CASE_SET_DRIFT")
    return report, cases


def build_scorecard(dataset: Path, retrieval: Path, writer_files: list[Path],
                    earlier: Path | None = None) -> dict:
    digest, expected = read_manifest(dataset)
    retrieval_report, found = load_retrieval(retrieval, expected)
    writer = read_arm(writer_files, digest, expected, "WRITER")
    earlier_report, earlier_cases = (load_retrieval(earlier, expected)
                                    if earlier is not None else (None, None))
    groups = {}
    for language in ("all", "en", "es"):
        keys = [k for k, c in expected.items() if (language == "all" or
                c["language"] == language)]
        positive_keys = [k for k in keys if expected[k]["proposedDisposition"] == POSITIVE]
        negative_keys = [k for k in keys if expected[k]["proposedDisposition"] == NEGATIVE]
        candidate_keys = [k for k in positive_keys if writer[k]["status"] == CANDIDATE]
        held_keys = [k for k in positive_keys if writer[k]["status"] == WITHHELD]
        abstained_keys = [k for k in positive_keys if writer[k]["status"] == ABSTENTION]
        negative_abstained = [k for k in negative_keys if writer[k]["status"] == ABSTENTION]
        group = {
            "positiveOwnerProposed": len(positive_keys),
            "negativeOwnerProposed": len(negative_keys),
            "candidateStructuralRate": rate(len(candidate_keys), len(positive_keys)),
            "positiveWithheldRate": rate(len(held_keys), len(positive_keys)),
            "positiveAbstentionRate": rate(len(abstained_keys), len(positive_keys)),
            "negativeOwnerProposedAbstentionRate": rate(len(negative_abstained),
                                                       len(negative_keys)),
            "directWriterContextFamilyHitAt1Rate": measured_boolean_rate(
                writer, positive_keys, "proposedOriginalFamilyHitAt1"),
            "directWriterContextFamilyHitAt4Rate": measured_boolean_rate(
                writer, positive_keys, "proposedOriginalFamilyHitAt4"),
            "positiveFailureReasons": dict(sorted(collections.Counter(
                writer[k].get("reasonCode") or writer[k]["status"]
                for k in held_keys).items())),
            "latencyMs": {
                "retrievalP50": percentile([found[k]["latencyMs"] for k in positive_keys], .50),
                "retrievalP95": percentile([found[k]["latencyMs"] for k in positive_keys], .95),
                "writerEndToEndP50": percentile([writer[k]["elapsedMs"] for k in keys
                                                if isinstance(writer[k].get("elapsedMs"), (int, float))], .50),
                "writerEndToEndP95": percentile([writer[k]["elapsedMs"] for k in keys
                                                if isinstance(writer[k].get("elapsedMs"), (int, float))], .95),
            },
            "retrieval": {},
        }
        for k in RANKS:
            successful = [key for key in positive_keys if found[key]["http"] == 200]
            family = sum(found[key][f"sourceFamily@{k}"] for key in successful)
            quote = sum(found[key][f"goldQuote90Original@{k}"] for key in successful)
            group["retrieval"][f"top{k}"] = {
                "httpSuccessRate": rate(len(successful), len(positive_keys)),
                "proposedSourceFamilyHitRate": rate(family, len(positive_keys)),
                "proposedQuote90CoverageRate": rate(quote, len(positive_keys)),
                "familyFoundWithoutSufficientQuote": family - quote,
                "writerCandidateAndQuoteCovered": sum(found[key][f"goldQuote90Original@{k}"]
                                                       for key in candidate_keys if found[key]["http"] == 200),
                "writerHeldAndQuoteCovered": sum(found[key][f"goldQuote90Original@{k}"]
                                                  for key in held_keys if found[key]["http"] == 200),
                "writerAbstainedAndQuoteCovered": sum(found[key][f"goldQuote90Original@{k}"]
                                                       for key in abstained_keys if found[key]["http"] == 200),
            }
            if earlier_cases is not None:
                old = sum(earlier_cases[key].get("http") == 200 and
                          earlier_cases[key][f"goldQuote90Original@{k}"] for key in positive_keys)
                group["retrieval"][f"top{k}"]["earlierProposedQuote90CoverageRate"] = rate(
                    old, len(positive_keys))
                group["retrieval"][f"top{k}"]["unattributedDeltaPercentagePoints"] = round(
                    100 * (quote - old) / len(positive_keys), 2)
        groups[language] = group
    # Private per-question queue: hashes and diagnostics only, never prompts or evidence.
    triage = []
    for key, frozen in sorted(expected.items()):
        if frozen["proposedDisposition"] != POSITIVE or writer[key]["status"] == CANDIDATE:
            continue
        retrieval_row = found[key]
        writer_row = writer[key]
        triage.append({
            "questionKeySha256": key,
            "language": frozen["language"],
            "sourceFamily": frozen["sourceFamily"],
            "writerStatus": writer_row["status"],
            "writerReason": writer_row.get("reasonCode"),
            "retrievalSourceFamilyTop5": retrieval_row["sourceFamily@5"],
            "retrievalProposedQuote90Top5": retrieval_row["goldQuote90Original@5"],
            "retrievalProposedQuote90Top10": retrieval_row["goldQuote90Original@10"],
            "writerContextReferenceCount": writer_row.get("sourceRefs"),
            "writerDirectContextFamilyHitAt4": writer_row.get(
                "proposedOriginalFamilyHitAt4"),
            "writerReportedPassageCount": (writer_row.get("sourcePassageCount")
                if writer_row["status"] != WITHHELD else None),
            "writerModelInvoked": writer_row.get("modelInvoked"),
        })
    return {
        "schemaVersion": "akp.s2.retrieval-writer-quality-scorecard.v1",
        "privateUnresolvedPositiveTriage": triage,
        "frozenDatasetSha256": digest,
        "retrievalReportSha256": hashlib.sha256(retrieval.read_bytes()).hexdigest(),
        "writerReportSha256": [hashlib.sha256(p.read_bytes()).hexdigest()
                                for p in writer_files],
        "earlierRetrievalSha256": hashlib.sha256(earlier.read_bytes()).hexdigest()
                                if earlier is not None else None,
        "retrievalRoute": retrieval_report["route"],
        "retrievalEmbeddingModeDeclared": retrieval_report.get("embeddingMode"),
        "embeddingModeIndependentlyAttested": False,
        "earlierEmbeddingModeDeclared": earlier_report.get("embeddingMode")
                                if earlier_report else None,
        "ownerLabelsIndependentlyVerified": False,
        "independentSemanticAccuracyPercent": None,
        "independentAnswerPrecisionPercent": None,
        "independentNegativeSpecificityPercent": None,
        "productionGateAccepted": False,
        "interpretation": [
            "Source family and quotation labels are owner-proposed proxies, NOT human-adjudicated gold.",
            "Retrieval and Writer reports represent separate HTTP runs, NOT the same per-query pipeline snapshot.",
            "The retrieval endpoint ranks up to 20 SOURCE units; Writer uses only 4 ContextPacket references.",
            "A report's embeddingMode field is not a verified runtime configuration attestation.",
            "Retrieval deltas are descriptive, not controlled causal effects of an embedding model.",
            "Neither structural Writer validity nor matching a proposed quotation establishes factual correctness.",
        ],
        "groups": groups,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--retrieval", type=Path, required=True)
    parser.add_argument("--writer", type=Path, nargs="+", required=True)
    parser.add_argument("--earlier-retrieval", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    inputs = [args.dataset, args.retrieval, *args.writer]
    if args.earlier_retrieval:
        inputs.append(args.earlier_retrieval)
    if args.output.exists() or args.output.resolve() in {p.resolve() for p in inputs}:
        raise ValueError("SCORECARD_OUTPUT_EXISTS_OR_COLLIDES")
    report = build_scorecard(args.dataset, args.retrieval, args.writer, args.earlier_retrieval)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2), encoding="utf8")
    print(json.dumps({"schemaVersion": report["schemaVersion"], "groups": report["groups"],
                      "independentSemanticAccuracyPercent": None}))


if __name__ == "__main__":
    main()
