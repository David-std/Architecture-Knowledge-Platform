"""Synthetic tests of human-only blind SOURCE passage review custody."""
import csv
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

PATH=Path(__file__).with_name("s2_passage_relevance_review.py")
SPEC=importlib.util.spec_from_file_location("private_review",PATH)
M=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)

def make_queue(root):
    original="😀 La conciliación bancaria confirma los movimientos."
    sha=hashlib.sha256(original.encode("utf8")).hexdigest()
    source_dir=root/"sources"
    source_dir.mkdir()
    (source_dir/(sha+".txt")).write_bytes(original.encode("utf8"))
    start_py=2
    end_py=len(original)
    fragment=original[start_py:end_py]
    row={field:"" for field in M.FIELDS}
    row.update({"case_sha256":"c"*64,"language":"es",
                "question":"¿Cómo se confirma la conciliación?",
                "original_sha256":sha,
                "start_utf16":"3",
                "end_utf16":str(len(original.encode("utf-16-le"))//2),
                "passage_sha256":hashlib.sha256(fragment.encode("utf8")).hexdigest(),
                "passage_text":fragment})
    row["candidate_sha256"]=hashlib.sha256((
        row["case_sha256"]+":"+sha+":"+str(start_py)+":"+str(end_py)+":"+
        row["passage_sha256"]).encode("ascii")).hexdigest()
    file=root/"queue.csv"
    with file.open("w",encoding="utf-8-sig",newline="") as stream:
        writer=csv.DictWriter(stream,fieldnames=M.FIELDS);writer.writeheader();writer.writerow(row)
    return file,source_dir,row

class HumanOnlyReviewTests(unittest.TestCase):
    def test_seals_and_validates_without_auto_verdicts(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);file,source,row=make_queue(root)
            manifest=root/"sealed.json"
            result=M.validate(file,source,manifest,create=True)
            self.assertEqual(result["pending"],1)
            self.assertEqual(M.validate(file,source,manifest,create=False)["human_reviewed"],0)
            row["relevance_verdict"]="DIRECT_ANSWER"
            row["supporting_literal_quote"]="conciliación bancaria confirma"
            row["reviewer_id"]="reviewer-private"
            with file.open("w",encoding="utf-8-sig",newline="") as stream:
                writer=csv.DictWriter(stream,fieldnames=M.FIELDS);writer.writeheader();writer.writerow(row)
            self.assertEqual(M.validate(file,source,manifest,create=False)["human_reviewed"],1)

    def test_exact_quote_required_and_immutable_fields_locked(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);file,source,row=make_queue(root)
            manifest=root/"sealed.json"
            M.validate(file,source,manifest,create=True)
            row["relevance_verdict"]="DIRECT_ANSWER"
            row["supporting_literal_quote"]="not a real literal quote"
            row["reviewer_id"]="person"
            with file.open("w",encoding="utf-8-sig",newline="") as stream:
                writer=csv.DictWriter(stream,fieldnames=M.FIELDS);writer.writeheader();writer.writerow(row)
            with self.assertRaisesRegex(ValueError,"LITERAL_QUOTE_REQUIRED"):
                M.validate(file,source,manifest,create=False)
            row["relevance_verdict"]=""
            row["supporting_literal_quote"]=""
            row["reviewer_id"]=""
            row["question"]="CHANGED"
            with file.open("w",encoding="utf-8-sig",newline="") as stream:
                writer=csv.DictWriter(stream,fieldnames=M.FIELDS);writer.writeheader();writer.writerow(row)
            with self.assertRaisesRegex(ValueError,"IMMUTABLE_COLUMNS_CHANGED"):
                M.validate(file,source,manifest,create=False)

    def test_source_file_tampering_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);file,source,row=make_queue(root)
            (source/(row["original_sha256"]+".txt")).write_bytes(b"tampered")
            with self.assertRaisesRegex(ValueError,"SHA_CHANGED"):
                M.validate(file,source,root/"seal.json",create=True)


    def test_priority_48_queue_is_label_blind_and_has_no_auto_verdicts(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            source=root/"reviewed.csv"
            full=root/"all.csv"
            selected=root/"priority.csv"
            rows=[]
            review=[]
            for lang,answerability,n in (("es","ANSWERABLE_EXPLICIT",24),
                                          ("es","NOT_ANSWERABLE",12),
                                          ("en","NOT_ANSWERABLE",12)):
                for i in range(n):
                    case=hashlib.sha256(f"{lang}:{answerability}:{i}".encode()).hexdigest()
                    item={field:"" for field in M.FIELDS}
                    item.update({"case_sha256":case,"language":lang,"question":"Synthetic question",
                                 "candidate_sha256":hashlib.sha256((case+"passage").encode()).hexdigest(),
                                 "original_sha256":"a"*64,"start_utf16":"0","end_utf16":"10",
                                 "passage_sha256":"b"*64,"passage_text":"Synthetic."})
                    rows.append(item)
                    review.append({"case_sha256":case,"language":lang,"source_answerability":answerability})
            with full.open("w",encoding="utf-8-sig",newline="") as f:
                writer=csv.DictWriter(f,fieldnames=M.FIELDS);writer.writeheader();writer.writerows(rows)
            with source.open("w",encoding="utf-8-sig",newline="") as f:
                writer=csv.DictWriter(f,fieldnames=["case_sha256","language","source_answerability"])
                writer.writeheader();writer.writerows(review)
            M.priority(full,source,selected)
            priorities=M.load_rows(selected)
            self.assertEqual(len(priorities),48)
            self.assertTrue(all(not r["relevance_verdict"] and not r["reviewer_id"] for r in priorities))
            self.assertNotIn("source_answerability",priorities[0])

if __name__=="__main__":unittest.main()
