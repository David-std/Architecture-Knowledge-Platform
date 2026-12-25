"""Synthetic invariants for reviewed S2 Writer answer-quality accounting."""
import csv
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

SOURCE=Path(__file__).with_name("s2_reviewed_writer_precision.py")
spec=importlib.util.spec_from_file_location("s2_reviewed_writer_precision",SOURCE)
M=importlib.util.module_from_spec(spec)
spec.loader.exec_module(M)


def fixture(root:Path):
    original="Verified synthetic source: alpha beta stable."
    digest=hashlib.sha256(original.encode("utf8")).hexdigest()
    passage={"citationId":"SECTION1","originalSourceSha256":digest,
             "originalSourceText":original,"sourceText":original,
             "startUtf16":0,"endUtf16":len(original)}
    visible=[{k:passage[k] for k in (
        "citationId","originalSourceSha256","startUtf16","endUtf16","sourceText")}]
    captured=[];sources=[];claims=[]
    for i in range(215):
        key=f"{i:064x}"
        positive=i<93
        emitted=i<82
        language="es" if i%2 else "en"
        question=f"Relevant synthetic original for question {i}?"
        statement="alpha beta stable" if emitted else ""
        captured.append({"caseSha256":key,"language":language,"question":question,
            "passages":[passage],
            "writer":{"abstained":not emitted,"answerText":statement,
                      "statements":[{"text":statement,"citationId":"SECTION1"}] if emitted else []}})
        label="ANSWERABLE_EXPLICIT" if positive else "NOT_ANSWERABLE"
        sources.append({
            "case_sha256":key,"language":language,"question":question,
            "review_scope":"PRESENTED_ORIGINALS_NOT_ENTIRE_CORPUS",
            "verified_originals":json.dumps({digest:original}),
            "source_answerability":label,
            "reviewer_evidence_quote":"alpha beta stable",
            "independent_reviewer_id":"private-human",
            "reviewed_at_utc":"2026-11-02T10:00:00+00:00"})
        claims.append({"case_sha256":key,"language":language,"question":question,
            "writer_answer":statement,"writer_abstained":str(not emitted).lower(),
            "statement":statement,"citation_id":"SECTION1" if emitted else "",
            "original_source_sha256":digest if emitted else "",
            "start_utf16":"0" if emitted else "",
            "end_utf16":str(len(original)) if emitted else "",
            "verified_source_excerpt":original if emitted else "",
            "verified_source_passages":json.dumps(visible),
            "source_answerability":label,
            "claim_faithfulness":"SUPPORTED" if emitted else "NOT_APPLICABLE",
            "answer_addresses_question":"YES" if emitted else "NOT_APPLICABLE",
            "abstention_justified":"NOT_APPLICABLE" if emitted else ("NO" if positive else "YES"),
            "independent_reviewer_id":"private-human",
            "reviewed_at_utc":"2026-11-02T10:00:00+00:00"})
    captures=root/"capture.jsonl"
    captures.write_text("\n".join(json.dumps(x) for x in captured)+"\n",encoding="utf8")
    def write(name,rows):
        path=root/name
        with path.open("w",newline="",encoding="utf-8-sig") as stream:
            writer=csv.DictWriter(stream,fieldnames=rows[0].keys())
            writer.writeheader();writer.writerows(rows)
        return path
    return captures,write("source.csv",sources),write("claims.csv",claims),sources,claims,write


class ReviewedWriterPrecisionTests(unittest.TestCase):
    def test_wilson_ranges_and_undefined_zero(self):
        self.assertEqual(M.wilson(0,0),None)
        value=M.wilson(82,82)
        self.assertEqual(value["percent"],100)
        self.assertLess(value["wilson95_lower_percent"],100)

    def test_reviewed_capture_scoring_strict_and_private(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            cap,src,cl,s,c,write=fixture(root)
            report=M.validate_and_measure(cap,src,cl,[],root/"aggregate.json")
            m=report["groups"]["all"]
            self.assertEqual((m["captured_questions"],m["source_answerable"],
                              m["emitted_answers"],m["fully_supported_and_addresses_question"]),
                             (215,93,82,82))
            self.assertEqual((m["negative_source_abstentions"],
                              m["unjustified_abstentions_with_presented_source_evidence"]),(122,11))
            self.assertEqual(report["rates"]["all"]["precision_emitted_strict"]["percent"],100)
            self.assertNotIn("alpha beta stable",json.dumps(report))
            with self.assertRaisesRegex(ValueError,"RECEIPT_EXISTS"):
                M.validate_and_measure(cap,src,cl,[],root/"aggregate.json")

    def test_forged_source_quote_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            cap,src,cl,s,c,write=fixture(root)
            s[0]["reviewer_evidence_quote"]="This evidence was never in an original."
            src=write("source.csv",s)
            with self.assertRaisesRegex(ValueError,"SOURCE_REVIEW_QUOTE_NOT_EXACT_ORIGINAL"):
                M.validate_and_measure(cap,src,cl,[],root/"bad.json")
            self.assertFalse((root/"bad.json").exists())

    def test_changed_claim_or_answer_verdict_cannot_be_silent(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            cap,src,cl,s,c,write=fixture(root)
            c[1]["verified_source_excerpt"]="forged"
            cl=write("claims.csv",c)
            with self.assertRaisesRegex(ValueError,"REVIEWED_CLAIM_NOT_FROZEN_CAPTURE"):
                M.validate_and_measure(cap,src,cl,[],root/"bad.json")

    def test_partially_supported_and_off_question_are_not_full_answers(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            cap,src,cl,s,c,write=fixture(root)
            c[0]["claim_faithfulness"]="PARTIALLY_SUPPORTED"
            c[1]["answer_addresses_question"]="NO"
            cl=write("claims.csv",c)
            result=M.validate_and_measure(cap,src,cl,[],root/"result.json")
            self.assertEqual(result["groups"]["all"]["fully_supported_and_addresses_question"],80)
            self.assertEqual(result["groups"]["all"]["claims_partial"],1)
            self.assertEqual(result["groups"]["all"]["claims_do_not_address_question"],1)

if __name__=="__main__":
    unittest.main()
