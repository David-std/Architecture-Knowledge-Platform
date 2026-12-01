"""Privacy-safe synthetic tests for 29-case frozen human passage comparison."""
import importlib.util
import json
import unittest
from pathlib import Path

PATH=Path(__file__).with_name("s2_combined_human_failure_comparison.py")
SPEC=importlib.util.spec_from_file_location("s2_29",PATH)
M=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)

def synthetic():
    sources=[];claims=[];allrows=[];old=[];new=[];methods=[]
    for label,n in (("UNJUSTIFIED_ABSTENTION",11),("BAD_ANSWER",18)):
        for i in range(n):
            key=f"case_{label}_{i}"
            question=f"What is the synthetic answer for {key}?"
            sources.append({"case_sha256":key,"language":"es",
                "question":question,"source_answerability":"ANSWERABLE_EXPLICIT"})
            claims.append({"case_sha256":key,"language":"es",
                "question":question,"source_answerability":"ANSWERABLE_EXPLICIT",
                "writer_abstained":"true" if label=="UNJUSTIFIED_ABSTENTION" else "false",
                "abstention_justified":"NO" if label=="UNJUSTIFIED_ABSTENTION" else "NOT_APPLICABLE",
                "claim_faithfulness":"NOT_APPLICABLE" if label=="UNJUSTIFIED_ABSTENTION" else "UNSUPPORTED",
                "answer_addresses_question":"NOT_APPLICABLE" if label=="UNJUSTIFIED_ABSTENTION" else "NO"})
            base=f"{key}:baseline";lex=f"{key}:lex";bm=f"{key}:bm";dense=f"{key}:dense"
            methods.append({"case_sha256":key,
                "original_baseline":[base],"lexical_top1":[lex],
                "bm25_top1":[bm],"multilingual_e5_top3":[dense]})
            is_old=(label=="UNJUSTIFIED_ABSTENTION" and i<5 or
                    label=="BAD_ANSWER" and i<4)
            for cid,verdict in ((base,"IRRELEVANT"),(lex,"DIRECT_ANSWER"),
                                (bm,"RELATED_NOT_ANSWER"),(dense,"DIRECT_ANSWER" if i%2==0 else "PARTIAL_EVIDENCE")):
                row={field:"" for field in M.REVIEW.FIELDS}
                row.update({"case_sha256":key,"candidate_sha256":cid,
                    "language":"es","question":question,
                    "source_sha256":"f"*64 if "source_sha256" in row else "",
                    "original_sha256":"f"*64,
                    "passage_sha256":"e"*64,"passage_text":"Synthetic passage.",
                    "start_utf16":"0","end_utf16":"18"})
                allrows.append(dict(row))
                row["relevance_verdict"]=verdict
                row["reviewer_id"]="human-synthetic"
                if verdict in ("DIRECT_ANSWER","PARTIAL_EVIDENCE"):
                    row["supporting_literal_quote"]="Synthetic passage"
                (old if is_old else new).append(row)
    return sources,claims,old,new,allrows,methods

class AllFailureComparisonTests(unittest.TestCase):
    def test_join_29_cases_and_avoid_answers_or_identifiers_in_report(self):
        sources,claims,old,new,allrows,methods=synthetic()
        failures=M.get_failure_map(sources,claims)
        out=M.compare(sources,old,new,allrows,methods,failures)
        self.assertEqual((out["failure_cases"],out["previously_reviewed_failure_cases"],
                          out["newly_reviewed_failure_cases"]),(29,9,20))
        self.assertEqual(out["groups"]["all"]["original_direct"],0)
        self.assertEqual(out["groups"]["all"]["lexical_direct"],29)
        self.assertEqual(out["groups"]["all"]["bm25_direct"],0)
        self.assertEqual(out["groups"]["all"]["e5_direct_or_partial"],29)
        self.assertNotIn("Synthetic passage",json.dumps(out))
        self.assertNotIn("case_",json.dumps(out))
        self.assertFalse(out["model_answer_accuracy_measured"])
        self.assertFalse(out["production_admission"])

    def test_cross_case_passage_not_counted_as_evidence(self):
        sources,claims,old,new,allrows,methods=synthetic()
        methods[0]["e5_fake"]=["candidate"]
        methods[0]["multilingual_e5_top3"]=[methods[1]["multilingual_e5_top3"][0]]
        with self.assertRaisesRegex(ValueError,"MISSING_JUDGEMENT_OR_CROSS_CASE_PASSAGE"):
            M.compare(sources,old,new,allrows,methods,M.get_failure_map(sources,claims))

    def test_missing_verdict_fails_closed(self):
        sources,claims,old,new,allrows,methods=synthetic()
        new[0]["relevance_verdict"]=""
        with self.assertRaisesRegex(ValueError,"HUMAN_PASSAGE_VERDICT_PENDING"):
            M.compare(sources,old,new,allrows,methods,M.get_failure_map(sources,claims))

    def test_immutable_passage_tamper_fails_closed(self):
        sources,claims,old,new,allrows,methods=synthetic()
        old[0]["passage_text"]="Forged!"
        with self.assertRaisesRegex(ValueError,"IMMUTABLE_PASSAGE_CANDIDATE_CHANGED"):
            M.compare(sources,old,new,allrows,methods,M.get_failure_map(sources,claims))

    def test_unreviewed_failure_case_is_rejected(self):
        sources,claims,old,new,allrows,methods=synthetic()
        key=new[0]["case_sha256"]
        new[:]=[r for r in new if r["case_sha256"]!=key]
        with self.assertRaisesRegex(ValueError,"TWENTY_NINE_FAILURE_CASES_NOT_COVERED"):
            M.compare(sources,old,new,allrows,methods,M.get_failure_map(sources,claims))

    def test_historic_case_count_drift_rejected(self):
        sources,claims,old,new,allrows,methods=synthetic()
        claims.pop()
        with self.assertRaisesRegex(ValueError,"CLAIM_AND_SOURCE_CASE_SET_MISMATCH"):
            M.get_failure_map(sources,claims)

    def test_partial_evidence_never_becomes_direct(self):
        sources,claims,old,new,allrows,methods=synthetic()
        out=M.compare(sources,old,new,allrows,methods,M.get_failure_map(sources,claims))
        self.assertLess(out["groups"]["all"]["e5_direct"],out["groups"]["all"]["e5_direct_or_partial"])

if __name__=="__main__":unittest.main()
