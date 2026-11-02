"""Synthetic regression tests for the private, method-blind historical-failure queue."""
import importlib.util
import hashlib
import unittest
from pathlib import Path

FILE=Path(__file__).with_name("s2_prepare_failure_passage_review.py")
SPEC=importlib.util.spec_from_file_location("failure_review_prepare",FILE)
M=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)

def fixture():
    source=[];claims=[];whole=[];reviewed=[]
    groups=[("UNJUSTIFIED_ABSTENTION",11),("BAD_ANSWER",18),
            ("GOOD_ANSWER",64),("JUSTIFIED_ABSTENTION",122)]
    for kind,n in groups:
        for i in range(n):
            ident=hashlib.sha256(f"{kind}_{i:03d}".encode()).hexdigest()
            row={"case_sha256":ident,"language":"es",
                 "question":f"Synthetic question {ident}",
                 "source_answerability":"ANSWERABLE_EXPLICIT" if kind not in
                 ("JUSTIFIED_ABSTENTION",) else "NOT_ANSWERABLE"}
            source.append(row)
            claim={"case_sha256":ident,"language":"es",
                   "question":row["question"],
                   "writer_abstained":"true" if "ABSTENTION" in kind else "false",
                   "abstention_justified":"NO" if kind=="UNJUSTIFIED_ABSTENTION" else "YES",
                   "claim_faithfulness":"UNSUPPORTED" if kind=="BAD_ANSWER" else "SUPPORTED",
                   "answer_addresses_question":"YES"}
            claims.append(claim)
            passage={field:"" for field in M.MOD.FIELDS}
            passage.update({"case_sha256":ident,"language":"es",
                            "question":row["question"],
                            "candidate_sha256":f"fake_{ident}",
                            "passage_text":"Synthetic original text",
                            "passage_sha256":"0"*64})
            whole.append(passage)
            if ((kind=="UNJUSTIFIED_ABSTENTION" and i<5) or
                (kind=="BAD_ANSWER" and i<4) or
                (kind=="GOOD_ANSWER" and i<39)):
                reviewed.append({**passage,"relevance_verdict":"DIRECT_ANSWER",
                                 "supporting_literal_quote":"Synthetic",
                                 "reviewer_id":"synthetic_person"})
    return source,claims,whole,reviewed

class FailureQueueTests(unittest.TestCase):
    def test_expected_historical_failure_only_selection_and_unfilled_verdicts(self):
        source,claims,whole,reviewed=fixture()
        cases,private=M.select(source,claims,whole,reviewed)
        self.assertEqual((private["selected_cases"],len(cases)),(20,20))
        self.assertEqual(private["source_criterion_counts"],
                         {"BAD_ANSWER":14,"UNJUSTIFIED_ABSTENTION":6})
        self.assertEqual(private["previously_judged_priority_excluded"],9)
        self.assertTrue(all(not r["relevance_verdict"] for r in cases))
        self.assertNotIn("UNJUSTIFIED_ABSTENTION",str(cases))
        self.assertFalse(private["production_admission"])

    def test_previously_judged_passages_cannot_be_silent_inputs(self):
        source,claims,whole,reviewed=fixture()
        whole[1]["relevance_verdict"]="DIRECT_ANSWER"
        with self.assertRaisesRegex(ValueError,"ORIGINAL_BLIND_POOL_ALREADY_MODIFIED"):
            M.select(source,claims,whole,reviewed)

    def test_question_drift_from_review_fails_closed(self):
        source,claims,whole,reviewed=fixture()
        claims[0]["question"]="Different question."
        with self.assertRaisesRegex(ValueError,"SOURCE_CLAIM_QUESTION_DRIFT"):
            M.select(source,claims,whole,reviewed)

    def test_no_automatically_recoded_failed_answers(self):
        source,claims,whole,reviewed=fixture()
        claims[11]["claim_faithfulness"]="SUPPORTED"
        with self.assertRaisesRegex(ValueError,"FROZEN_FAILURE_CATEGORY_COUNTS_CHANGED"):
            M.select(source,claims,whole,reviewed)

    def test_no_cross_case_candidate_substitution(self):
        source,claims,whole,reviewed=fixture()
        whole[10]["question"]="not the corresponding source question"
        with self.assertRaisesRegex(ValueError,"CANDIDATE_QUESTION_SOURCE_DRIFT"):
            M.select(source,claims,whole,reviewed)

if __name__=="__main__":unittest.main()
