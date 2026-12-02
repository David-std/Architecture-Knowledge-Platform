"""Synthetic safety and custody tests for offline multilingual SOURCE retrieval."""
import hashlib
import importlib.util
import inspect
import tempfile
import unittest
from pathlib import Path
P=Path(__file__).with_name("s2_multilingual_e5_offline.py")
SPEC=importlib.util.spec_from_file_location("s2e5",P)
M=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)

class MultilingualOfflineTests(unittest.TestCase):
    def test_no_reviewer_fields_in_ranking(self):
        self.assertEqual(list(inspect.signature(M.candidate_ids).parameters),
                         ["record","pool"])
        self.assertEqual(list(inspect.signature(M.LocalE5.embed).parameters),
                         ["self","texts","prefix","batch"])

    def test_unicode_utf16_offsets_precise(self):
        self.assertEqual(M.utf16_offset("😀 Está preparado.",2),3)
        self.assertEqual(M.utf16_offset("😀 Está preparado.",1),2)

    def test_last_window_is_included(self):
        original="q"*1632+" conclusiones de conciliación bancaria"
        digest=hashlib.sha256(original.encode("utf8")).hexdigest()
        choices=M.windows({digest:original})
        self.assertTrue(any(chunk.endswith("conciliación bancaria") for _,_,_,chunk in choices))
        self.assertTrue(all(original[start:end]==chunk for _,start,end,chunk in choices))

    def test_original_checksum_and_span_mismatch_fail_closed(self):
        raw="😀 conciliaciones bancarias"
        key=hashlib.sha256(raw.encode("utf8")).hexdigest()
        case={"caseSha256":"a"*64,"passages":[{
            "originalSourceSha256":key,"originalSourceText":raw,
            "startUtf16":3,"endUtf16":len(raw)+1,
            "sourceText":raw[2:]}]}
        self.assertEqual(M.source_bundle([case])[key],raw)
        case["passages"][0]["originalSourceText"]="tampered"
        with self.assertRaises(ValueError):
            M.source_bundle([case])

    def test_baseline_overlapping_context_is_excluded(self):
        original="conciliación bancaria confirma comprobantes."
        key=hashlib.sha256(original.encode("utf8")).hexdigest()
        original_span={"originalSourceSha256":key,"originalSourceText":original,
                       "startUtf16":0,"endUtf16":len(original),
                       "sourceText":original}
        case={"passages":[original_span]}
        self.assertEqual(M.candidate_ids(case,M.windows({key:original})),[])

    def test_public_weights_are_pinned(self):
        with tempfile.TemporaryDirectory() as path:
            root=Path(path)
            for name in M.MODEL_SHA256:
                (root/name).write_bytes(b"not the pinned model")
            with self.assertRaisesRegex(ValueError,"HASH_MISMATCH"):
                M.verify_public_model_bundle(root)

    def test_stable_content_key_uses_case_and_original_position(self):
        k="a"*64;src="b"*64
        a=M.passage_key(k,src,0,9,"something")
        self.assertEqual(a,M.passage_key(k,src,0,9,"something"))
        self.assertNotEqual(a,M.passage_key(k,src,1,10,"something"))
        self.assertNotEqual(a,M.passage_key("c"*64,src,0,9,"something"))


    def test_synthetic_end_to_end_review_queue_has_no_model_answers_or_prior_labels(self):
        import csv
        import json
        import tempfile
        from unittest.mock import patch
        import numpy as np
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory)
            original=("The bank statement describes reconciliation rules. "+
                      ("Other administrative background. "*50)+
                      "The synthetic source proves the settled balance.")
            source_sha=hashlib.sha256(original.encode("utf8")).hexdigest()
            anchored="The bank statement describes reconciliation rules."
            case_sha="1"*64
            record={"caseSha256":case_sha,"language":"en",
                    "question":"Which source proves the settled balance?",
                    "writer":{"answerText":"DO_NOT_EXPOSE_OLD_MODEL_ANSWER"},
                    "passages":[{"originalSourceSha256":source_sha,
                        "originalSourceText":original,"startUtf16":0,
                        "endUtf16":len(anchored),"sourceText":anchored}]}
            (folder/"capture.jsonl").write_text(json.dumps(record)+"\n",encoding="utf8")
            with (folder/"review.csv").open("w",encoding="utf8",newline="") as target:
                writer=csv.DictWriter(target,fieldnames=[
                     "case_sha256","language","question","source_answerability",
                     "reviewer_evidence_quote","independent_reviewer_id"])
                writer.writeheader()
                writer.writerow({"case_sha256":case_sha,"language":"en",
                    "question":record["question"],"source_answerability":"ANSWERABLE_EXPLICIT",
                    "reviewer_evidence_quote":"synthetic source proves the settled balance",
                    "independent_reviewer_id":"PRIOR_REVIEWER_DO_NOT_SHOW"})
            class FakeModel:
                seen=[]
                def __init__(self,path):pass
                def embed(self,texts,prefix,batch=16):
                    FakeModel.seen.append((prefix,len(texts)))
                    value=np.zeros((len(texts),384),dtype=np.float32)
                    for idx,text in enumerate(texts):
                        value[idx,0]=float("balance" in text)
                        value[idx,1]=1.0
                    return value
            with patch.object(M,"LocalE5",FakeModel):
                report=M.compare(folder/"capture.jsonl",folder/"review.csv",
                    folder/"public-model",folder/"results")
            self.assertEqual(report["capture_cases"],1)
            review=(folder/"results"/"blind-passage-relevance-review.csv").read_text(
                    encoding="utf-8-sig")
            self.assertNotIn("DO_NOT_EXPOSE_OLD_MODEL_ANSWER",review)
            self.assertNotIn("PRIOR_REVIEWER_DO_NOT_SHOW",review)
            with (folder/"results"/"blind-passage-relevance-review.csv").open(
                    encoding="utf-8-sig",newline="") as stream:
                rows=list(csv.DictReader(stream))
            self.assertTrue(rows)
            self.assertTrue(all(not row["relevance_verdict"] and not row["reviewer_id"] for row in rows))
            raw=(folder/"results"/"verified_originals"/(source_sha+".txt")).read_bytes()
            self.assertEqual(raw,original.encode("utf8"))
            self.assertEqual(FakeModel.seen[0][0],"passage: ")
            self.assertEqual(FakeModel.seen[1][0],"query: ")
            import importlib.util
            enrich_path=Path(__file__).with_name("s2_passage_relevance_prepare.py")
            enr_spec=importlib.util.spec_from_file_location("passage_enrichment",enrich_path)
            enrich_mod=importlib.util.module_from_spec(enr_spec)
            enr_spec.loader.exec_module(enrich_mod)
            enrich_mod.enrich(folder/"capture.jsonl",folder/"results"/"verified_originals",
                folder/"results"/"blind-passage-relevance-review.csv",
                folder/"results"/"private-selection-keys.json",
                folder/"results"/"private-method-map.json")
            with (folder/"results"/"blind-passage-relevance-review.csv").open(
                    encoding="utf-8-sig",newline="") as stream:
                complete_rows=list(csv.DictReader(stream))
            self.assertTrue(all(not r["relevance_verdict"] for r in complete_rows))
            self.assertNotIn("bm25_top1",complete_rows[0])
            predictions=json.loads((folder/"results"/"private-method-map.json").read_text())
            self.assertEqual(len(predictions["cases"]),1)
            self.assertIn("lexical_top1",predictions["cases"][0])


if __name__=="__main__":
    unittest.main()
