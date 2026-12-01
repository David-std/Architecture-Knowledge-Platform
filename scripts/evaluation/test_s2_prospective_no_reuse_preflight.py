"""Synthetic, reproducible novelty checks for S2 external holdout preflight."""
from __future__ import annotations
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

SRC=Path(__file__).with_name("s2_prospective_no_reuse_preflight.py")
spec=importlib.util.spec_from_file_location("prospective_no_reuse",SRC)
G=importlib.util.module_from_spec(spec)
spec.loader.exec_module(G)


def source_manifest(family_prefix:str,root:Path):
    families=[]
    for k in range(2):
        name=f"{family_prefix}-family-{k}"
        source=f"New authorized original {family_prefix} source {k}; synthetic fixture only.\n"
        data=source.encode("utf8")
        path=f"original-{k}.txt"
        (root/path).write_bytes(data)
        blob=hashlib.sha1(b"blob "+str(len(data)).encode()+b"\0"+data).hexdigest()
        families.append({"publisherFamily":name,
            "repository":f"https://example.invalid/{family_prefix}/repo-{k}",
            "commitSha":"a"*40,
            "files":[{"relativePath":path,"localRelativePath":path,
                      "sourceSha256":G.digest(data),"bytes":len(data),
                      "upstreamGitBlobSha1":blob,"upstreamCommitSha":"a"*40}]})
    return {"schemaVersion":"akp.s2.external-public-source-candidates.v1",
            "status":"IMPLEMENTER_SELECTED_SOURCE_CANDIDATES_NOT_INDEPENDENT_HOLDOUT",
            "families":families}


def case_manifest(sources:dict,prefix:str,source_bytes:bytes):
    cases=[]
    for n in range(8):
        lang="es" if n%2 else "en"
        question=f"What evidence covers {prefix} original question number {n}?"
        cases.append({"questionKeySha256":G.digest((lang+"\0"+question).encode()),
                      "language":lang,"question":question,
                      "sourceFamily":sources["families"][n%2]["publisherFamily"],
                      "relativePath":f"original-{n%2}.txt",
                      "proposedDisposition":"NOT_SUPPORTED",
                      "proposedAnswer":"","proposedQuotes":[]})
    return {"schemaVersion":"akp.s2.owner-case-proposals.v1",
            "candidateManifestSha256":G.digest(source_bytes),
            "custodianMode":"OWNER_CONTROLLED",
            "questionsCreatedBeforeModelExecution":True,
            "writerOutputsInspectedBeforeFreeze":False,
            "cases":cases}


def fixtures(root:Path):
    old=root/"old";new=root/"new"
    old.mkdir();new.mkdir()
    previous=source_manifest("historic",old)
    old_source=json.dumps(previous).encode()
    older=case_manifest(previous,"historic",old_source)
    fresh=source_manifest("fresh",new)
    fresh_data=json.dumps(fresh).encode()
    new_cases=case_manifest(fresh,"fresh",fresh_data)
    capture={"caseSha256":"f"*64,"language":"es",
             "question":older["cases"][1]["question"],
             "passages":[{"originalSourceSha256":previous["families"][0]["files"][0]["sourceSha256"],
                          "originalSourceText":(old/"original-0.txt").read_text(encoding="utf8")}]}
    captured=root/"capture.jsonl"
    captured.write_text(json.dumps(capture)+"\n",encoding="utf8")
    return old,new,previous,older,fresh,new_cases,fresh_data,captured


class ProspectiveNoReuseTests(unittest.TestCase):
    def test_distinct_sources_and_questions_pass_without_gold_or_answers(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            old,new,prior,prior_cases,fresh,cases,raw,capture=fixtures(root)
            historical=G.baseline(prior,prior_cases,capture)
            report=G.prospective_gate(historical,fresh,cases,new,raw)
            self.assertEqual(report["new_questions"],8)
            self.assertEqual(report["new_originals"],2)
            self.assertEqual(report["historic_owner_cases"],8)
            self.assertFalse(report["writer_inference_executed"])
            self.assertFalse(report["production_gate_accepted"])
            self.assertNotIn(cases["cases"][0]["question"],json.dumps(report))

    def test_historical_sources_cannot_be_passed_as_fresh(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);old,new,prior,older,fresh,cases,raw,capture=fixtures(root)
            historical=G.baseline(prior,older,capture)
            with self.assertRaisesRegex(ValueError,"REUSED_DEVELOPMENT_SOURCE"):
                G.prospective_gate(historical,prior,older,old,json.dumps(prior).encode())

    def test_exact_and_near_duplicate_question_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);old,new,prior,older,fresh,cases,raw,capture=fixtures(root)
            historical=G.baseline(prior,older,capture)
            for question in (older["cases"][0]["question"],
                             older["cases"][0]["question"].upper()+"    ",
                             older["cases"][0]["question"].replace("number 0","number 0!")):
                modified=json.loads(json.dumps(cases))
                modified["cases"][0]["question"]=question
                modified["cases"][0]["questionKeySha256"]=G.digest(
                     (modified["cases"][0]["language"]+"\0"+question).encode())
                with self.assertRaisesRegex(ValueError,"REUSED_DEVELOPMENT_QUESTION|NEAR_DUPLICATE_DEVELOPMENT_QUESTION"):
                    G.prospective_gate(historical,fresh,modified,new,raw)

    def test_changed_original_or_manifest_pin_fails_closed(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);old,new,prior,older,fresh,cases,raw,capture=fixtures(root)
            historical=G.baseline(prior,older,capture)
            (new/"original-0.txt").write_bytes(b"mutated original")
            with self.assertRaisesRegex(ValueError,"NEW_SOURCE_SHA_OR_BYTES_MISMATCH"):
                G.prospective_gate(historical,fresh,cases,new,raw)
            pin=root/"bad.pin";manifest=root/"manifest.json"
            manifest.write_bytes(raw);pin.write_text("a"*64)
            with self.assertRaisesRegex(ValueError,"UNVERIFIED_MANIFEST_PRECOMMIT"):
                G.check_pin(manifest,pin)

    def test_source_reuse_by_alias_and_question_hash_tamper_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);old,new,prior,older,fresh,cases,raw,capture=fixtures(root)
            historical=G.baseline(prior,older,capture)
            changed=json.loads(json.dumps(fresh))
            changed["families"][0]["repository"]=prior["families"][0]["repository"]
            with self.assertRaisesRegex(ValueError,"REUSED_DEVELOPMENT_SOURCE"):
                G.prospective_gate(historical,changed,cases,new,raw)
            cases["cases"][0]["questionKeySha256"]="0"*64
            with self.assertRaisesRegex(ValueError,"PROSPECTIVE_QUESTION_SHA256_INVALID"):
                G.prospective_gate(historical,fresh,cases,new,raw)

    def test_original_repackaged_with_windows_line_endings_not_fresh(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            old,new,prior,older,fresh,cases,raw,capture=fixtures(root)
            historical=G.baseline(prior,older,capture)
            original=(old/"original-0.txt").read_bytes()
            repackaged=original.replace(b"\n",b"\r\n")
            (new/"original-0.txt").write_bytes(repackaged)
            changed=json.loads(json.dumps(fresh))
            row=changed["families"][0]["files"][0]
            row["sourceSha256"]=G.digest(repackaged)
            row["bytes"]=len(repackaged)
            row["upstreamGitBlobSha1"]=hashlib.sha1(
                b"blob "+str(len(repackaged)).encode()+b"\0"+repackaged
            ).hexdigest()
            raw_new=json.dumps(changed).encode()
            cases["candidateManifestSha256"]=G.digest(raw_new)
            with self.assertRaisesRegex(ValueError,
                                        "REUSED_DEVELOPMENT_SOURCE_WITH_NORMALIZED_BYTES"):
                G.prospective_gate(historical,changed,cases,new,raw_new)

    def test_end_to_end_pinned_cli_writes_aggregate_only_once(self):
        import sys
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            old,new,prior,prior_cases,fresh,cases,source_bytes,capture=fixtures(root)
            old_source=old/"candidate-source-manifest.json"
            old_cases=old/"owner-case-proposals.json"
            new_source=new/"candidate-source-manifest.json"
            new_cases=new/"owner-case-proposals.json"
            for name,raw in ((old_source,json.dumps(prior).encode("utf8")),
                             (old_cases,json.dumps(prior_cases).encode("utf8")),
                             (new_source,source_bytes),
                             (new_cases,json.dumps(cases).encode("utf8"))):
                name.write_bytes(raw)
                name.with_suffix(".sha256").write_text(G.digest(raw))
            # The CLI uses the fixed filenames for new source pins.
            (new/"candidate-source-manifest.sha256").write_text(G.digest(source_bytes))
            result=root/"receipt.json"
            argv=["s2-preflight",
                  "--prior-source-manifest",str(old_source),
                  "--prior-source-pin",str(old_source.with_suffix(".sha256")),
                  "--prior-case-manifest",str(old_cases),
                  "--prior-case-pin",str(old_cases.with_suffix(".sha256")),
                  "--prior-capture",str(capture),
                  "--new-dir",str(new),
                  "--new-cases",str(new_cases),
                  "--new-case-pin",str(new_cases.with_suffix(".sha256")),
                  "--out",str(result)]
            with patch.object(sys,"argv",argv):
                G.main()
                with self.assertRaisesRegex(ValueError,"RECEIPT_ALREADY_EXISTS"):
                    G.main()
            receipt=json.loads(result.read_text(encoding="utf8"))
            self.assertEqual(receipt["new_questions"],8)
            self.assertFalse(receipt["production_gate_accepted"])
            self.assertNotIn(cases["cases"][0]["question"],result.read_text(encoding="utf8"))


if __name__=="__main__":
    unittest.main()
