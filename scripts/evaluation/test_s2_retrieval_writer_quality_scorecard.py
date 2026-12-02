#!/usr/bin/env python3
"""No-private-corpus tests for the S2 retrieval and Writer scorecard."""
from __future__ import annotations

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from s2_retrieval_writer_quality_scorecard import (
    load_retrieval, measured_boolean_rate, rate, wilson_95,
)


def fixtures():
    expected = {}
    rows = []
    for index in range(120):
        key = f"fixture-{index:03d}"
        language = "en" if index % 2 == 0 else "es"
        expected[key] = {
            "questionKeySha256": key,
            "proposedDisposition": "EXPLICITLY_DECIDABLE",
            "language": language,
            "sourceFamily": f"family-{index % 12}",
        }
        row = {
            "questionKeySha256": key,
            "language": language,
            "sourceFamily": expected[key]["sourceFamily"],
            "http": 200, "latencyMs": 12.3,
        }
        for k in (1, 5, 10, 20):
            row[f"sourceFamily@{k}"] = k >= 5
            row[f"goldQuote90Original@{k}"] = k >= 10
        rows.append(row)
    report = {
        "schemaVersion": "akp.s2.http-original-source-recall.v1",
        "readOnlyEvaluation": True,
        "productionAnswerCorrectnessMeasured": False,
        "goldKind": "OWNER_PROPOSED_UNADJUDICATED_ORIGINAL_QUOTATIONS",
        "kValues": [1, 5, 10, 20],
        "sourceCount": 12, "projectedSourceCount": 12,
        "route": "/v1/source-passages/search",
        "perCase": rows,
    }
    return expected, report


class ScorecardBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "retrieval.json"
        self.expected, self.report = fixtures()

    def read(self):
        self.path.write_text(json.dumps(self.report), encoding="utf8")
        return load_retrieval(self.path, self.expected)

    def expect_rejected(self):
        with self.assertRaises(ValueError):
            self.read()

    def test_missing_or_partial_direct_context_metrics_remain_unmeasured(self):
        cases = {"a": {}, "b": {}}
        self.assertIsNone(measured_boolean_rate(cases, ["a", "b"], "hit"))
        cases["a"]["hit"] = True
        self.assertIsNone(measured_boolean_rate(cases, ["a", "b"], "hit"))
        cases["b"]["hit"] = False
        self.assertEqual(measured_boolean_rate(cases, ["a", "b"], "hit")["percent"], 50.0)
        cases["b"]["hit"] = "false"
        self.assertIsNone(measured_boolean_rate(cases, ["a", "b"], "hit"))

    def test_valid_complete_owner_proposed_proxy(self):
        report, cases = self.read()
        self.assertEqual(len(cases), 120)
        self.assertEqual(report["route"], "/v1/source-passages/search")
        self.assertEqual(rate(60, 120)["percent"], 50.0)
        self.assertIsNone(rate(0, 0)["percent"])
        self.assertIsNone(rate(0, 0)["wilson95Percent"])
        self.assertLess(wilson_95(60, 120)[0], 50)
        self.assertGreater(wilson_95(60, 120)[1], 50)

    def test_rejects_invented_independent_gold(self):
        self.report["goldKind"] = "INDEPENDENT"
        self.expect_rejected()

    def test_rejects_true_production_accuracy(self):
        self.report["productionAnswerCorrectnessMeasured"] = True
        self.expect_rejected()

    def test_rejects_missing_case_and_duplicate_id(self):
        self.report["perCase"].pop()
        self.expect_rejected()
        self.expected, self.report = fixtures()
        self.report["perCase"][1] = copy.deepcopy(self.report["perCase"][0])
        self.expect_rejected()

    def test_rejects_language_and_family_drift(self):
        self.report["perCase"][0]["language"] = "es"
        self.expect_rejected()
        self.expected, self.report = fixtures()
        self.report["perCase"][0]["sourceFamily"] = "other"
        self.expect_rejected()

    def test_rejects_rank_regression(self):
        self.report["perCase"][0]["sourceFamily@10"] = False
        self.expect_rejected()

    def test_rejects_quote_coverage_without_source(self):
        self.report["perCase"][0]["goldQuote90Original@1"] = True
        self.expect_rejected()

    def test_rejects_incorrect_or_unverifiable_http_schema(self):
        self.report["perCase"][0]["http"] = "200"
        self.expect_rejected()
        self.expected, self.report = fixtures()
        self.report["kValues"] = [1, 5, 10]
        self.expect_rejected()

    def test_rejects_negative_latency(self):
        self.report["perCase"][0]["latencyMs"] = -3
        self.expect_rejected()


if __name__ == "__main__":
    unittest.main()
