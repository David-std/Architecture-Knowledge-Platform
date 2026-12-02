#!/usr/bin/env python3
"""Prepare *unjudged* real Qdrant-selected SOURCE passages for blind human review.

No algorithm names/ranks, prior verdicts, answers, or review labels in CSV.
Only independent human review can assess relevance beyond exact quote proxy.
"""
from __future__ import annotations
import argparse
import collections
import csv
import hashlib
import importlib.util
import json
from pathlib import Path

ROOT=Path(__file__).resolve().parent
def load(name):
    spec=importlib.util.spec_from_file_location(name,ROOT/(name+".py"))
    result=importlib.util.module_from_spec(spec);spec.loader.exec_module(result)
    return result
E=load("s2_multilingual_e5_offline")
R=load("s2_passage_relevance_review")
H=load("s2_haystack_bm25_external_benchmark")

def make_queue(captures:list[dict], picks:list[dict], previous:list[dict],
               originals:Path, output:Path,manifest:Path)->dict:
    if output.exists() or manifest.exists():
        raise ValueError("HUMAN_BLIND_QUEUE_ALREADY_EXISTS")
    if len(captures)!=215 or len(picks)!=215:
        raise ValueError("CAPTURE_OR_SELECTION_COUNT_NOT_FROZEN")
    review_cases={r["case_sha256"] for r in previous}
    if len(review_cases)!=68:
        raise ValueError("HISTORIC_HUMAN_PASSAGE_CASE_COUNT_DRIFT")
    prior_by_cid={r["candidate_sha256"]:r for r in previous}
    if len(prior_by_cid)!=len(previous):
        raise ValueError("HISTORIC_PASSAGE_DUPLICATION")
    originals_map=E.source_bundle(captures)
    windows=E.windows(originals_map)
    by_sha=collections.defaultdict(list)
    for i,(source_sha,left,right,text) in enumerate(windows):
        by_sha[source_sha].append((left,right,text))
    new=[]
    seen=set()
    for case,pick in zip(captures,picks):
        if case["caseSha256"]!=pick["case_sha256"]:
            raise ValueError("QDRANT_PICK_CASE_ORDER_CHANGED")
        case_sha=case["caseSha256"]
        if case_sha not in review_cases or not pick["candidate_sha256"]:
            continue
        if pick["candidate_sha256"] in prior_by_cid:
            continue
        allowed={p["originalSourceSha256"] for p in case["passages"]}
        possible=[]
        for source_sha in sorted(allowed):
            for start,end,content in by_sha[source_sha]:
                candidate=E.passage_key(case_sha,source_sha,start,end,content)
                if candidate==pick["candidate_sha256"]:
                    possible.append((source_sha,start,end,content))
        if len(possible)!=1:
            raise ValueError("QDRANT_SELECTED_PASSAGE_NOT_UNIQUE_IN_VERIFIED_ORIGINAL")
        sha,start,end,chunk=possible[0]
        if sha not in allowed:
            raise ValueError("QDRANT_UNAUTHORIZED_ORIGINAL")
        origin=originals_map[sha]
        if origin[start:end]!=chunk or hashlib.sha256(origin.encode()).hexdigest()!=sha:
            raise ValueError("SOURCE_ORIGINAL_CUSTODY_FAILED")
        candidate_sha=pick["candidate_sha256"]
        if candidate_sha in seen:
            raise ValueError("QDRANT_DUPLICATED_BLIND_PASSAGE")
        seen.add(candidate_sha)
        row={field:"" for field in R.FIELDS}
        row.update({
            "case_sha256":case_sha,"language":case["language"],"question":case["question"],
            "candidate_sha256":candidate_sha,"original_sha256":sha,
            "start_utf16":str(E.utf16_offset(origin,start)),
            "end_utf16":str(E.utf16_offset(origin,end)),
            "passage_sha256":hashlib.sha256(chunk.encode()).hexdigest(),
            "passage_text":chunk})
        new.append(row)
    if not new: raise ValueError("NO_UNJUDGED_EXTERNAL_RAG_CANDIDATES")
    with output.open("w",encoding="utf-8-sig",newline="") as fd:
        writer=csv.DictWriter(fd,fieldnames=R.FIELDS);writer.writeheader();writer.writerows(new)
    state=R.validate(output,originals,manifest,create=True)
    if state["pending"]!=len(new):
        raise ValueError("HUMAN_BLIND_QUEUE_WAS_AUTOMATICALLY_FILLED")
    return {"schema":"akp.s2.qdrant-new-human-passages-prepared.v1",
            "blind_rows":len(new),"previous_human_reviewed_cases":len(review_cases),
            "preexisting_human_verdicts_copied":0,"model_has_answered":False,
            "production_admission":False}

def main():
    p=argparse.ArgumentParser()
    for key in ("capture","previous-priority","previous-failures",
                "qdrant-picks","originals","output","immutable"):
        p.add_argument("--"+key,required=True,type=Path)
    a=p.parse_args()
    prior=H.read_csv(a.previous_priority)+H.read_csv(a.previous_failures)
    result=make_queue(
        [json.loads(s) for s in a.capture.read_text(encoding="utf8").splitlines() if s],
        json.loads(a.qdrant_picks.read_text(encoding="utf8")),
        prior,a.originals,a.output,a.immutable)
    print(json.dumps(result))
if __name__=="__main__": main()
