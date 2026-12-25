"""Synthetic safety regressions for the G47 frozen evidence audit.

Does not read private G36 documents, access Docker, or invoke a model.
"""
import copy
import hashlib
import importlib.util
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("s2-audit-automated-frozen-answer-proxies.py")
spec = importlib.util.spec_from_file_location("g47_audit", SCRIPT)
g47 = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(g47)


def sha(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def make_case():
    question = "Who approved SR-41?"
    answer = "Mara approved SR-41."
    passages = [
        "Mara approved SR-41.",
        "The team archived a notice.",
        "Other unrelated information.",
        "No further approvals recorded.",
    ]
    blind = {
        "caseId": "toy-1",
        "language": "en",
        "question": question,
        "questionSha256": sha(question),
        "sections": [
            {"id": f"SECTION{i+1}", "text": s, "textSha256": sha(s)}
            for i, s in enumerate(passages)
        ],
        "writerStatus": "STRUCTURALLY_VALID",
        "writerAnswerText": answer,
        "writerAbstained": False,
        "writerStatements": [{
            "text": answer,
            "startUtf16": 0,
            "endUtf16": len(answer.encode("utf-16-le")) // 2,
            "citationId": "SECTION1",
        }],
        "noReferenceLabelsOrExpectedAnswersIncluded": True,
    }
    after = {
        "taskId": "toy-1",
        "language": "en",
        "category": "ANSWERABLE_EXPLICIT",
        "writerStatus": "STRUCTURALLY_VALID",
        "notProductAdmittedContext": True,
        "humanWholeAnswerTruthVerified": False,
        "formalAffirmative": True,
        "referenceQuoteVisible": True,
        "affirmativeQuoteCitationProxy": True,
        "applicationAdmittedHits": 1,
    }
    return blind, after


class TestG47Audit(unittest.TestCase):
    def test_exact_source_and_claim_citation_are_measurable_not_gold(self):
        blind, after = make_case()
        result = g47.classify_case(blind, after)
        self.assertTrue(result["allCitationsExist"])
        self.assertTrue(result["allAnswerSpansMatch"])
        self.assertTrue(result["allClaimTextsVerbatimInCitedSection"])

    def test_tampered_source_excerpt_refused(self):
        blind, after = make_case()
        blind["sections"][0]["text"] = "An edited original"
        with self.assertRaisesRegex(ValueError, "TAMPERED_FROZEN_EXCERPT"):
            g47.classify_case(blind, after)

    def test_question_hash_changed_refused(self):
        blind, after = make_case()
        blind["question"] = "Who did not approve?"
        with self.assertRaisesRegex(ValueError, "IDENTITY"):
            g47.classify_case(blind, after)

    def test_wrong_citation_id_refused(self):
        blind, after = make_case()
        blind["writerStatements"][0]["citationId"] = "SECTION5"
        with self.assertRaisesRegex(ValueError, "CITATION"):
            g47.classify_case(blind, after)

    def test_wrong_utf16_end_refused(self):
        blind, after = make_case()
        blind["writerStatements"][0]["endUtf16"] += 1
        with self.assertRaisesRegex(ValueError, "CITATION_OR_UTF16"):
            g47.classify_case(blind, after)

    def test_surrogate_pair_straddling_refused(self):
        self.assertTrue(g47.utf16_slice_matches("A🙂B", 1, 3, "🙂"))
        self.assertFalse(g47.utf16_slice_matches("A🙂B", 1, 2, "🙂"))
        self.assertFalse(g47.utf16_slice_matches("A🙂B", 2, 3, "🙂"))

    def test_negative_label_with_quote_is_still_not_semantic_gold(self):
        blind, after = make_case()
        after["category"] = "NOT_ANSWERABLE"
        outcome = g47.classify_case(blind, after)
        self.assertTrue(outcome["allClaimTextsVerbatimInCitedSection"])
        self.assertTrue(outcome["affirmative"])
        self.assertEqual(outcome["category"], "NOT_ANSWERABLE")

    def test_nonverbatim_claim_is_risk_signal_not_false_entailment_verdict(self):
        blind, after = make_case()
        rewritten = "SR-41 approved Mara."
        blind["writerAnswerText"] = rewritten
        blind["writerStatements"][0]["text"] = rewritten
        blind["writerStatements"][0]["endUtf16"] = len(rewritten)
        result = g47.classify_case(blind, after)
        self.assertFalse(result["allClaimTextsVerbatimInCitedSection"])
        self.assertTrue(result["allCitationsExist"])

    def test_unbound_number_is_risk_not_proof_of_factual_error(self):
        blind, after = make_case()
        answer = "Mara approved SR-99."
        blind["writerAnswerText"] = answer
        blind["writerStatements"][0]["text"] = answer
        blind["writerStatements"][0]["endUtf16"] = len(answer)
        result = g47.classify_case(blind, after)
        self.assertTrue(result["numericLiteralMismatchRisk"])

    def test_writer_status_mismatch_refused(self):
        blind, after = make_case()
        after["formalAffirmative"] = False
        with self.assertRaisesRegex(ValueError, "AFFIRMATION"):
            g47.classify_case(blind, after)

    def test_rejected_output_without_claims_is_validly_unscored(self):
        blind, after = make_case()
        blind["writerStatus"] = after["writerStatus"] = "REJECTED"
        blind["writerAbstained"] = None
        blind["writerAnswerText"] = None
        blind["writerStatements"] = []
        after["formalAffirmative"] = False
        result = g47.classify_case(blind, after)
        self.assertTrue(result["rejected"])
        self.assertFalse(result["affirmative"])


if __name__ == "__main__":
    unittest.main()
