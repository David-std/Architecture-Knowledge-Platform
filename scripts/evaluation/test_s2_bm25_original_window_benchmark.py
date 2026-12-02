"""Synthetic tests of an offline, documented BM25 SOURCE-window proxy."""
import importlib.util
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

SRC=Path(__file__).with_name("s2_bm25_original_window_benchmark.py")
SPEC=importlib.util.spec_from_file_location("bm25_source_proxy",SRC)
assert SPEC and SPEC.loader
S=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(S)

class BM25SourceWindowTest(unittest.TestCase):
    def test_question_term_relevance_beats_long_irrelevant_original(self):
        original={"a":"unrelated lifecycle data "*250,
                  "b":"historical logs "*150+"invoice reconciliation worker validates payment invoices"}
        chosen=S.propose_bm25_window("Which worker validates invoice reconciliation?",original,[])
        self.assertIsNotNone(chosen)
        self.assertEqual(chosen[0],"b")
        self.assertIn("invoice reconciliation worker",chosen[1])

    def test_accented_language_is_searchable(self):
        chosen=S.propose_bm25_window(
            "¿Cómo funciona la conciliación bancaria?",
            {"file":"La conciliación bancaria compara los asientos contables con movimientos."},[])
        self.assertIsNotNone(chosen)
        self.assertIn("conciliación bancaria",chosen[1])

    def test_absent_terms_do_not_fabricate_window(self):
        self.assertIsNone(S.propose_bm25_window("zebra teleportation",
                 {"file":"Invoice reconciliation and compliance procedures."},[]))

    def test_ranking_does_not_take_review_quotes_or_verdicts(self):
        import inspect
        names=inspect.signature(S.propose_bm25_window).parameters
        self.assertEqual(list(names),["question","originals","existing"])
        chosen=S.propose_bm25_window(
            "invoice reconciliation",{"file":"The invoice reconciliation worker manages invoices."},[])
        self.assertIsNotNone(chosen)


    def test_utf16_offsets_and_real_sha_are_verified(self):
        raw = "😀 La conciliación bancaria funciona."
        sha = hashlib.sha256(raw.encode("utf8")).hexdigest()
        start = len("😀 ".encode("utf-16-le")) // 2
        span = "La conciliación bancaria funciona."
        originals, excluded = S.validate_original_windows([{
            "originalSourceSha256":sha, "originalSourceText":raw,
            "startUtf16":start, "endUtf16":start+len(span),
            "sourceText":span,
        }])
        self.assertEqual(originals[sha],raw)
        self.assertEqual(excluded,[(sha,2,len(raw))])
        with self.assertRaisesRegex(ValueError,"SPLIT_ORIGINAL_UTF16_SURROGATE"):
            S.utf16_to_python_index(raw,1)

    def test_only_extra_nonoverlapping_original_window_is_proposed(self):
        first="Invoice reconciliation worker compares records."
        tail=" The settlement audit confirms bank transfers."
        raw=first+" "*1500+tail
        sha=hashlib.sha256(raw.encode("utf8")).hexdigest()
        self.assertIsNotNone(S.propose_bm25_window(
            "settlement audit bank transfers", {sha:raw}, [(sha,0,len(first))]))
        self.assertIsNone(S.propose_bm25_window(
            "invoice reconciliation worker", {sha:first}, [(sha,0,len(first))]))

class BM25AggregateOnlyEvaluationTest(unittest.TestCase):
    def test_reviewer_quote_scores_after_ranking_and_does_not_leak_to_report(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            original=("Unrelated narrative about activities. "*45)+(
                "The invoice reconciliation worker validates payment invoices.")
            quote="invoice reconciliation worker validates payment invoices"
            case="c"*64
            sample={
                "caseSha256":case,
                "question":"Which worker validates invoice reconciliation?",
                "language":"en",
                "passages":[{
                    "sourceText":"Unrelated narrative about activities.",
                    "originalSourceSha256":hashlib.sha256(original.encode("utf8")).hexdigest(),
                    "originalSourceText":original,
                    "startUtf16":0,
                    "endUtf16":len("Unrelated narrative about activities.")
                }]
            }
            (root/"capture.jsonl").write_text(json.dumps(sample)+"\n",encoding="utf8")
            (root/"review.csv").write_text(
                "case_sha256,source_answerability,reviewer_evidence_quote,language,question\n"+
                f"{case},ANSWERABLE_EXPLICIT,{quote},en,Which worker validates invoice reconciliation?\n",encoding="utf8")
            output=root/"report.json"
            S.evaluate(root/"capture.jsonl",root/"review.csv",output)
            report=json.loads(output.read_text(encoding="utf8"))
            self.assertEqual(report["inputAnswerableCases"],1)
            self.assertTrue(report["reviewQuoteUsedOnlyAfterQuestionOnlyRanking"])
            self.assertFalse(report["runtimeEnabled"])
            self.assertNotIn(quote,output.read_text(encoding="utf8"))
            self.assertNotIn(sample["question"],output.read_text(encoding="utf8"))
            with self.assertRaises(ValueError):
                S.evaluate(root/"capture.jsonl",root/"review.csv",output)

if __name__=="__main__":unittest.main()
