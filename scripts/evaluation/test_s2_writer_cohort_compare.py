from __future__ import annotations

import hashlib
import importlib.util
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

SCRIPT = Path(__file__).with_name("s2_writer_cohort_compare.py")
SPEC = importlib.util.spec_from_file_location("s2_writer_cohort", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def fake_corpus():
    return [
        {
            "questionKeySha256": hashlib.sha256(str(i).encode()).hexdigest(),
            "language": "en" if i % 2 == 0 else "es",
            "sourceFamily": "fixture",
            "proposedDisposition":
                "EXPLICITLY_DECIDABLE" if i < 120 else "NOT_SUPPORTED",
        }
        for i in range(240)
    ]


def batch(root, name, corpus, offset=0, size=120, changed=False,
          evaluator="evaluator-v1", complete=True):
    chosen = corpus[offset:offset + size]
    report = {
        "selection": "ALL",
        "familyFilter": None,
        "candidateLimit": 4,
        "datasetSha256": "a" * 64,
        "evaluatorSha256": evaluator,
        "plannedCaseCount": len(chosen),
        "completedCaseCount": len(chosen) if complete else len(chosen) - 1,
        "batchComplete": complete,
        "disposition": chosen[0]["proposedDisposition"],
        "productionAnswerAccuracyMeasured": False,
        "claimsIndependentlyAdjudicated": False,
        "cases": [
            {
                **item,
                "status": (
                    "WITHHELD_SOURCE_WRITER_OUTPUT"
                    if changed and index == 0 else
                    "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED"
                    if item["proposedDisposition"] == "EXPLICITLY_DECIDABLE"
                    else "SOURCE_WRITER_ABSTAINED"
                ),
                "reasonCode": (
                    "CLAIM_CITATION_UNAUTHORIZED" if changed and index == 0
                    else "CLAIM_GAP_OR_UNAUTHORIZED_CITATION"
                    if not changed and index == 0 else None
                ),
                "productionAdmission": False,
                "releaseGateAccepted": False,
            }
            for index, item in enumerate(chosen[:len(chosen) if complete else -1])
        ],
    }
    path = root / (name + ".json")
    path.write_text(json.dumps(report), encoding="utf8")
    return path


class CohortIntegrityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.corpus = fake_corpus()
        self.manifest = {c["questionKeySha256"]: c for c in self.corpus}

    def test_paired_240_keeps_authority_off_and_traces_regressions(self):
        baseline = [
            batch(self.root, "old-pos", self.corpus[:120]),
            batch(self.root, "old-neg", self.corpus[120:]),
        ]
        changed = [
            batch(self.root, "new-pos", self.corpus[:120], changed=True),
            batch(self.root, "new-neg", self.corpus[120:]),
        ]
        a = MODULE.read_arm(baseline, "a" * 64, self.manifest, "OLD")
        b = MODULE.read_arm(changed, "a" * 64, self.manifest, "NEW")
        result = MODULE.compare(a, b)
        self.assertEqual(result["cases"], 240)
        self.assertFalse(result["independentSemanticCorrectnessMeasured"])
        self.assertFalse(result["releaseGateAccepted"])
        self.assertEqual(
            result["groups"]["EXPLICITLY_DECIDABLE:en"]["candidatePositiveDelta"],
            -1,
        )
        self.assertEqual(
            result["groups"]["NOT_SUPPORTED:en"]["newAffirmativeOnProposedNegatives"],
            0,
        )
        self.assertEqual(
            result["formerCombinedRejectReasonFollowup"][0]["currentReason"],
            "CLAIM_CITATION_UNAUTHORIZED",
        )

    def test_partial_cohort_and_duplicate_abort(self):
        a = batch(self.root, "partial", self.corpus[:120], complete=False)
        b = batch(self.root, "negative", self.corpus[120:])
        with self.assertRaisesRegex(ValueError, "INCOMPLETE_OR_EXTRA"):
            MODULE.read_arm([a, b], "a" * 64, self.manifest, "PARTIAL")
        full = batch(self.root, "positive", self.corpus[:120])
        with self.assertRaisesRegex(ValueError, "CASE_IDENTITY"):
            MODULE.read_arm([full, full, b], "a" * 64, self.manifest, "DUPLICATE")

    def test_tampering_and_evaluator_drift_abort(self):
        old = batch(self.root, "one", self.corpus[:120])
        other = batch(self.root, "two", self.corpus[120:], evaluator="changed")
        with self.assertRaisesRegex(ValueError, "EVALUATOR_DRIFT"):
            MODULE.read_arm([old, other], "a" * 64, self.manifest, "CHANGED")
        with self.assertRaisesRegex(ValueError, "FROZEN_INPUT"):
            MODULE.read_arm([old], "b" * 64, self.manifest, "CORRUPT")


if __name__ == "__main__":
    unittest.main()
