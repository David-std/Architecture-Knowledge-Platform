#!/usr/bin/env python3
"""Paired offline BM25 versus fixed unique-query-term scoring on same SOURCE spans.

No reviewer quote enters either selector. Same originals, candidate window size,
stride, existing-window exclusions and one-extra-window budget for each method.
Only aggregate measurements are written to the local ignored receipt.
"""
import collections
import csv
import importlib.util
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODULE = HERE / "s2_bm25_original_window_benchmark.py"
SPEC = importlib.util.spec_from_file_location("s2bm25", MODULE)
S = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(S)


def lexical_extra_window(question, originals, exclusions):
    q = set(S.tokens(question))
    if not q:
        return None
    minimum = min(len(q), 2)
    best = None
    best_score = 0
    for sha, original in sorted(originals.items()):
        if not original or len(original) > 2_000_000:
            continue
        last = max(0, len(original) - S.WIDTH)
        starts = sorted(set([*range(0, last + 1, S.STEP), last]))
        for start in starts:
            end = min(len(original), start + S.WIDTH)
            if any(
                sha == previous_sha and
                max(0, min(end, old_end) - max(start, old_start)) >=
                .75 * min(end - start, old_end - old_start)
                for previous_sha, old_start, old_end in exclusions
            ):
                continue
            text = original[start:end]
            score = len(q.intersection(S.tokens(text)))
            if score >= minimum and score > best_score:
                best = (sha, text)
                best_score = score
    return best


def compare(capture_file, review_file, output_file):
    if output_file.exists():
        raise ValueError("PAIRED_BENCHMARK_RECEIPT_ALREADY_EXISTS")
    S.csv.field_size_limit(100_000_000)
    cases = {}
    with capture_file.open(encoding="utf8") as source:
        for line in source:
            if line.strip():
                row = json.loads(line)
                cases[row["caseSha256"]] = row
    with review_file.open(encoding="utf-8-sig", newline="") as source:
        reviews = list(csv.DictReader(source))
    groups = collections.defaultdict(collections.Counter)
    reviewed = set()
    for review in reviews:
        if review["source_answerability"] != "ANSWERABLE_EXPLICIT":
            continue
        key = review["case_sha256"]
        if key in reviewed:
            raise ValueError("DUPLICATED_SOURCE_REVIEW")
        reviewed.add(key)
        captured = cases[key]
        if captured["question"] != review["question"] or captured["language"] != review["language"]:
            raise ValueError("QUESTION_IDENTITY_DRIFT")
        originals, excluded = S.validate_original_windows(captured["passages"])
        quote = review["reviewer_evidence_quote"]
        if not quote or not any(quote in doc for doc in originals.values()):
            raise ValueError("REVIEWER_QUOTE_NOT_LITERAL")
        # Inference below takes ONLY original/question/existing spans, never labels.
        bm25 = S.propose_bm25_window(captured["question"], originals, excluded)
        lexical = lexical_extra_window(captured["question"], originals, excluded)
        base = any(quote in passage["sourceText"] for passage in captured["passages"])
        b_hit = base or (bm25 is not None and quote in bm25[1])
        l_hit = base or (lexical is not None and quote in lexical[1])
        part = "holdout" if int(key[:8], 16) % 5 == 0 else "development"
        language = review["language"]
        for group in ("all", part, language, f"{language}:{part}"):
            c = groups[group]
            c["cases"] += 1
            c["baseline"] += int(base)
            c["bm25"] += int(b_hit)
            c["lexical"] += int(l_hit)
            c["bm25_only"] += int(b_hit and not l_hit)
            c["lexical_only"] += int(l_hit and not b_hit)
            c["new_bm25"] += int(b_hit and not base)
            c["new_lexical"] += int(l_hit and not base)
    result = {
        "schemaVersion": "akp.s2.paired-bm25-versus-lexical.v1",
        "method": "one question-only 1100-codepoint extra window, 330 stride, same exclusions",
        "reviewerQuotesUsedForSelection": False,
        "reviewerQuotesUsedOnlyForScoring": True,
        "caseCount": len(reviewed),
        "groups": {key: dict(value) for key, value in sorted(groups.items())},
        "holdoutNotUsedForParameterTuning": True,
        "newModelAnswersEvaluated": False,
        "productionGateAccepted": False,
    }
    output_file.write_text(json.dumps(result, indent=2), encoding="utf8")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    root = Path("reports/local")
    compare(root/"cohort-replay-7dd30477-private-capture.jsonl",
            root/"cohort-replay-7dd30477-source-only-review.csv",
            root/"cohort-replay-7dd30477-warm-run/bm25-versus-lexical-paired-v1.json")
