#!/usr/bin/env python3
"""Prepare a private, blinded HUMAN review queue. No model, cloud or external sharing.

This is diagnostic G62 PILOT only, NOT adjudicated T2. Original G36 files remain
unchanged. The evaluator's machine holds the sealed key. Do not forward it.
"""
from __future__ import annotations
from collections import Counter, defaultdict
from csv import DictReader, DictWriter
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import json
import sys

ROOT = Path(__file__).resolve().parents[2]
G36 = ROOT / "reports/local/s2-g36-dev200-current-20261106"
G62 = ROOT / "reports/local/s2-g42-preflight-20261106"
OUT = ROOT / "reports/local/esa/wp04-human-pilot-20261110"
EXPECTED_G62 = "9611a1a4382662440ce8dd111276d72e56a0591d96d6e930c8a43f3a0be56a73"
EVIDENCE = {
    "priorCausalCaseG37": "G37-CAUSAL-BY-CASE-PRIVATE.jsonl",
    "priorCausalAggregateG37": "G37-CAUSAL-DIAGNOSIS.json",
    "httpFrozen": "G36-200-NATIVE-HTTP-PRIVATE.jsonl",
    "posthocProvisional": "G36-200-PRIVATE-AFTER-REVIEW-PER-CASE.jsonl",
    "blindQuestionPacket": "G36-200-BLIND-FULL-ANSWER-REVIEWER-PACKET.jsonl",
}
QUESTION_VERDICTS = ("ANSWERABLE", "PREMISE_CONTRADICTED", "ABSENT",
                     "AMBIGUOUS", "UNDETERMINED")
CLAIM_VERDICTS = ("SUPPORTED", "PARTIAL", "NOT_SUPPORTED",
                  "CONTRADICTED", "UNDETERMINED")
FORM_COLS = [
    "reviewCaseId", "reviewerId", "questionVerdict", "answerType",
    "questionClauseCount", "candidateP1", "candidateP2", "candidateP3",
    "candidateP4", "fullAnswerSupported", "relationChecked",
    "temporalConditionsChecked", "negationChecked", "supportedAnswer",
    "evidencePassageIds", "notes", "confidence"
]


def sha(data: bytes) -> str:
    return sha256(data).hexdigest()


def check(condition: bool, code: str):
    if not condition:
        raise ValueError("WP04_HUMAN_REVIEW_" + code)


def jsonl(path: Path):
    return [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines() if x]


def by_id(rows: list, key: str) -> dict:
    output = {row[key]: row for row in rows}
    check(len(rows) == len(output) == 200, "DUPLICATE_OR_MISSING_CASE_IDS")
    return output


def redact_id(task_id: str) -> str:
    return sha(("AKP-S2-G62-HUMAN-PILOT-20261110/" + task_id).encode())[:24]


def validate_and_collect():
    receipt = G62 / "G62-EXACT-QUOTE-GATE-REASONS-20261107.json"
    check(sha(receipt.read_bytes()) == EXPECTED_G62, "G62_FROZEN_RECEIPT_CHANGED")
    metadata = json.loads(receipt.read_text(encoding="utf-8"))
    for key, filename in EVIDENCE.items():
        f = G36 / filename
        check(f.is_file() and sha(f.read_bytes()) == metadata["inputSha256"][key],
              "FROZEN_INPUT_SHA_" + key)
    causal = by_id(jsonl(G36 / EVIDENCE["priorCausalCaseG37"]), "taskId")
    after = by_id(jsonl(G36 / EVIDENCE["posthocProvisional"]), "taskId")
    http = by_id(jsonl(G36 / EVIDENCE["httpFrozen"]), "taskId")
    blind = by_id(jsonl(G36 / EVIDENCE["blindQuestionPacket"]), "caseId")
    check(set(causal) == set(after) == set(http) == set(blind),
          "CASE_ID_SETS_NOT_EQUAL")
    groups = defaultdict(list)
    for task_id in sorted(causal):
        c = causal[task_id]
        a = after[task_id]
        h = http[task_id]
        b = blind[task_id]
        check(b["questionSha256"] == h["questionSha256"] ==
              sha(b["question"].encode("utf-8")), "QUESTION_SHA")
        check(b["language"] == c["language"] == a["language"] == h["language"],
              "LANGUAGE_JOINS")
        if not (c["positive"] and c["goldQuoteTop4"] and
                not c["anyAdmitted"]):
            continue
        rank = c["goldQuoteRank10"]
        check(type(rank) is int and 1 <= rank <= 4, "QUOTE_RANK")
        hits = h["responseRaw"]["exploratoryHits"]
        shadow = h["shadow"]["candidates"]
        check(len(hits) == 10 and len(shadow) == 64, "PASSAGE_COUNTS")
        idx_by_key = {}
        for x in shadow:
            key = (x["documentIdSha256"], x["unitIdSha256"],
                   x["revisionSha256"], x["excerptSha256"])
            check(key not in idx_by_key, "SHADOW_JOIN_KEY_COLLISION")
            idx_by_key[key] = x
        linked = []
        for hit in hits[:4]:
            key = tuple(sha(hit[name].encode("utf-8")) for name
                        in ("documentId", "unitId", "revision", "excerpt"))
            check(key in idx_by_key, "MISSING_SHA_JOIN")
            linked.append(idx_by_key[key])
        target = linked[rank - 1]
        reason = target["passageSupportReason"]
        check(reason in ("ANSWER_CUE_MISMATCH",
                         "PASSAGE_SUPPORT_NOT_DEMONSTRATED"), "UNEXPECTED_GATE_REASON")
        check(a["referenceQuoteVisible"] is True and
              a["category"] == "ANSWERABLE_EXPLICIT" and
              a["applicationAdmittedHits"] == 0, "G62_PROVISIONAL_IDENTITY")
        groups[(b["language"], reason)].append({
            "taskId": task_id,
            "reviewCaseId": redact_id(task_id),
            "question": b["question"],
            "language": b["language"],
            "questionSha256": b["questionSha256"],
            "sourceFamily": a["sourceFamily"],
            "targetRank": rank,
            "targetGateReason": reason,
            "hits": hits[:4],
            "linked": linked,
        })
    observed = {k: len(v) for k, v in groups.items()}
    expected = {
        ("en", "ANSWER_CUE_MISMATCH"): 26,
        ("en", "PASSAGE_SUPPORT_NOT_DEMONSTRATED"): 23,
        ("es", "ANSWER_CUE_MISMATCH"): 13,
        ("es", "PASSAGE_SUPPORT_NOT_DEMONSTRATED"): 11,
    }
    check(observed == expected and sum(observed.values()) == 73,
          "G62_STRATA_MISMATCH")
    return groups, metadata


def choose_diverse(groups, per_stratum=6):
    """Family diversity first, deterministic hash order within each family."""
    chosen = []
    for key in sorted(groups):
        families = defaultdict(list)
        for case in groups[key]:
            families[case["sourceFamily"]].append(case)
        for family in families:
            families[family].sort(key=lambda c: sha(
                ("WP04-PILOT-ORDER|" + c["questionSha256"]).encode()))
        order = sorted(families, key=lambda fam: sha(
            ("WP04-PILOT-FAMILY|" + fam).encode()))
        check(per_stratum <= sum(len(v) for v in families.values()),
              "STRATUM_UNDERSIZED")
        collected = []
        while len(collected) < per_stratum:
            advanced = False
            for fam in order:
                if families[fam] and len(collected) < per_stratum:
                    collected.append(families[fam].pop(0))
                    advanced = True
            check(advanced, "UNEXPECTED_EMPTY_SELECTION")
        chosen.extend(collected)
    check(len(chosen) == 4 * per_stratum and
          len({c["reviewCaseId"] for c in chosen}) == len(chosen),
          "SAMPLE_NOT_UNIQUE")
    return sorted(chosen, key=lambda c: c["reviewCaseId"])


def reviewer_packet_and_key(case: dict):
    # Stable shuffle: do not show original model rank, gold quote, score,
    # writer output or gate reason to either reviewer.
    indexed = list(enumerate(case["hits"], start=1))
    indexed.sort(key=lambda item: sha(
        (case["reviewCaseId"] + "|" + str(item[0]) +
         "|" + sha(item[1]["excerpt"].encode("utf-8"))).encode()))
    passages = []
    sealed_passages = []
    for i, (original_rank, hit) in enumerate(indexed, start=1):
        code = f"P{i}"
        content = hit["excerpt"]
        check(isinstance(content, str) and content.strip(), "EMPTY_PASSAGE")
        passages.append({"passageId": code, "text": content})
        sealed_passages.append({
            "passageId": code,
            "originalExploratoryRank": original_rank,
            "excerptSha256": sha(content.encode("utf-8")),
            "documentIdSha256": sha(hit["documentId"].encode("utf-8")),
            "unitIdSha256": sha(hit["unitId"].encode("utf-8")),
            "revisionSha256": sha(hit["revision"].encode("utf-8")),
        })
    target = next(p["passageId"] for p in sealed_passages
                  if p["originalExploratoryRank"] == case["targetRank"])
    packet = {
        "schema": "akp.s2.wp04.human-pilot-blind.v1",
        "reviewCaseId": case["reviewCaseId"],
        "language": case["language"],
        "question": case["question"],
        "passages": passages,
        "note": "Only candidate excerpts, not full original documents; do not infer completeness or authority from presence alone.",
    }
    sealed = {
        "reviewCaseId": case["reviewCaseId"],
        "originalCaseId": case["taskId"],
        "questionSha256": case["questionSha256"],
        "language": case["language"],
        "sourceFamilySha256": sha(case["sourceFamily"].encode("utf-8")),
        "priorReasonAIProvisional": case["targetGateReason"],
        "priorVisibleQuoteOriginalRank": case["targetRank"],
        "priorVisibleQuoteReviewerPassageId": target,
        "passageCustody": sealed_passages,
        "independentlyAdjudicated": False,
        "previousLabelsNotReleasedToReviewers": True,
    }
    return packet, sealed


def csv_text(rows, fields):
    import io
    output = io.StringIO(newline="")
    writer = DictWriter(output, fieldnames=fields, lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    return output.getvalue()


def build():
    check(not OUT.exists(), "NO_OVERWRITE")
    groups, frozen = validate_and_collect()
    cases = choose_diverse(groups)
    blind = []
    sealed = []
    for case in cases:
        packet, key = reviewer_packet_and_key(case)
        blind.append(packet)
        sealed.append(key)
    check(len(blind) == 24, "SAMPLE_SIZE")
    serialized = "".join(json.dumps(v, ensure_ascii=False, sort_keys=True)
                         + "\n" for v in blind)
    # The blind packet must not include any writer decision or previous-label keys.
    for forbidden in ("priorReasonAIProvisional", "writerAnswerText",
                      "goldQuote", "writerStatements", "targetRank",
                      "sourceFamilySha256", "sourceMisattribution"):
        check(forbidden not in serialized, "BLIND_LEAK_" + forbidden)
    template = G36 / "G36-200-BLIND-REVIEWER-VERDICTS-TO-FILL.csv"
    with template.open("r", encoding="utf-8-sig", newline="") as f:
        source_rows = list(DictReader(f))
    check(len(source_rows) == 200, "FULL_G36_REVIEWER_ROWS")
    existing_headers = list(source_rows[0])
    for row in source_rows:
        check(not any(row[key] for key in existing_headers[3:]),
              "EXISTING_REVIEWER_LABELS_MUST_REMAIN_BLANK")
    full_headers = existing_headers + ["questionClauseCount", "expectedAnswerType"]
    full_rows = [{**row, "questionClauseCount": "", "expectedAnswerType": ""}
                 for row in source_rows]
    pilot_rows = [{**{key: "" for key in FORM_COLS},
                   "reviewCaseId": x["reviewCaseId"],
                   "reviewerId": ""} for x in blind]
    arbiter_rows = [{"reviewCaseId": x["reviewCaseId"],
                     "reviewerADecision": "", "reviewerBDecision": "",
                     "disagreementType": "", "arbiterId": "",
                     "adjudicatedVerdict": "", "arbiterNotes": ""}
                    for x in blind]
    files = {
        "REVIEWER-A-BLIND-G62-24.jsonl": serialized,
        "REVIEWER-B-BLIND-G62-24.jsonl": serialized,
        "REVIEWER-A-G62-24-VERDICTS.csv": csv_text(pilot_rows, FORM_COLS),
        "REVIEWER-B-G62-24-VERDICTS.csv": csv_text(pilot_rows, FORM_COLS),
        "REVIEWER-A-G36-200-EXTENDED-VERDICTS.csv": csv_text(full_rows, full_headers),
        "REVIEWER-B-G36-200-EXTENDED-VERDICTS.csv": csv_text(full_rows, full_headers),
        "SEALED-G62-24-CASE-MAP.jsonl": "".join(
            json.dumps(x, ensure_ascii=False, sort_keys=True) + "\n" for x in sealed),
        "SEALED-G62-24-ARBITER-TO-FILL.csv": csv_text(
            arbiter_rows, list(arbiter_rows[0])),
    }
    # Master CSV and sealed map must NOT accompany reviewer packet when sharing.
    OUT.mkdir(parents=True, exist_ok=False)
    for name, text in files.items():
        (OUT / name).write_text(text, encoding="utf-8", newline="\n")
    receipt = {
        "schema": "akp.s2.wp04.pre-adjudication-pilot.v1",
        "status": "BLIND_HUMAN_QUEUES_FROZEN_NO_HUMAN_VERDICTS",
        "g36Frozen200SHA": frozen["inputSha256"],
        "pilotCases": len(cases),
        "samplePerLanguageAndHistoricalReason": 6,
        "historicalReasonOnlyInSealedMap": True,
        "humanReviewerCount": 0,
        "humanGoldCount": 0,
        "arbiterDecisions": 0,
        "reviewerPacketsEqualBytes": (
            files["REVIEWER-A-BLIND-G62-24.jsonl"] ==
            files["REVIEWER-B-BLIND-G62-24.jsonl"]),
        "sampleNotFullT2OrT3": True,
        "reviewerPacketsIncludeUnredactedSourceSnippets": True,
        "requireHumanConfidentialityAndSourceAuthorizationBeforeSharing": True,
        "calTestFamilyDisjointSplitNotYetPerformed": True,
        "sourceFamilyCount": len({c["sourceFamily"] for c in cases}),
        "strataSampleCounts": dict(sorted(Counter(
            c["language"] + "|" + c["targetGateReason"]
            for c in cases).items())),
        "artifacts": {
            name: {"sha256": sha((OUT / name).read_bytes()),
                   "bytes": (OUT / name).stat().st_size}
            for name in files
        },
        "releaseGateAccepted": False,
        "noProductChanges": True,
    }
    (OUT / "PILOT-MANIFEST.json").write_text(
        json.dumps(receipt, ensure_ascii=False, sort_keys=True, indent=2) + "\n",
        encoding="utf-8")
    print(json.dumps({
        "status": receipt["status"],
        "count": receipt["pilotCases"],
        "sourceFamilies": receipt["sourceFamilyCount"],
        "strata": receipt["strataSampleCounts"],
        "reviewerVerdicts": 0,
        "manifestSha256": sha((OUT / "PILOT-MANIFEST.json").read_bytes())
    }, ensure_ascii=False))


def self_test():
    fake = {}
    for language, reason in [
        ("en", "ANSWER_CUE_MISMATCH"),
        ("es", "ANSWER_CUE_MISMATCH"),
        ("en", "PASSAGE_SUPPORT_NOT_DEMONSTRATED"),
        ("es", "PASSAGE_SUPPORT_NOT_DEMONSTRATED"),
    ]:
        fake[(language, reason)] = [
            {"reviewCaseId": redact_id(f"{language}-{reason}-{i}"),
             "sourceFamily": f"fam-{i % 3}",
             "questionSha256": sha(str(i).encode())}
            for i in range(9)]
    a = choose_diverse(fake)
    b = choose_diverse(fake)
    check(a == b and len(a) == 24, "DETERMINISTIC_SAMPLE_TEST")
    check(len({x["reviewCaseId"] for x in a}) == 24, "UNIQUE_IDS_TEST")
    test_case = {
        "reviewCaseId": "abc123", "language": "en", "question": "Who?",
        "questionSha256": "a" * 64, "taskId": "private-case",
        "sourceFamily": "private-source",
        "targetRank": 3,
        "targetGateReason": "ANSWER_CUE_MISMATCH",
        "hits": [
            {"excerpt": f"Source candidate {i}.", "documentId": f"d{i}",
             "unitId": f"u{i}", "revision": "rev"} for i in range(4)
        ],
    }
    shown, sealed = reviewer_packet_and_key(test_case)
    check(len(shown["passages"]) == 4 and
          sealed["priorVisibleQuoteReviewerPassageId"] in
          {x["passageId"] for x in shown["passages"]}, "PASSAGE_SHUFFLE_TEST")
    public = json.dumps(shown)
    check("ANSWER_CUE_MISMATCH" not in public and
          "private-case" not in public and
          "private-source" not in public and
          "priorVisibleQuote" not in public, "BLINDNESS_TEST")
    print("WP04_HUMAN_REVIEW_SELF_TESTS_PASS 4")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--build", action="store_true")
    args = parser.parse_args()
    if args.self_test == args.build:
        parser.error("choose exactly one of --self-test or --build")
    try:
        self_test() if args.self_test else build()
    except Exception as error:
        print("WP04_HUMAN_REVIEW_FAIL_CLOSED " + str(error).split("\n")[0],
              file=sys.stderr)
        sys.exit(1)
