#!/usr/bin/env python3
"""Source-and-question disjointness gate BEFORE owner-controlled S2 holdout freeze.

Does not create questions, labels, gold, answers, or reviewer attestations.
Checks an authorized prospective source manifest plus precommitted questions
against the entire 240-case development proposal and the 215 private captures.
Complements (does NOT replace) s2-prepare-owner-holdout.ts and the separately
signed s2-verify-external-holdout-freeze.ts.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import re
import unicodedata
from pathlib import Path


def digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def check_pin(file: Path, pin_file: Path) -> bytes:
    if file.stat().st_size>12_000_000:
        raise ValueError("MANIFEST_EXCEEDS_PRIVATE_PREFLIGHT_LIMIT")
    raw=file.read_bytes()
    pin=pin_file.read_text(encoding="ascii").strip()
    if not re.fullmatch(r"[0-9a-f]{64}",pin) or digest(raw)!=pin:
        raise ValueError("UNVERIFIED_MANIFEST_PRECOMMIT")
    return raw


def normalized_source_digest(raw: bytes) -> str:
    """Catch the same UTF-8 original repackaged with line-ending variations."""
    try:
        value=raw.decode("utf8")
    except UnicodeDecodeError as exc:
        raise ValueError("ORIGINAL_NOT_UTF8") from exc
    value=unicodedata.normalize("NFC",value).replace("\r\n","\n").replace("\r","\n")
    value="\n".join(line.rstrip() for line in value.split("\n")).strip()
    return digest(value.encode("utf8"))


def canonical_question(language: str, question: str) -> str:
    if language not in ("en","es") or not isinstance(question,str):
        raise ValueError("INVALID_LANGUAGE_OR_QUESTION")
    normalized=unicodedata.normalize("NFKC",question).casefold()
    normalized=" ".join(normalized.split())
    if not 8<=len(normalized)<=8000:
        raise ValueError("INVALID_QUESTION_LENGTH")
    return language+":"+normalized


def shingles(value: str) -> set[str]:
    return {value[i:i+5] for i in range(max(0,len(value)-4))}


def near_duplicate(a: str,b: str) -> bool:
    if a.split(":",1)[0] != b.split(":",1)[0]:
        return False
    first,second=shingles(a),shingles(b)
    if not first or not second:
        return False
    return len(first & second)/len(first|second) >= .86


def sources(manifest: dict) -> tuple[set[str],set[str],set[str],dict[tuple[str,str],dict]]:
    families=set()
    repos=set()
    originals=set()
    files={}
    if manifest.get("schemaVersion")!="akp.s2.external-public-source-candidates.v1":
        raise ValueError("SOURCE_MANIFEST_SCHEMA_NOT_FROZEN")
    if not isinstance(manifest.get("families"),list) or len(manifest["families"])<2:
        raise ValueError("NEED_MULTIPLE_ORIGINAL_SOURCE_FAMILIES")
    for family in manifest["families"]:
        publisher=family["publisherFamily"].strip().casefold()
        repository=family["repository"].strip().casefold().rstrip("/")
        if not publisher or not repository or publisher in families or repository in repos:
            raise ValueError("DUPLICATED_OR_INVALID_SOURCE_FAMILY")
        families.add(publisher)
        repos.add(repository)
        for row in family["files"]:
            value=row["sourceSha256"]
            relative=row["relativePath"]
            if not re.fullmatch(r"[0-9a-f]{64}",value):
                raise ValueError("INVALID_ORIGINAL_SHA256")
            key=(publisher,relative)
            if key in files:
                raise ValueError("DUPLICATED_PUBLISHER_SOURCE_PATH")
            files[key]=row
            originals.add(value)
    return families,repos,originals,files


def questions(case_manifest:dict)->set[str]:
    if case_manifest.get("schemaVersion")!="akp.s2.owner-case-proposals.v1":
        raise ValueError("CASE_MANIFEST_SCHEMA_NOT_FROZEN")
    cases=case_manifest.get("cases")
    if not isinstance(cases,list) or not 8<=len(cases)<=500:
        raise ValueError("INVALID_PRECOMMITTED_COHORT_SIZE")
    seen=set()
    for case in cases:
        key=canonical_question(case["language"],case["question"])
        if key in seen:
            raise ValueError("DUPLICATE_PROSPECTIVE_QUESTION")
        if digest((case["language"]+"\0"+case["question"]).encode("utf8"))!=case["questionKeySha256"]:
            raise ValueError("PROSPECTIVE_QUESTION_SHA256_INVALID")
        seen.add(key)
    return seen


def baseline(old_sources:dict,old_cases:dict,capture_path:Path)->dict:
    family,repos,sha,files=sources(old_sources)
    q=questions(old_cases)
    seen_capture=set()
    seen_captured_originals=set()
    normalized_originals=set()
    with capture_path.open(encoding="utf8") as stream:
        for line in stream:
            if not line.strip():
                continue
            captured=json.loads(line)
            case_id=captured["caseSha256"]
            if case_id in seen_capture:
                raise ValueError("DUPLICATED_HISTORICAL_CAPTURE")
            seen_capture.add(case_id)
            q.add(canonical_question(captured["language"],captured["question"]))
            for passage in captured["passages"]:
                orig_sha=passage["originalSourceSha256"]
                if digest(passage["originalSourceText"].encode("utf8"))!=orig_sha:
                    raise ValueError("HISTORICAL_CAPTURE_ORIGINAL_CUSTODY_MISMATCH")
                seen_captured_originals.add(orig_sha)
                normalized_originals.add(normalized_source_digest(
                    passage["originalSourceText"].encode("utf8")))
    if not seen_captured_originals <= sha:
        raise ValueError("HISTORICAL_CAPTURE_OUTSIDE_OWNER_SOURCE_MANIFEST")
    return {"publishers":family,"repositories":repos,
            "original_sha":sha,"normalized_original_sha":normalized_originals,
            "question_signatures":q,
            "old_case_count":len(old_cases["cases"]),
            "captured_case_count":len(seen_capture),
            "old_original_count":len(sha)}


def verify_candidate_files(source_dir:Path,manifest:dict)->set[str]:
    count=0
    canonical=set()
    for family in manifest["families"]:
        for row in family["files"]:
            relative=row["localRelativePath"]
            if (not isinstance(relative,str) or
                "\\" in relative or relative.startswith("/") or
                any(part in ("", ".", "..") for part in relative.split("/"))):
                raise ValueError("UNSAFE_ORIGINAL_RELATIVE_PATH")
            path=source_dir.joinpath(*relative.split("/")).resolve()
            if not path.is_relative_to(source_dir.resolve()):
                raise ValueError("PROSPECTIVE_SOURCE_ESCAPES_DIRECTORY")
            if path.stat().st_size>8_000_000:
                raise ValueError("ORIGINAL_EXCEEDS_PRIVATE_PREFLIGHT_LIMIT")
            data=path.read_bytes()
            if len(data)!=row["bytes"] or digest(data)!=row["sourceSha256"]:
                raise ValueError("NEW_SOURCE_SHA_OR_BYTES_MISMATCH")
            blob=hashlib.sha1(b"blob "+str(len(data)).encode("ascii")+b"\0"+data).hexdigest()
            if blob!=row["upstreamGitBlobSha1"]:
                raise ValueError("NEW_SOURCE_UPSTREAM_BLOB_MISMATCH")
            canonical.add(normalized_source_digest(data))
            count+=1
    if count<2:
        raise ValueError("NOT_ENOUGH_SOURCE_FILES")
    return canonical


def prospective_gate(prior:dict,prospective_sources:dict,prospective_cases:dict,
                     source_dir:Path,source_manifest_raw:bytes)->dict:
    new_fam,new_repos,new_sha,known_files=sources(prospective_sources)
    if (new_fam & prior["publishers"] or new_repos & prior["repositories"] or
        new_sha & prior["original_sha"]):
        raise ValueError("REUSED_DEVELOPMENT_SOURCE_FAMILY_REPOSITORY_OR_BYTES")
    if prospective_cases.get("candidateManifestSha256")!=digest(source_manifest_raw):
        raise ValueError("PROSPECTIVE_CASES_POINT_TO_DIFFERENT_SOURCES")
    if (prospective_cases.get("questionsCreatedBeforeModelExecution") is not True or
        prospective_cases.get("writerOutputsInspectedBeforeFreeze") is not False or
        prospective_cases.get("custodianMode")!="OWNER_CONTROLLED"):
        raise ValueError("NEW_OWNER_CASES_NOT_PRECOMMITTED_BEFORE_MODEL")
    new_cases=questions(prospective_cases)
    if new_cases & prior["question_signatures"]:
        raise ValueError("REUSED_DEVELOPMENT_QUESTION")
    if any(near_duplicate(a,b) for a in new_cases for b in prior["question_signatures"]):
        raise ValueError("NEAR_DUPLICATE_DEVELOPMENT_QUESTION")
    for record in prospective_cases["cases"]:
        if (record["sourceFamily"].casefold(),record["relativePath"]) not in known_files:
            raise ValueError("PROSPECTIVE_CASE_SOURCE_NOT_IN_NEW_MANIFEST")
    new_normalized=verify_candidate_files(source_dir,prospective_sources)
    if new_normalized & prior["normalized_original_sha"]:
        raise ValueError("REUSED_DEVELOPMENT_SOURCE_WITH_NORMALIZED_BYTES")
    return {
        "schema":"akp.s2.prospective-no-reuse-preflight.v1",
        "status":"EXACT_AND_NEAR_DUPLICATE_GATES_PASSED",
        "historic_owner_cases":prior["old_case_count"],
        "historic_captured_cases":prior["captured_case_count"],
        "historic_originals":prior["old_original_count"],
        "new_source_families":len(new_fam),
        "new_originals":len(new_sha),
        "new_questions":len(new_cases),
        "normalized_or_near_question_reuse":0,
        "original_sha_reuse":0,
        "publisher_or_repository_reuse":0,
        "reviewer_identity_verified":False,
        "no_semantic_source_independence_certified":True,
        "no_human_gold_supplied":True,
        "writer_inference_executed":False,
        "production_gate_accepted":False,
    }


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--prior-source-manifest",required=True,type=Path)
    parser.add_argument("--prior-source-pin",required=True,type=Path)
    parser.add_argument("--prior-case-manifest",required=True,type=Path)
    parser.add_argument("--prior-case-pin",required=True,type=Path)
    parser.add_argument("--prior-capture",required=True,type=Path)
    parser.add_argument("--new-dir",required=True,type=Path)
    parser.add_argument("--new-cases",required=True,type=Path)
    parser.add_argument("--new-case-pin",required=True,type=Path)
    parser.add_argument("--out",required=True,type=Path)
    args=parser.parse_args()
    if args.out.exists():
        raise ValueError("PREFLIGHT_RECEIPT_ALREADY_EXISTS")
    prior_source=json.loads(check_pin(args.prior_source_manifest,args.prior_source_pin))
    prior_cases=json.loads(check_pin(args.prior_case_manifest,args.prior_case_pin))
    old=baseline(prior_source,prior_cases,args.prior_capture)
    source_raw=check_pin(args.new_dir/"candidate-source-manifest.json",
                         args.new_dir/"candidate-source-manifest.sha256")
    case_raw=check_pin(args.new_cases,args.new_case_pin)
    report=prospective_gate(old,json.loads(source_raw),json.loads(case_raw),args.new_dir,source_raw)
    args.out.write_text(json.dumps(report,indent=2)+"\n",encoding="utf8")
    print(json.dumps(report))

if __name__=="__main__":
    main()
