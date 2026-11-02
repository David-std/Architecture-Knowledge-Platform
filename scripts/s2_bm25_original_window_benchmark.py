#!/usr/bin/env python3
"""Offline BM25 extra-window benchmark on the private original-byte review queue.

Question-only ranking; reviewer quotations are used only AFTER selection to
measure literal coverage. No application or production writes.
References: Robertson & Zaragoza, BM25 and Beyond, DOI 10.1561/1500000019;
Haystack's documented InMemoryBM25Retriever.
"""
from __future__ import annotations

import argparse
import collections
import csv
import hashlib
import json
import math
import re
import unicodedata
from pathlib import Path

K1 = 1.2
B = 0.75
WIDTH = 1100
STEP = 330
STOP = set("""what who when where which whose how why does did have has the and or about with from
that this those these into were whom describe explain list according
como cual cuales quien quienes cuando donde sobre para entre desde
esta estos estas este segun cuyo porque explica indica informe documento
las los del una uno unos unas por con sin que cuál cuáles dónde cómo
es son fue sera está""".split())


def tokens(value: str) -> list[str]:
    normalized = "".join(char for char in unicodedata.normalize("NFKD", value.casefold())
                         if not unicodedata.combining(char))
    return [term for term in re.findall(r"[^\W_]+", normalized, flags=re.UNICODE)
            if len(term) >= 3 and term not in STOP and not term.isdecimal()]


def utf16_to_python_index(value: str, offset: int) -> int:
    """Reject offsets splitting Unicode surrogate pairs; do not round."""
    if not isinstance(offset, int) or offset < 0:
        raise ValueError("INVALID_ORIGINAL_UTF16_OFFSET")
    encoded = value.encode("utf-16-le")
    if offset * 2 > len(encoded):
        raise ValueError("OUT_OF_RANGE_ORIGINAL_UTF16_OFFSET")
    try:
        return len(encoded[:offset * 2].decode("utf-16-le"))
    except UnicodeDecodeError as exc:
        raise ValueError("SPLIT_ORIGINAL_UTF16_SURROGATE") from exc


def validate_original_windows(passages: list[dict]) -> tuple[dict[str, str], list[tuple[str, int, int]]]:
    originals = {}
    exclusions = []
    for passage in passages:
        sha = passage["originalSourceSha256"]
        original = passage["originalSourceText"]
        if not isinstance(sha, str) or len(sha) != 64 or not isinstance(original, str):
            raise ValueError("UNVERIFIED_ORIGINAL_SOURCE")
        if hashlib.sha256(original.encode("utf8")).hexdigest() != sha:
            raise ValueError("ORIGINAL_SHA256_MISMATCH")
        if sha in originals and originals[sha] != original:
            raise ValueError("ORIGINAL_HASH_COLLISION")
        originals[sha] = original
        start = utf16_to_python_index(original, passage["startUtf16"])
        end = utf16_to_python_index(original, passage["endUtf16"])
        if end <= start or original[start:end] != passage["sourceText"]:
            raise ValueError("ORIGINAL_WINDOW_CUSTODY_MISMATCH")
        exclusions.append((sha, start, end))
    return originals, exclusions


def propose_bm25_window(question: str, originals: dict[str, str],
                        existing: list[tuple[str, int, int]]) -> tuple[str, str] | None:
    """Select one extra passage using question and authorized original ONLY.

    All offsets in this function are Python codepoint indices, not UTF-16.
    Reviewer quotes/labels are never passed in or read here.
    """
    q = sorted(set(tokens(question)))
    if not q or len(question) > 2048 or len(q) > 100:
        return None
    windows = []
    for sha, original in sorted(originals.items()):
        if not original or len(original) > 2_000_000:
            continue
        max_start = max(0, len(original) - WIDTH)
        starts = sorted(set([*range(0, max_start + 1, STEP), max_start]))
        for start in starts:
            end = min(len(original), start + WIDTH)
            if any(
                original_sha == sha and max(0, min(end, old_end) - max(start, old_start)) >=
                0.75 * min(end - start, old_end - old_start)
                for original_sha, old_start, old_end in existing
            ):
                continue
            passage = original[start:end]
            histogram = collections.Counter(tokens(passage))
            if not set(q).intersection(histogram):
                continue
            windows.append((sha, start, passage, histogram, sum(histogram.values())))
    if not windows:
        return None
    n = len(windows)
    average = sum(max(w[4], 1) for w in windows) / n
    df = collections.Counter()
    for _, _, _, histogram, _ in windows:
        for term in q:
            df[term] += int(term in histogram)
    best_score = -1.0
    best = None
    for sha, _start, passage, histogram, length in windows:
        score = 0.0
        for term in q:
            tf = histogram[term]
            if not tf:
                continue
            idf = math.log(1 + (n - df[term] + .5) / (df[term] + .5))
            score += idf * tf * (K1 + 1) / (tf + K1 * (1 - B + B * max(length, 1) / average))
        if score > best_score + 1e-12:
            best_score = score
            best = (sha, passage)
    return best


def evaluate(capture_path: Path, review_path: Path, output: Path) -> dict:
    if output.exists():
        raise ValueError("BM25_RECEIPT_ALREADY_EXISTS")
    csv.field_size_limit(100_000_000)
    captures = {}
    with capture_path.open(encoding="utf8") as stream:
        for line in stream:
            if not line.strip():
                continue
            item = json.loads(line)
            case_key = item["caseSha256"]
            if case_key in captures:
                raise ValueError("DUPLICATE_CAPTURE_CASE")
            captures[case_key] = item
    with review_path.open(encoding="utf-8-sig", newline="") as stream:
        rows = list(csv.DictReader(stream))
    groups = collections.defaultdict(collections.Counter)
    seen = set()
    for row in rows:
        if row["source_answerability"] != "ANSWERABLE_EXPLICIT":
            continue
        case_key = row["case_sha256"]
        if case_key in seen:
            raise ValueError("DUPLICATE_SOURCE_REVIEW_CASE")
        seen.add(case_key)
        item = captures.get(case_key)
        if item is None:
            raise ValueError("SOURCE_CASE_NOT_IN_CAPTURE")
        if row["question"] != item["question"] or row["language"] != item["language"]:
            raise ValueError("REVIEW_CAPTURE_QUESTION_MISMATCH")
        originals, exclusions = validate_original_windows(item["passages"])
        quote = row["reviewer_evidence_quote"]
        if not quote or not any(quote in original for original in originals.values()):
            raise ValueError("REVIEW_QUOTE_NOT_LITERAL_IN_ORIGINAL")
        baseline = any(quote in p["sourceText"] for p in item["passages"])
        # This call does NOT see the quote or its evaluation labels.
        proposal = propose_bm25_window(item["question"], originals, exclusions)
        extra_hit = bool(proposal and quote in proposal[1])
        union_hit = baseline or extra_hit
        split = "holdout" if int(case_key[:8], 16) % 5 == 0 else "development"
        language = row["language"]
        for group in ("all", language, split, f"{language}:{split}"):
            stat = groups[group]
            stat["answerable"] += 1
            stat["baseline_quote_hits"] += int(baseline)
            stat["bm25_union_quote_hits"] += int(union_hit)
            stat["new_quote_hits"] += int(not baseline and extra_hit)
            stat["additional_window_proposed"] += int(proposal is not None)
            stat["long_quotes_over_window"] += int(len(quote) > WIDTH)
    result = {
        "schemaVersion": "akp.s2.bm25-offline-window-proxy.v2",
        "method": "BM25(k1=1.2,b=0.75) one 1100-codepoint window, stride 330",
        "reviewQuoteUsedOnlyAfterQuestionOnlyRanking": True,
        "originalSha256AndUtf16CustodyVerified": True,
        "inputAnswerableCases": len(seen),
        "groups": {key: dict(value) for key, value in sorted(groups.items())},
        "onlyAggregateDataInReceipt": True,
        "semanticAccuracyCertified": False,
        "productionGateAccepted": False,
        "runtimeEnabled": False,
    }
    output.write_text(json.dumps(result, indent=2), encoding="utf8")
    print(json.dumps(result, ensure_ascii=False))
    return result


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--capture", type=Path, required=True)
    p.add_argument("--review", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    options = p.parse_args()
    evaluate(options.capture, options.review, options.output)


if __name__ == "__main__":
    main()
