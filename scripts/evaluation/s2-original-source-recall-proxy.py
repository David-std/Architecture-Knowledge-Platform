#!/usr/bin/env python3
"""Reproducible RAW-original lexical recall diagnostic, NOT an AKP HTTP run.

Usage:
  python scripts/evaluation/s2-original-source-recall-proxy.py --input-zip FILE --output FILE

The input owner-proposed quotes are locator labels, NOT independently approved
semantic answer gold. Results MUST NOT be called production RAG Recall@k.
"""
from __future__ import annotations

import argparse
from collections import Counter
from hashlib import sha256
import json
import math
from pathlib import Path
import re
import zipfile

STOP = set(
    """the and for are was has had not what which where when why whose whom how
    does did with from that this those these there their would should could about
    into through between within many much have been were your las los del una
    uno son fue con por hay sin sus mas que cual cuales como cuando donde para
    porque desde hasta entre sobre esta este estos estas tiene tienen seria
    puede pueden cuantos cuanto quien quienes""".split()
)
RANKS = (1, 5, 10, 20)
WIDTH = 950
STRIDE = 600


def tokens(value: str) -> list[str]:
    import unicodedata
    unique = dict.fromkeys(
        x.lower() for x in re.findall(r"[\w]+", value)
        if 3 <= len(x) <= 64
        and unicodedata.normalize("NFD", x.lower()).encode("ascii", "ignore").decode() not in STOP
    )
    return list(unique)[:8]


def text_terms(value: str) -> set[str]:
    return set(x.lower() for x in re.findall(r"[\w]+", value))


def rank(question: str, units: list[dict], df: Counter[str], mode: str) -> list[dict]:
    terms = tokens(question)
    scored = []
    for unit in units:
        matches = [t for t in terms if t in unit["terms"]]
        if len(matches) < (2 if mode == "pair" else 1):
            continue
        score = sum(math.log(1 + len(units) / (1 + df[t])) for t in matches)
        scored.append((-len(matches), -score, unit["family"], unit["start"], unit))
    scored.sort(key=lambda row: row[:4])
    return [x[4] for x in scored]


def merged(primary: list[dict], fallback: list[dict], k: int = 20) -> list[dict]:
    seen = set()
    answer = []
    for source in (primary[:k], fallback[:k] if len(primary) < k else []):
        for unit in source:
            key = (unit["family"], unit["start"])
            if key not in seen:
                seen.add(key)
                answer.append(unit)
            if len(answer) == k:
                return answer
    return answer


def interval_union_coverage(intervals: list[tuple[int, int]], lo: int, hi: int) -> float:
    portions = sorted((max(lo, a), min(hi, b)) for a, b in intervals if a < hi and b > lo)
    right = lo
    covered = 0
    for a, b in portions:
        covered += max(0, b - max(right, a))
        right = max(right, b)
    return covered / (hi - lo)


def measure(cases: list[dict], units: list[dict], df: Counter[str], mode: str) -> dict:
    counters = {lang: Counter() for lang in ("en", "es", "all")}
    observations = []
    for case in cases:
        fam = case["sourceFamily"]
        gold = case["_gold"]
        pair = rank(case["question"], units, df, "pair")
        candidates = pair if mode == "strict_pair" else merged(pair, rank(case["question"], units, df, "anchor"))
        observation = {"questionKeySha256": case["questionKeySha256"], "language": case["language"]}
        for k in RANKS:
            top = candidates[:k]
            family = any(u["family"] == fam for u in top)
            gold_covered = all(
                interval_union_coverage(
                    [(u["start"], u["end"]) for u in top if u["family"] == fam], a, b
                ) >= 0.9 for a, b in gold
            )
            for language in ("all", case["language"]):
                counters[language]["n"] += k == 1
                counters[language][f"sourceFamily@{k}"] += family
                counters[language][f"goldQuote90@{k}"] += gold_covered
            observation[f"sourceFamily@{k}"] = family
            observation[f"goldQuote90@{k}"] = gold_covered
        observations.append(observation)
    return {
        "scores": {
            lang: {"cases": count["n"], **{
                key: {"numerator": count[key], "denominator": count["n"],
                      "percent": round(100 * count[key] / count["n"], 2)}
                for k in RANKS for key in (f"sourceFamily@{k}", f"goldQuote90@{k}")
            }} for lang, count in counters.items()
        },
        "perCase": observations,
    }


def run(archive: Path) -> dict:
    with zipfile.ZipFile(archive) as z:
        manifest = json.loads(z.read("candidate-source-manifest.json"))
        cases = json.loads(z.read("owner-case-proposals-240.json"))["cases"]
        cases = [c.copy() for c in cases if c["proposedDisposition"] == "EXPLICITLY_DECIDABLE"]
        source_files = {}
        checked = {}
        for entry in manifest["families"]:
            files = entry["files"]
            if len(files) != 1:
                raise ValueError("Expected one frozen original per family")
            item = files[0]
            raw = z.read(item["localRelativePath"])
            if sha256(raw).hexdigest() != item["sourceSha256"]:
                raise ValueError("Original SOURCE SHA mismatch: " + entry["publisherFamily"])
            source_files[entry["publisherFamily"]] = raw.decode("utf-8-sig")
            checked[entry["publisherFamily"]] = item["sourceSha256"]

    units = [
        {"family": fam, "start": start, "end": min(start + WIDTH, len(text)),
         "terms": text_terms(text[start:start+WIDTH])}
        for fam, text in source_files.items() for start in range(0, len(text), STRIDE)
    ]
    df = Counter(term for u in units for term in u["terms"])
    integrity = Counter()
    for case in cases:
        original = source_files[case["sourceFamily"]]
        gold = []
        for quote in case["proposedQuotes"]:
            excerpt = quote["quote"]
            occurrences = []
            cursor = 0
            while True:
                at = original.find(excerpt, cursor)
                if at < 0:
                    break
                occurrences.append(at)
                cursor = at + 1
            if not occurrences:
                raise ValueError("Owner quote not found in source: " + case["questionKeySha256"])
            # The owner locator uses UTF-16 positions; Python indexes
            # Unicode code points. Resolve duplicates using the verified
            # nearest owner locator rather than choosing the first match.
            declared = quote["startUtf16"]
            start = min(
                occurrences,
                key=lambda at: abs(len(original[:at].encode("utf-16-le")) // 2 - declared),
            )
            if abs(len(original[:start].encode("utf-16-le")) // 2 - declared) > 4:
                raise ValueError("Owner quote locator mismatch: " + case["questionKeySha256"])
            if len(occurrences) > 1:
                integrity["ambiguousTextResolvedByOwnerLocator"] += 1
            gold.append((start, start + len(excerpt)))
            integrity["quotesVerified"] += 1
        if not gold:
            raise ValueError("Gold quote absent: " + case["questionKeySha256"])
        case["_gold"] = gold
        integrity["casesVerified"] += 1
    return {
        "schemaVersion": "akp.s2.raw-original-lexical-diagnostic.v1",
        "dataKind": "OWNER_PROPOSED_QUOTE_LOCATORS_NOT_INDEPENDENT_GOLD",
        "executionKind": "RAW_FILE_PROXY_NOT_AUTHENTICATED_HTTP",
        "pipelineExcluded": ["SOURCE_EXTRACTION", "SOURCE_PROJECTION_UNITS",
                             "POSTGRES_TSRANK_CD", "E5", "READER", "ACL",
                             "CONTEXT_PACKET", "NATIVE_WRITER"],
        "chunking": {"widthChars": WIDTH, "strideChars": STRIDE, "units": len(units)},
        "sourceSha256": checked,
        "integrity": dict(integrity),
        "strict_pair": measure(cases, units, df, "strict_pair"),
        "content_anchor_fallback": measure(cases, units, df, "content_anchor_fallback"),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input-zip", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    report = run(args.input_zip)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    for mode in ("strict_pair", "content_anchor_fallback"):
        print(mode, json.dumps(report[mode]["scores"]["all"], ensure_ascii=False))
    print("RAW_FILE_PROXY_NOT_HTTP", str(args.output))


if __name__ == "__main__":
    main()
