"""Synthetic, privacy-preserving tests for equal-budget human passage metrics."""
import csv
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

PATH=Path(__file__).with_name("s2_passage_relevance_paired.py")
SPEC=importlib.util.spec_from_file_location("paired_human",PATH)
M=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)


class PairComparisonTests(unittest.TestCase):
    def test_one_added_passage_and_deduplicated_original_success(self):
        a,b="baseline","extra"
        grades={a:"DIRECT_ANSWER",b:"IRRELEVANT"}
        pair={"original_baseline":[a],
              "lexical_top1":[b],"bm25_top1":[],
              "multilingual_e5_top3":[b]}
        measured=M.wins(pair,grades)
        self.assertTrue(measured["e5"]["direct"])
        self.assertFalse(measured["e5"]["selected_extra_direct"])
        self.assertTrue(measured["lexical"]["direct"])
        grades[a]="IRRELEVANT"
        grades[b]="DIRECT_ANSWER"
        measured=M.wins(pair,grades)
        self.assertFalse(measured["baseline"]["direct"])
        self.assertTrue(measured["e5"]["direct"])
        self.assertTrue(measured["e5"]["selected_extra_direct"])

    def test_rejects_missing_citation_review(self):
        with self.assertRaisesRegex(ValueError,"UNJUDGED_RETRIEVED_PASSAGE"):
            M.wins({"original_baseline":["missing"],
                    "lexical_top1":[],"bm25_top1":[],
                    "multilingual_e5_top3":[]},{})

    def test_frozen_48_case_cohort_and_paired_transition(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            text="Synthetic evidence says reconciliation succeeds."
            sha=hashlib.sha256(text.encode("utf8")).hexdigest()
            sources=root/"verified_originals";sources.mkdir()
            (sources/(sha+".txt")).write_bytes(text.encode("utf8"))
            unreviewed=[]; reviewed=[];source_only=[];methods=[]
            for lang,answerability,num in (
                ("es","ANSWERABLE_EXPLICIT",24),
                ("es","NOT_ANSWERABLE",12),
                ("en","NOT_ANSWERABLE",12),
            ):
                for idx in range(num):
                    case=hashlib.sha256(f"{lang}|{answerability}|{idx}".encode()).hexdigest()
                    question=f"Synthetic question number {idx} {lang} {answerability}"
                    cid=hashlib.sha256((case+":"+sha+":0:"+str(len(text))+":"+sha).encode("ascii")).hexdigest()
                    row={field:"" for field in M.REVIEW.FIELDS}
                    row.update({"case_sha256":case,"language":lang,"question":question,
                        "candidate_sha256":cid,"original_sha256":sha,
                        "start_utf16":"0","end_utf16":str(len(text)),
                        "passage_sha256":sha,"passage_text":text})
                    unreviewed.append(dict(row))
                    row["relevance_verdict"]="DIRECT_ANSWER" if answerability=="ANSWERABLE_EXPLICIT" else "IRRELEVANT"
                    if row["relevance_verdict"]=="DIRECT_ANSWER":
                        row["supporting_literal_quote"]="reconciliation succeeds"
                    row["reviewer_id"]="human-reviewer"
                    reviewed.append(row)
                    source_only.append({"case_sha256":case,"language":lang,
                                        "question":question,"source_answerability":answerability})
                    methods.append({"case_sha256":case,
                        "original_baseline":[],
                        "lexical_top1":[],
                        "bm25_top1":[],
                        "multilingual_e5_top3":[cid]})
            queue=root/"review.csv"
            def write_queue(rows):
                with queue.open("w",newline="",encoding="utf-8-sig") as stream:
                    writer=csv.DictWriter(stream,fieldnames=M.REVIEW.FIELDS)
                    writer.writeheader();writer.writerows(rows)
            write_queue(unreviewed)
            freeze=root/"frozen.json"
            M.REVIEW.validate(queue,sources,freeze,create=True)
            write_queue(reviewed)
            sr=root/"source.csv"
            with sr.open("w",newline="",encoding="utf-8-sig") as stream:
                writer=csv.DictWriter(stream,fieldnames=list(source_only[0]))
                writer.writeheader();writer.writerows(source_only)
            methods_path=root/"methods.json"
            methods_path.write_text(json.dumps({"cases":methods}),encoding="utf8")
            output=root/"metrics.json"
            result=M.compare(queue,freeze,sources,methods_path,sr,output)
            self.assertEqual(result["review_cases"],48)
            pos=result["groups"]["ANSWERABLE_EXPLICIT"]
            neg=result["groups"]["NOT_ANSWERABLE"]
            self.assertEqual((pos["cases"],pos["e5_direct_union"],pos["lexical_direct_union"]),(24,24,0))
            self.assertEqual((neg["cases"],neg["e5_direct_union"]),(24,0))
            self.assertEqual(result["paired_transitions"]["ANSWERABLE_EXPLICIT"]["e5_only_versus_lexical"],24)
            self.assertFalse(result["claim_entailment_or_writer_accuracy_measured"])
            self.assertNotIn(question,output.read_text(encoding="utf8"))
            with self.assertRaisesRegex(ValueError,"ALREADY_EXISTS"):
                M.compare(queue,freeze,sources,methods_path,sr,output)
            methods[0]["multilingual_e5_top3"]=[methods[1]["multilingual_e5_top3"][0]]
            methods_path.write_text(json.dumps({"cases":methods}),encoding="utf8")
            with self.assertRaisesRegex(ValueError,"METHOD_CROSS_CASE_PASSAGE_LEAK"):
                M.compare(queue,freeze,sources,methods_path,sr,root/"bad.json")

if __name__=="__main__":
    unittest.main()
