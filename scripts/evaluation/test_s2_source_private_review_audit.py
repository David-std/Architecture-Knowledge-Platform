import importlib.util
import json
import tempfile
import unittest
from hashlib import sha256
from pathlib import Path

MODULE = Path(__file__).with_name("s2-source-private-review-audit.py")
spec = importlib.util.spec_from_file_location("private_review", MODULE)
assert spec and spec.loader
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def sha(text: str) -> str:
    return sha256(text.encode("utf8")).hexdigest()


def sample() -> dict:
    original = "😀 Intro: rustup manages Rust versions. End."
    source = "rustup manages Rust versions."
    start = len("😀 Intro: ".encode("utf-16-le")) // 2
    return {
        "schemaVersion": "akp.s2.private-shadow-review-sample.v1",
        "caseSha256": sha("case"), "language": "en",
        "question": "Which tool manages Rust versions?",
        "passages": [{
            "citationId": "SECTION1", "sourceText": source,
            "originalSourceText": original,
            "originalSourceSha256": sha(original),
            "startUtf16": start,
            "endUtf16": start + len(source.encode("utf-16-le")) // 2,
        }],
        "writer": {
            "answerText": "rustup", "abstained": False,
            "statements": [{"citationId": "SECTION1", "text": "rustup"}],
        },
        "review": {"semanticGoldVerified": False, "releaseGateAccepted": False},
    }


class PrivateReviewAuditTest(unittest.TestCase):
    def run_audit(self, samples):
        with tempfile.TemporaryDirectory() as temp:
            input_file = Path(temp) / "private.jsonl"
            output_file = Path(temp) / "result.json"
            input_file.write_text("\n".join(json.dumps(row) for row in samples), "utf8")
            result = mod.audit(input_file, output_file)
            self.assertEqual(json.loads(output_file.read_text("utf8")), result)
            return result

    def test_valid_utf16_and_original_digest(self):
        result = self.run_audit([sample()])
        self.assertEqual(result["counts"]["literal_claims"], 1)
        self.assertEqual(result["counts"]["cited_original_passages"], 1)
        self.assertFalse(result["cases"][0]["semanticGoldVerified"])
        self.assertIsNone(result["cases"][0]["claimFaithfulness"])

    def test_forged_original_content_rejected(self):
        forged = sample()
        forged["passages"][0]["originalSourceText"] = "invented"
        with self.assertRaisesRegex(ValueError, "ORIGINAL_CUSTODY_INVALID|SPAN_OUT_OF_RANGE"):
            self.run_audit([forged])

    def test_unknown_citation_rejected(self):
        forged = sample()
        forged["writer"]["statements"][0]["citationId"] = "SECTION99"
        with self.assertRaisesRegex(ValueError, "UNBOUND_CITATION"):
            self.run_audit([forged])

    def test_blinded_csv_omits_expected_answer_and_all_verdicts(self):
        with tempfile.TemporaryDirectory() as temp:
            private = Path(temp) / "private.jsonl"
            result = Path(temp) / "audit.json"
            review = Path(temp) / "review.csv"
            private.write_text(json.dumps(sample()), "utf8")
            mod.audit(private, result, review)
            import csv
            with review.open(encoding="utf8", newline="") as handle:
                rows = list(csv.DictReader(handle))
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["writer_answer"], "rustup")
            self.assertIn("rustup manages Rust", rows[0]["verified_source_excerpt"])
            self.assertEqual(rows[0]["claim_faithfulness"], "")
            self.assertEqual(rows[0]["answer_addresses_question"], "")
            self.assertEqual(rows[0]["independent_reviewer_id"], "")
            self.assertNotIn("proposed_answer", rows[0])

    def test_blinded_abstention_case_is_reviewable_without_invented_claim(self):
        with tempfile.TemporaryDirectory() as temp:
            from csv import DictReader
            row = sample()
            row["writer"]["answerText"] = ""
            row["writer"]["abstained"] = True
            row["writer"]["statements"] = []
            private = Path(temp) / "private.jsonl"
            review = Path(temp) / "abstentions.csv"
            private.write_text(json.dumps(row), "utf8")
            result = mod.audit(private, Path(temp) / "counts.json", review)
            self.assertEqual(result["counts"]["claims"], 0)
            with review.open(encoding="utf8", newline="") as handle:
                items = list(DictReader(handle))
            self.assertEqual(len(items), 1)
            self.assertEqual(items[0]["writer_abstained"], "true")
            self.assertEqual(items[0]["statement"], "")
            evidence = json.loads(items[0]["verified_source_passages"])
            self.assertEqual(evidence[0]["sourceText"], row["passages"][0]["sourceText"])
            self.assertEqual(evidence[0]["startUtf16"], row["passages"][0]["startUtf16"])
            self.assertNotIn("originalSourceText", evidence[0])
            self.assertEqual(items[0]["abstention_justified"], "")
            self.assertEqual(items[0]["independent_reviewer_id"], "")

    def test_private_review_export_cannot_escape_private_input_directory(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            private = root / "private" / "capture.jsonl"
            private.parent.mkdir()
            private.write_text(json.dumps(sample()), "utf8")
            with self.assertRaisesRegex(ValueError, "MUST_REMAIN_WITH_PRIVATE_INPUT"):
                mod.audit(private, root / "audit.json", root / "public.csv")

    def test_source_review_hides_writer_and_preserves_complete_original(self):
        import csv
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            private = root / "capture.jsonl"
            review = root / "source-only.csv"
            row = sample()
            row["writer"]["answerText"] = "ANSWER_MUST_STAY_BLINDED"
            private.write_text(json.dumps(row), "utf8")
            mod.audit(private, root / "audit.json", source_review_csv=review)
            with review.open(encoding="utf8", newline="") as handle:
                records = list(csv.DictReader(handle))
            self.assertEqual(len(records), 1)
            record = records[0]
            self.assertEqual(json.loads(record["verified_originals"]), {
                row["passages"][0]["originalSourceSha256"]: row["passages"][0]["originalSourceText"]
            })
            self.assertNotIn("ANSWER_MUST_STAY_BLINDED", review.read_text("utf8"))
            self.assertNotIn("writer_answer", record)
            self.assertEqual(record["source_answerability"], "")
            self.assertEqual(record["review_scope"], "PRESENTED_ORIGINALS_NOT_ENTIRE_CORPUS")

    def test_source_review_rejects_external_destination_before_writing(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            private = root / "private" / "capture.jsonl"
            private.parent.mkdir()
            private.write_text(json.dumps(sample()), "utf8")
            result = root / "audit.json"
            with self.assertRaisesRegex(ValueError, "MUST_REMAIN_WITH_PRIVATE_INPUT"):
                mod.audit(private, result, source_review_csv=root / "public.csv")
            self.assertFalse(result.exists())

    def test_review_outputs_cannot_overwrite_input_or_each_other(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            private = root / "capture.jsonl"
            private.write_text(json.dumps(sample()), "utf8")
            original = private.read_bytes()
            with self.assertRaisesRegex(ValueError, "OUTPUT_COLLISION"):
                mod.audit(private, root / "audit.json", source_review_csv=private)
            self.assertEqual(private.read_bytes(), original)
            with self.assertRaisesRegex(ValueError, "OUTPUT_COLLISION"):
                mod.audit(private, root / "audit.json", root / "review.csv", root / "review.csv")

    def test_no_preapproved_gold(self):
        forged = sample()
        forged["review"]["semanticGoldVerified"] = True
        with self.assertRaisesRegex(ValueError, "PREAPPROVED_GOLD"):
            self.run_audit([forged])


if __name__ == "__main__":
    unittest.main()
