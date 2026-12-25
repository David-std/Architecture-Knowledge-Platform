"""Summarizes document_intelligence_parser_comparison.py output per document kind and adapter.

usage: python document_intelligence_parser_comparison_summary.py <out.jsonl>
"""

from __future__ import annotations

import collections
import json
import statistics
import sys
from pathlib import Path


def median(values: list[float | None]) -> float | None:
    present = [value for value in values if value is not None]
    return round(statistics.median(present), 3) if present else None


def p95(values: list[int]) -> int | None:
    ordered = sorted(values)
    return ordered[int(0.95 * (len(ordered) - 1))] if ordered else None


def ratio(found: int, total: int) -> str:
    return f"{found}/{total}" if total else "-"


def main() -> None:
    with Path(sys.argv[1]).open(encoding="utf-8") as stream:
        rows = [json.loads(line) for line in stream]
    groups: dict[tuple[str, str], list[dict]] = collections.defaultdict(list)
    for row in rows:
        groups[(row["kind"], row["adapter"])].append(row)
    print(
        "kind|adapter|n|ok|errors|empty|WER med|CER med|word recall med|cells structured|"
        "cells in text|page match|locator med|label recall med|ms p50|ms p95"
    )
    for (kind, adapter), group in sorted(groups.items()):
        ok = [row for row in group if row["status"] == "OK"]
        gold_cells = sum(row.get("goldCells", 0) for row in ok)
        paged = [row for row in ok if row.get("goldPages")]
        fields = [
            kind,
            adapter,
            len(group),
            len(ok),
            len(group) - len(ok),
            sum(row.get("empty", False) for row in ok),
            median([row.get("wer") for row in ok]),
            median([row.get("cer") for row in ok]),
            median([row.get("wordRecall") for row in ok]),
            ratio(sum(row.get("cellsStructured", 0) for row in ok), gold_cells),
            ratio(sum(row.get("cellsInText", 0) for row in ok), gold_cells),
            ratio(sum(row["pages"] == row["goldPages"] for row in paged), len(paged)),
            median([row.get("locatorRate") for row in ok]),
            median([row.get("labelRecall") for row in ok]),
            median([row["ms"] for row in group]),
            p95([row["ms"] for row in group]),
        ]
        print("|".join(map(str, fields)))
    errors = collections.Counter(
        (row["adapter"], row["kind"], row.get("error"), (row.get("message") or "")[:80])
        for row in rows
        if row["status"] != "OK"
    )
    for key, count in errors.items():
        print("ERR", count, key)


if __name__ == "__main__":
    main()
