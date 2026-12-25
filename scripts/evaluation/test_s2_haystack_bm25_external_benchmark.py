"""Synthetic contract and provenance tests for the real Haystack BM25 comparison."""
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

FILE=Path(__file__).with_name("s2_haystack_bm25_external_benchmark.py")
SPEC=importlib.util.spec_from_file_location("haystack_s2_eval",FILE)
M=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)

def fixture(root:Path):
    original="alpha beta"
    digest=hashlib.sha256(original.encode("utf8")).hexdigest()
    (root/(digest+".txt")).write_bytes(original.encode("utf8"))
    captures=[];picks=[];source=[];pool=[];old=[];new=[]
    for i in range(215):
        key=f"{i:064x}"
        q=f"Which synthetic beta case {i}?"
        captures.append({"caseSha256":key,"question":q,"language":"es",
             "passages":[{"originalSourceSha256":digest,"originalSourceText":original,
                          "sourceText":"alpha","startUtf16":0,"endUtf16":5}]})
        source.append({"case_sha256":key,"question":q,"language":"es",
                      "source_answerability":"ANSWERABLE_EXPLICIT",
                      "reviewer_evidence_quote":"beta"})
        selected=None
        if i<68:
            body="beta";s=6;e=10
            cid=M.E.passage_key(key,digest,s,e,body)
            selected={"source_sha":digest,"start":s,"end":e,
                      "content":body,"candidate_sha256":cid,
                      "passage_sha256":hashlib.sha256(body.encode()).hexdigest()}
            row={name:"" for name in M.R.FIELDS}
            row.update({"case_sha256":key,"language":"es","question":q,
                       "candidate_sha256":cid,"original_sha256":digest,
                       "start_utf16":str(s),"end_utf16":str(e),
                       "passage_sha256":selected["passage_sha256"],
                       "passage_text":body})
            pool.append(dict(row))
            row["relevance_verdict"]="DIRECT_ANSWER"
            row["supporting_literal_quote"]="beta"
            row["reviewer_id"]="independent-person"
            (old if i<48 else new).append(row)
        picks.append({"case_sha256":key,"selected":selected})
    return captures,picks,source,old,new,pool,digest

class HaystackSourceBenchmarkTests(unittest.TestCase):
    def test_haystack_bm25_real_component_filtered(self):
        from haystack import Document
        from haystack.document_stores.in_memory import InMemoryDocumentStore
        from haystack.components.retrievers.in_memory import InMemoryBM25Retriever
        store=InMemoryDocumentStore()
        store.write_documents([Document(id="a",content="alpha beta",meta={"source_sha":"a"}),
                               Document(id="b",content="alpha gamma",meta={"source_sha":"b"})])
        retrieval=InMemoryBM25Retriever(document_store=store)
        a=retrieval.run(query="alpha beta",top_k=2,
              filters={"field":"meta.source_sha","operator":"in","value":["a"]})
        self.assertEqual([x.id for x in a["documents"]],["a"])

    def test_quote_scoring_only_after_selection_and_unreviewed_not_negative(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            args=fixture(root)
            report,new=M.score_after_selection(*args[:6],root)
            self.assertEqual(report["all"]["cases"],215)
            self.assertEqual(report["all"]["selected"],68)
            self.assertEqual(report["reviewed"]["haystack_candidate_human_judged"],68)
            self.assertEqual(report["reviewed"]["haystack_candidate_direct_known"],68)
            self.assertEqual(new,[])
            # Passage never evaluated by person stays pending, not marked incorrect.
            captures,picks,sources,old,oldnew,pool,digest=args
            key=captures[0]["caseSha256"]
            cid=M.E.passage_key(key,digest,0,5,"alpha")
            picks[0]["selected"]={"source_sha":digest,"start":0,"end":5,
                                "content":"alpha","candidate_sha256":cid,
                                "passage_sha256":hashlib.sha256(b"alpha").hexdigest()}
            report,new=M.score_after_selection(captures,picks,sources,old,oldnew,pool,root)
            self.assertEqual(len(new),1)
            self.assertEqual(new[0]["relevance_verdict"],"")
            self.assertEqual(new[0]["reviewer_id"],"")

    def test_human_source_fields_cannot_be_rewritten(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            args=list(fixture(root))
            args[3][0]["passage_text"]="tampered"
            with self.assertRaisesRegex(ValueError,"REVIEWED_CANDIDATE_IMMUTABLE_FIELDS_CHANGED"):
                M.score_after_selection(*args[:6],root)

    def test_cross_source_candidate_fails_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            args=list(fixture(root))
            args[1][0]["selected"]["source_sha"]="0"*64
            with self.assertRaisesRegex(ValueError,"HAYSTACK_CANDIDATE_OUTSIDE_AUTHORIZED_ORIGINALS"):
                M.score_after_selection(*args[:6],root)

    def test_frozen_capture_drift_rejected_before_indexing(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError,"FROZEN_215_CAPTURE_DRIFT"):
                M.select_only([],Path(directory))

    def test_deterministic_window_id_and_quantile(self):
        self.assertEqual(M.window_id("a"*64,0,9),M.window_id("a"*64,0,9))
        self.assertNotEqual(M.window_id("a"*64,0,9),M.window_id("a"*64,1,9))
        self.assertEqual(M.quantile([10,12,15,23],.95),23)
        self.assertEqual(M.quantile([],.95),0)

if __name__=="__main__":
    unittest.main()
