"""Synthetic offline tests for fixed-query candidate union and custody."""
import importlib.util
import inspect
import unittest
from pathlib import Path

path=Path(__file__).with_name("s2_cross_encoder_rerank_offline.py")
spec=importlib.util.spec_from_file_location("s2_cross_encoder_offline",path)
assert spec and spec.loader
mod=importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class Stage1CandidateTests(unittest.TestCase):
    def test_no_reviewer_input_possible(self):
        self.assertEqual(list(inspect.signature(mod.stage1_windows).parameters),
                         ["question","originals","exclusions"])
    def test_english_original_exact_and_no_private_answers(self):
        originals={"a":"x"*1300+" invoice settlement reconciles bank entries "+ "z"*900}
        candidate=mod.stage1_windows("Which invoice settlement reconciles bank entries?",
                                      originals,[])
        self.assertGreaterEqual(len(candidate),1)
        self.assertTrue(all(originals[sha][start:start+len(text)]==text
                            for sha,start,text in candidate))
        self.assertTrue(any("invoice settlement" in text for _,_,text in candidate))
    def test_span_exclusions_and_span_limits(self):
        original="The monthly reconciliation worker completes settlement."
        candidates=mod.stage1_windows("Which reconciliation worker settlement?",
                                       {"a":original},[("a",0,len(original))])
        self.assertEqual(candidates,[])
        self.assertEqual(mod.stage1_windows("This that what?",{"a":original},[]),[])
    def test_multilingual_accent_normalization(self):
        original="La conciliación bancaria compara los movimientos de caja."
        candidate=mod.stage1_windows("¿Cómo se realiza la conciliación bancaria?",
                                       {"hash":original},[])
        self.assertTrue(candidate)
        self.assertIn("conciliación bancaria",candidate[0][2])
    def test_candidate_budget(self):
        original=("invoice settlement evidence and reconciliation policy "+
                  "unrelated table rows ")*300
        result=mod.stage1_windows("invoice settlement evidence reconciliation",
                                  {"sha":original},[])
        self.assertLessEqual(len(result),mod.TOP_K)


    def test_no_candidate_is_counted_as_unchanged_baseline(self):
        import csv
        import hashlib
        import json
        import tempfile
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as location:
            base=Path(location)
            original="A verified invoice reconciliation worker."
            digest=hashlib.sha256(original.encode("utf8")).hexdigest()
            quoted="invoice reconciliation worker"
            case="1"*64
            capture={"caseSha256":case,"question":"What does this mean?",
                     "language":"en","passages":[{"originalSourceSha256":digest,
                     "originalSourceText":original,"sourceText":original,
                     "startUtf16":0,"endUtf16":len(original)}]}
            (base/"cap.jsonl").write_text(json.dumps(capture)+"\n",encoding="utf8")
            with (base/"review.csv").open("w",newline="",encoding="utf8") as stream:
                writer=csv.DictWriter(stream,fieldnames=[
                    "source_answerability","case_sha256","question","language",
                    "reviewer_evidence_quote"])
                writer.writeheader()
                writer.writerow({"source_answerability":"ANSWERABLE_EXPLICIT",
                    "case_sha256":case,"question":"What does this mean?",
                    "language":"en","reviewer_evidence_quote":quoted})
            class NoModelNeeded:
                def __init__(self,path):
                    pass
                def scores(self,q,inputs):
                    raise AssertionError("No pairs means the ranker must not run")
            with patch.object(mod,"LocalCrossEncoder",NoModelNeeded):
                report=mod.benchmark(base/"cap.jsonl",base/"review.csv",
                                     base/"output.json",base/"model","all")
            metrics=report["groups"]["all"]
            self.assertEqual(metrics["baseline"],1)
            self.assertEqual(metrics["no_candidates"],1)
            self.assertEqual(metrics["cross_encoder_top1"],1)
            self.assertEqual(metrics["cross_encoder_measured"],1)
            self.assertEqual(metrics["cross_encoder_new_quote_hits"],0)
            self.assertNotIn(quoted,(base/"output.json").read_text())


    def test_rejects_unpinned_public_model_bundle(self):
        import tempfile
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            for filename in mod.MODEL_SHA256:
                (root/filename).write_bytes(b"tampered public model")
            with self.assertRaisesRegex(ValueError,"PINNED_PUBLIC_RERANKER_BUNDLE_HASH_MISMATCH"):
                mod.verify_public_model_bundle(root)

if __name__=="__main__":
    unittest.main()
