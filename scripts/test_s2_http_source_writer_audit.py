from __future__ import annotations

import collections
import contextlib
import io
import json
import tempfile
import zipfile
from unittest.mock import patch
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


class WriterBatchIntegrityTest(unittest.TestCase):
    def fixture(self, root):
        archive = root / "fixture.zip"
        state = root / "state.json"
        with zipfile.ZipFile(archive, "w") as z:
            z.writestr("owner-case-proposals-240.json", json.dumps({"cases": CASES}))
            z.writestr("candidate-source-manifest.json", json.dumps({
                "families": [{"publisherFamily": f} for f in FAMILIES]
            }))
        state.write_text(json.dumps({"spaceId": "synthetic-space",
                                    "vaultId": "synthetic-vault",
                                    "token": "synthetic-private-token"}), encoding="utf8")
        return archive, state, root / "report.json"

    def test_rejects_cases_that_would_be_silently_omitted(self):
        for field, value, error in [
            ("sourceFamily", "unknown", "FAMILY_UNKNOWN"),
            ("language", "fr", "LANGUAGE_INVALID"),
            ("proposedDisposition", "unknown", "DISPOSITION_INVALID"),
        ]:
            invalid = [{**CASES[0], field: value}, *CASES[1:]]
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, error):
                RUNNER.choose_cases(invalid, FAMILIES, "NOT_SUPPORTED", "ALL")
        with self.assertRaisesRegex(ValueError, "FAMILY_DUPLICATE"):
            RUNNER.choose_cases(CASES, FAMILIES + [FAMILIES[0]], "NOT_SUPPORTED", "ALL")
        # Duplicates outside a stratified sample must also stop the run.
        with self.assertRaisesRegex(ValueError, "CASE_KEY_DUPLICATE"):
            RUNNER.choose_cases(CASES + [CASES[-1]], FAMILIES,
                                "EXPLICITLY_DECIDABLE", "STRATIFIED")

    def test_full_batch_records_completeness_without_claiming_correctness(self):
        with tempfile.TemporaryDirectory() as temp:
            archive, state, output = self.fixture(Path(temp))
            with patch.object(RUNNER, "post", return_value=(200, {})) as post, contextlib.redirect_stdout(io.StringIO()):
                RUNNER.run(archive, state, output, max_cases=120,
                           disposition="NOT_SUPPORTED", selection="ALL")
            report = json.loads(output.read_text(encoding="utf8"))
            self.assertEqual(post.call_count, 120)
            self.assertEqual(report["plannedCaseCount"], 120)
            self.assertEqual(report["completedCaseCount"], 120)
            self.assertTrue(report["batchComplete"])
            self.assertTrue(report["entireDispositionComplete"])
            self.assertFalse(report["runtimeProvenanceVerified"])
            self.assertFalse(report["productionAnswerAccuracyMeasured"])
            self.assertEqual(report["datasetSha256"], hashlib.sha256(archive.read_bytes()).hexdigest())
            self.assertNotIn("synthetic-private-token", output.read_text(encoding="utf8"))

    def test_subset_is_never_reported_as_full_disposition(self):
        for settings in [{"selection": "STRATIFIED"},
                         {"selection": "ALL", "family": FAMILIES[0]},
                         {"selection": "ALL", "offset": 24, "max_cases": 24}]:
            with self.subTest(settings=settings), tempfile.TemporaryDirectory() as temp:
                archive, state, output = self.fixture(Path(temp))
                args = {"max_cases": 120, **settings}
                with patch.object(RUNNER, "post", return_value=(200, {})), contextlib.redirect_stdout(io.StringIO()):
                    RUNNER.run(archive, state, output, **args)
                report = json.loads(output.read_text(encoding="utf8"))
                self.assertTrue(report["batchComplete"])
                self.assertFalse(report["entireDispositionComplete"])
                self.assertEqual(report["dispositionCaseCount"], 120)

    def test_interruption_keeps_partial_batch_explicit(self):
        with tempfile.TemporaryDirectory() as temp:
            archive, state, output = self.fixture(Path(temp))
            with patch.object(RUNNER, "post", side_effect=[(200, {}), RuntimeError("interrupted")]), contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaisesRegex(RuntimeError, "interrupted"):
                    RUNNER.run(archive, state, output, max_cases=2, selection="ALL")
            report = json.loads(output.read_text(encoding="utf8"))
            self.assertEqual(report["completedCaseCount"], 1)
            self.assertEqual(report["plannedCaseCount"], 2)
            self.assertFalse(report["batchComplete"])
            self.assertFalse(report["entireDispositionComplete"])

    def test_does_not_overwrite_inputs_or_existing_results(self):
        with tempfile.TemporaryDirectory() as temp:
            archive, state, output = self.fixture(Path(temp))
            output.write_text("preserve-existing-result", encoding="utf8")
            with patch.object(RUNNER, "post") as post:
                for target in (archive, state, output):
                    before = target.read_bytes()
                    with self.subTest(target=target.name), self.assertRaisesRegex(ValueError, "OUTPUT_"):
                        RUNNER.run(archive, state, target)
                    self.assertEqual(target.read_bytes(), before)
                post.assert_not_called()


if __name__ == "__main__":
    unittest.main()
