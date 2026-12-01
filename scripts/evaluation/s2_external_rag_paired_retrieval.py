#!/usr/bin/env python3
"""Paired post-hoc source-quote comparison across real Qdrant and Haystack.

All retrievals were frozen BEFORE any reviewer label is read by this scorer.
Same 215 questions, same original SHA, windows, E5 model, and source scope.
Aggregate-only receipt. Does not infer answer correctness or human relevance.
"""
from __future__ import annotations
import argparse
import collections
import csv
import hashlib
import importlib.util
import json
from pathlib import Path

DIR=Path(__file__).resolve().parent
def load(name):
    spec=importlib.util.spec_from_file_location(name,DIR/(name+".py"))
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
E=load("s2_multilingual_e5_offline")
H=load("s2_haystack_bm25_external_benchmark")

def file_sha(path:Path)->str:
    return hashlib.sha256(path.read_bytes()).hexdigest()

def compare(capture:list[dict], reviews:list[dict], qdrant:list[dict],
            haystack:list[dict], old_maps:list[dict])->dict:
    case={r["caseSha256"]:r for r in capture}
    idx={r["case_sha256"]:r for r in reviews}
    pick_q={r["case_sha256"]:r.get("candidate_sha256") for r in qdrant}
    pick_h={r["case_sha256"]:r.get("candidate_sha256") for r in haystack}
    pick_o={r["case_sha256"]:r for r in old_maps}
    if any(len(x)!=215 for x in [case,idx,pick_q,pick_h,pick_o]) or (
        set(case)!=set(idx)!=set(pick_q)):
        raise ValueError("FROZEN_215_CASES_DIFFER")
    if not (set(case)==set(idx)==set(pick_q)==set(pick_h)==set(pick_o)):
        raise ValueError("FROZEN_215_CASE_HASH_SETS_DIFFER")
    originals=E.source_bundle(capture)
    pool=E.windows(originals)
    groups=collections.defaultdict(collections.Counter)
    pair=collections.defaultdict(collections.Counter)
    for key,rec in case.items():
        source=idx[key]
        if source["question"]!=rec["question"] or source["language"]!=rec["language"]:
            raise ValueError("CASE_QUESTION_REVIEW_CHANGED")
        if source["source_answerability"] not in ("ANSWERABLE_EXPLICIT","NOT_ANSWERABLE"):
            raise ValueError("INVALID_SOURCE_ONLY_REVIEW")
        if source["source_answerability"]=="NOT_ANSWERABLE":
            continue
        allowed={p["originalSourceSha256"] for p in rec["passages"]}
        quoted=source["reviewer_evidence_quote"]
        if not quoted or not any(quoted in p["originalSourceText"] for p in rec["passages"]):
            raise ValueError("SOURCE_ONLY_QUOTE_NOT_LITERAL")
        choices={
            "qdrant":pick_q[key],
            "haystack":pick_h[key],
            "e5":pick_o[key]["multilingual_e5_top3"][0] if pick_o[key]["multilingual_e5_top3"] else None,
            "lexical":pick_o[key]["lexical_top1"][0] if pick_o[key]["lexical_top1"] else None,
            "bm25":pick_o[key]["bm25_top1"][0] if pick_o[key]["bm25_top1"] else None,
        }
        required={cid for cid in choices.values() if cid}
        found={}
        for orig,start,end,text in pool:
            if orig not in allowed:continue
            cid=E.passage_key(key,orig,start,end,text)
            if cid in required:found[cid]=(orig,start,end,text)
        if required-set(found):
            raise ValueError("RETRIEVER_CANDIDATE_NOT_IN_AUTHORIZED_ORIGINAL_WINDOW")
        baseline=any(quoted in p["sourceText"] for p in rec["passages"])
        hits={m:baseline or bool(cid and quoted in found[cid][3])
              for m,cid in choices.items()}
        for cohort in ("all",rec["language"]):
            c=groups[cohort];c["answerable_questions"]+=1
            c["baseline_hit"]+=int(baseline)
            for name,hit in hits.items():
                c[name+"_quote_union"]+=int(hit)
            c["qdrant_haystack_same_window"]+=int(choices["qdrant"]==choices["haystack"])
            for comp in ("haystack","e5","lexical","bm25"):
                x,y=hits["qdrant"],hits[comp]
                status=("both" if x and y else "qdrant_only" if x else
                        comp+"_only" if y else "neither")
                pair[cohort]["qdrant_vs_"+comp+"_"+status]+=1
    if groups["all"]["answerable_questions"]!=93:
        raise ValueError("SOURCE_ANSWERABLE_DENOMINATOR_DRIFT")
    return {"schema":"akp.s2.external-retrieval-paired-human-quote-v1",
            "question_count":len(case),"same_verified_source_originals":len(originals),
            "same_original_windows":len(pool),
            "groups":{k:dict(v) for k,v in sorted(groups.items())},
            "paired_quote_discordances":{k:dict(v) for k,v in sorted(pair.items())},
            "posthoc_quote_proxy_only":True,
            "not_new_independent_gold":True,
            "not_model_answer_accuracy":True,
            "production_admission":False}

def main():
    p=argparse.ArgumentParser()
    for name in ("capture","source-review","qdrant-picks","haystack-picks",
                 "prior-method-map","out"):
        p.add_argument("--"+name,required=True,type=Path)
    a=p.parse_args()
    if a.out.exists():raise ValueError("PAIRED_EXTERNAL_AGGREGATE_ALREADY_EXISTS")
    data=compare(
        [json.loads(s) for s in a.capture.read_text(encoding="utf8").splitlines() if s],
        H.read_csv(a.source_review),
        json.loads(a.qdrant_picks.read_text(encoding="utf8")),
        json.loads(a.haystack_picks.read_text(encoding="utf8")),
        json.loads(a.prior_method_map.read_text(encoding="utf8"))["cases"])
    data["input_sha256"]={name:file_sha(getattr(a,name)) for name in (
        "capture","source_review","qdrant_picks","haystack_picks","prior_method_map")}
    a.out.write_text(json.dumps(data,indent=2)+"\n",encoding="utf8")
    print(json.dumps({"groups":data["groups"],"pairs":data["paired_quote_discordances"],
                      "production_admission":False}))
if __name__=="__main__":main()
