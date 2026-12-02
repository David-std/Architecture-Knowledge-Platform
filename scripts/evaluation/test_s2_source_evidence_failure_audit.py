"""Private SOURCE-window diagnostic invariants, with synthetic data only."""
import importlib.util
import json
import unittest
from pathlib import Path

SOURCE=Path(__file__).with_name("s2_source_evidence_failure_audit.py")
SPEC=importlib.util.spec_from_file_location("s2_source_evidence_failure_audit",SOURCE)
M=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)

class SourceEvidenceFailureTests(unittest.TestCase):
    def fixtures(self):
        q="Which verified fragment answers the synthetic question?"
        text="The verified synthetic answer is forty two."
        source=[{"case_sha256":"case0","language":"es","question":q,
            "source_answerability":"ANSWERABLE_EXPLICIT",
            "verified_originals":json.dumps({"d"*64:text}),
            "reviewer_evidence_quote":"forty two"}]
        claims=[{"case_sha256":"case0","language":"es","question":q,
            "source_answerability":"ANSWERABLE_EXPLICIT",
            "writer_abstained":"true","abstention_justified":"NO",
            "claim_faithfulness":"NOT_APPLICABLE",
            "answer_addresses_question":"NOT_APPLICABLE"}]
        rows=[{"case_sha256":"case0","candidate_sha256":"first",
                "passage_sha256":"1"*64,"passage_text":"Unrelated synthetic span"},
              {"case_sha256":"case0","candidate_sha256":"second",
                "passage_sha256":"2"*64,"passage_text":text}]
        method=[{"case_sha256":"case0","original_baseline":["first"],
                 "lexical_top1":["first"],"bm25_top1":["second"],
                 "multilingual_e5_top3":["second","first"]}]
        priority=[{**rows[0],"relevance_verdict":"IRRELEVANT"},
                  {**rows[1],"relevance_verdict":"DIRECT_ANSWER"}]
        return source,claims,rows,method,priority

    def test_valid_synthetic_comparison_no_private_quote_in_receipt(self):
        result=M.calculate(*self.fixtures())
        self.assertEqual(result["category_counts"],{"UNJUSTIFIED_ABSTENTION":1})
        rate=result["quote_coverage_by_failure"]["UNJUSTIFIED_ABSTENTION:es"]
        self.assertEqual((rate["quote_original"],rate["quote_original_plus_bm25"],
                          rate["quote_original_plus_lexical"]), (0,1,0))
        checked=result["human_direct_relevance_priority_only"]["UNJUSTIFIED_ABSTENTION:es"]
        self.assertEqual((checked["direct_original_plus_e5top1"],
                          checked["direct_original_plus_bm25"]),(1,1))
        self.assertNotIn("forty two",json.dumps(result))
        self.assertFalse(result["release_gate_accepted"])

    def test_wrong_case_method_candidate_fails_closed(self):
        fixture=list(self.fixtures())
        fixture[3][0]["bm25_top1"]=["third-party"]
        with self.assertRaisesRegex(ValueError,"METHOD_SELECTION_BELONGS_TO_OTHER_CASE"):
            M.calculate(*fixture)

    def test_wrong_source_quote_fails_closed(self):
        fixture=list(self.fixtures())
        fixture[0][0]["reviewer_evidence_quote"]="fabricated quote"
        with self.assertRaisesRegex(ValueError,"REVIEWER_QUOTE_NOT_FOUND_IN_VERIFIED_ORIGINAL"):
            M.calculate(*fixture)

    def test_changed_priority_candidate_rejected(self):
        fixture=list(self.fixtures())
        fixture[4][0]["passage_sha256"]="0"*64
        with self.assertRaisesRegex(ValueError,"PRIORITY_CANDIDATE_SOURCE_CHANGED"):
            M.calculate(*fixture)

    def test_cannot_treat_unreviewed_candidate_as_human_direct(self):
        fixture=list(self.fixtures())
        fixture[4][:]=[fixture[4][0]]
        result=M.calculate(*fixture)
        judged=result["human_direct_relevance_priority_only"]["UNJUSTIFIED_ABSTENTION:es"]
        self.assertEqual(judged["direct_bm25"],0)
        self.assertEqual(judged["direct_original_plus_e5top1"],0)

    def test_model_abstention_and_relevance_not_conflated(self):
        fixture=list(self.fixtures())
        fixture[1][0].update({"writer_abstained":"false",
                              "claim_faithfulness":"SUPPORTED",
                              "answer_addresses_question":"NO",
                              "abstention_justified":"NOT_APPLICABLE"})
        result=M.calculate(*fixture)
        self.assertEqual(result["category_counts"],{"BAD_ANSWER":1})
        self.assertFalse(result["model_inference_executed"])

if __name__=="__main__":
    unittest.main()
