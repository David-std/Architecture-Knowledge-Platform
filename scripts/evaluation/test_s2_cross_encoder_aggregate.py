"""Synthetic checks of disjoint source-reranker cohort aggregation."""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

p=Path(__file__).with_name("s2_cross_encoder_aggregate.py")
s=importlib.util.spec_from_file_location("agg",p)
module=importlib.util.module_from_spec(s)
s.loader.exec_module(module)

def lane(n):
    return {"cases":n,"baseline":n-2,"first_stage_top1":n-1,
            "stage1_oracle_top12":n,"cross_encoder_top1":n-1,
            "cross_encoder_new_quote_hits":1,"cross_encoder_measured":n,
            "candidate_pairs":n*4,"no_candidates":0}

def arm(name,n):
    en=lane(n//2);es=lane(n-n//2)
    allmetrics={key:en[key]+es[key] for key in en}
    return {"split":name,"model":"local-pinned-reranker",
            "modelRevision":"pinned-40-hex","candidateLimit":12,
            "schema":"v1","cases":n,"sameOriginalUtf16Custody":True,
            "quotesUsedForRanking":False,"answersGenerated":False,
            "seconds":3.0,"groups":{"all":allmetrics,"en":en,"es":es}}

class SourceRerankAggregateTest(unittest.TestCase):
    def test_disjoint_arms_checked_before_receipt(self):
        with tempfile.TemporaryDirectory() as root:
            directory=Path(root)
            a=directory/"dev.json";b=directory/"holdout.json";out=directory/"receipt.json"
            a.write_text(json.dumps(arm("development",71)))
            b.write_text(json.dumps(arm("holdout",22)))
            result=module.join(a,b,out)
            self.assertEqual(result["groups"]["all"]["cases"],93)
            self.assertEqual(result["groups"]["all"]["cross_encoder_measured"],93)
            self.assertFalse(result["semanticEntailmentMeasured"])
            with self.assertRaisesRegex(ValueError,"RECEIPT_EXISTS"):
                module.join(a,b,out)

    def test_rejects_wrong_split(self):
        with tempfile.TemporaryDirectory() as root:
            directory=Path(root)
            a=directory/"dev.json";b=directory/"holdout.json"
            a.write_text(json.dumps(arm("development",71)))
            b.write_text(json.dumps(arm("development",22)))
            with self.assertRaisesRegex(ValueError,"NOT_DISJOINT"):
                module.join(a,b,directory/"out.json")

if __name__=="__main__":
    unittest.main()
