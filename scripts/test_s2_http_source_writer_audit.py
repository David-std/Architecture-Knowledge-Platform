from __future__ import annotations

import collections
import hashlib
import importlib.util
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("s2-http-source-writer-audit.py")
SPEC = importlib.util.spec_from_file_location("s2_writer_http", SCRIPT)
assert SPEC and SPEC.loader
RUNNER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(RUNNER)

FAMILIES = [f"fixture-family-{i:02d}" for i in range(12)]
CASES = [
    {
        "sourceFamily": family,
        "language": language,
        "proposedDisposition": disposition,
        "question": f"Question {family} {language} {index} {disposition}",
        "questionKeySha256": hashlib.sha256(
            f"{family}:{language}:{index}:{disposition}".encode("utf8")
        ).hexdigest(),
    }
    for family in FAMILIES
    for language in ("en", "es")
    for disposition in ("EXPLICITLY_DECIDABLE", "NOT_SUPPORTED")
    for index in range(5)
]


class FrozenWriterBatchSelectionTest(unittest.TestCase):
    def test_full_positive_and_negative_groups_are_disjoint(self):
        for disposition in ("EXPLICITLY_DECIDABLE", "NOT_SUPPORTED"):
            cases = RUNNER.choose_cases(CASES, FAMILIES, disposition, "ALL")
            self.assertEqual(len(cases), 120)
            self.assertEqual(len({c["questionKeySha256"] for c in cases}), 120)
            self.assertTrue(all(c["proposedDisposition"] == disposition for c in cases))
            self.assertEqual(
                collections.Counter(c["language"] for c in cases),
                {"en": 60, "es": 60},
            )
            self.assertEqual(set(c["sourceFamily"] for c in cases), set(FAMILIES))

    def test_first_24_represents_every_family_and_both_languages(self):
        cases = RUNNER.choose_cases(CASES, FAMILIES, "NOT_SUPPORTED", "ALL")
        head = cases[:24]
        self.assertEqual(
            collections.Counter(c["sourceFamily"] for c in head),
            {family: 2 for family in FAMILIES},
        )
        self.assertEqual(
            collections.Counter(c["language"] for c in head),
            {"en": 12, "es": 12},
        )
        batches = [cases[offset:offset + 24] for offset in range(0, 120, 24)]
        self.assertEqual(len({c["questionKeySha256"] for b in batches for c in b}), 120)

    def test_previous_stratified_selection_and_fail_closed_validation(self):
        cases = RUNNER.choose_cases(
            CASES, FAMILIES, "NOT_SUPPORTED", "STRATIFIED"
        )
        self.assertEqual(len(cases), 12)
        self.assertEqual([c["sourceFamily"] for c in cases], FAMILIES)
        with self.assertRaisesRegex(ValueError, "CASE_KEY_DUPLICATE"):
            RUNNER.choose_cases([CASES[0], CASES[0]], FAMILIES,
                                CASES[0]["proposedDisposition"], "ALL")
        with self.assertRaisesRegex(ValueError, "SELECTION_INVALID"):
            RUNNER.choose_cases(CASES, FAMILIES, "NOT_SUPPORTED", "UNKNOWN")


if __name__ == "__main__":
    unittest.main()
