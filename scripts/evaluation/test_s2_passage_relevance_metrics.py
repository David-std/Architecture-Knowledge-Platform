"""Refuse to score automated or incomplete human passage review."""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parent
def module(name):
    spec=importlib.util.spec_from_file_location(name,ROOT/(name+".py"))
    value=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value
M=module("s2_passage_relevance_metrics")
TEST=module("test_s2_passage_relevance_review")
LOCK=module("s2_passage_relevance_review")


class HumanMetricsSafety(unittest.TestCase):
    def test_never_scores_pending_human_review(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            queue,sources,row=TEST.make_queue(root)
            manifest=root/"baseline.json"
            LOCK.validate(queue,sources,manifest,create=True)
            methods=root/"methods.json"
            methods.write_text(json.dumps({"cases":[{"case_sha256":row["case_sha256"],
                "original_baseline":[row["candidate_sha256"]],
                "lexical_top1":[],"bm25_top1":[],
                "multilingual_e5_top3":[]}]}))
            with self.assertRaisesRegex(ValueError,"HUMAN_PASSAGE_REVIEW_INCOMPLETE"):
                M.summarize(queue,manifest,sources,methods,root/"report.json")
            self.assertFalse((root/"report.json").exists())

if __name__=="__main__":unittest.main()
