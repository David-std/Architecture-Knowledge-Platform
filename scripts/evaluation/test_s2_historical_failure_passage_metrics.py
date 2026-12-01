"""Fail-closed equal-context-budget tests for post-human diagnostic metrics."""
import importlib.util
import json
import unittest
from pathlib import Path

F=Path(__file__).with_name("s2_historical_failure_passage_metrics.py")
SPEC=importlib.util.spec_from_file_location("historical_human_metrics",F)
M=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)

def fake_cases():
    rows=[];methods={};failures={}
    for kind,n in (("UNJUSTIFIED_ABSTENTION",6),("BAD_ANSWER",14)):
        for i in range(n):
            key=f"syntheticcase_{kind}_{i}"
            original=f"original_{kind}_{i}"
            extra=f"extra_{kind}_{i}"
            rows.append({"case_sha256":key,"candidate_sha256":original,
                         "language":"es","relevance_verdict":"IRRELEVANT"})
            rows.append({"case_sha256":key,"candidate_sha256":extra,
                         "language":"es","relevance_verdict":"DIRECT_ANSWER" if i%2==0 else "PARTIAL_EVIDENCE"})
            methods[key]={"original_baseline":[original],
                          "lexical_top1":[extra],"bm25_top1":[],
                          "multilingual_e5_top3":[extra]}
            failures[key]=kind
    return rows,methods,failures

class HumanDiagnosticsTests(unittest.TestCase):
    def test_equal_budget_and_no_unreviewed_as_correct(self):
        rows,methods,failures=fake_cases()
        result=M.score(rows,methods,failures)
        self.assertEqual(result["groups"]["all"]["cases"],20)
        self.assertEqual(result["groups"]["all"]["original_has_direct"],0)
        self.assertEqual(result["groups"]["all"]["lexical_has_direct"],10)
        self.assertEqual(result["groups"]["all"]["bm25_has_direct"],0)
        self.assertEqual(result["groups"]["all"]["e5_has_direct_or_partial"],20)
        self.assertTrue(result["not_new_holdout"])
        self.assertFalse(result["release_gate_accepted"])
        self.assertNotIn("syntheticcase_",json.dumps(result))

    def test_unreviewed_verdict_rejected(self):
        rows,methods,failures=fake_cases()
        rows[0]["relevance_verdict"]=""
        with self.assertRaisesRegex(ValueError,"UNREVIEWED_HUMAN_CANDIDATE"):
            M.score(rows,methods,failures)

    def test_cross_case_candidate_cannot_be_used(self):
        rows,methods,failures=fake_cases()
        first=next(iter(methods))
        methods[first]["lexical_top1"]=["candidate-from-unrelated-case"]
        with self.assertRaisesRegex(ValueError,"UNJUDGED_OR_CROSS_CASE_METHOD_CANDIDATE"):
            M.score(rows,methods,failures)

    def test_missing_case_not_silently_dropped(self):
        rows,methods,failures=fake_cases()
        rows[:]=[r for r in rows if r["case_sha256"]!=next(iter(failures))]
        with self.assertRaisesRegex(ValueError,"TARGETED_CASE_OR_METHOD_COVERAGE_DRIFT"):
            M.score(rows,methods,failures)

    def test_excess_e5_candidates_have_no_effect_beyond_first(self):
        rows,methods,failures=fake_cases()
        first=next(iter(methods))
        methods[first]["multilingual_e5_top3"]=[
            methods[first]["original_baseline"][0],
            methods[first]["lexical_top1"][0]]
        result=M.score(rows,methods,failures)
        self.assertEqual(result["groups"]["all"]["e5_has_direct"],9)

if __name__=="__main__":unittest.main()
