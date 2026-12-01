#!/usr/bin/env python3
"""Aggregate-only, custody-checked SOURCE evidence failure investigation.

Replay and human-review inputs are private; this tool makes no model calls, does
not select passages with reviewer quotes, and does not alter any runtime flags.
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
def load(name:str):
    spec=importlib.util.spec_from_file_location(name,ROOT/(name+".py"))
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module
PASSAGES=load("s2_passage_relevance_review")
METHODS={
    "original":("original_baseline",None),
    "lexical":("lexical_top1",1),
    "bm25":("bm25_top1",1),
    "e5top1":("multilingual_e5_top3",1),
    "e5top3":("multilingual_e5_top3",3),
}

def sha(path:Path)->str:
    return hashlib.sha256(path.read_bytes()).hexdigest()

def csv_rows(path:Path)->list[dict]:
    csv.field_size_limit(100_000_000)
    with path.open(encoding="utf-8-sig",newline="") as stream:
        return list(csv.DictReader(stream))

def category(rows:list[dict])->str:
    if not rows or len({r["writer_abstained"] for r in rows})!=1:
        raise ValueError("CLAIM_REVIEW_INCONSISTENT_CASE")
    if rows[0]["writer_abstained"]=="true":
        if len(rows)!=1 or rows[0]["abstention_justified"] not in ("YES","NO"):
            raise ValueError("INVALID_ABSTENTION_REVIEW")
        return ("UNJUSTIFIED_ABSTENTION" if
                rows[0]["abstention_justified"]=="NO" else "JUSTIFIED_ABSTENTION")
    if rows[0]["writer_abstained"]!="false":
        raise ValueError("WRITER_ABSTENTION_NOT_BOOLEAN")
    if any(r["claim_faithfulness"] not in
           ("SUPPORTED","PARTIALLY_SUPPORTED","UNSUPPORTED") or
           r["answer_addresses_question"] not in ("YES","NO") for r in rows):
        raise ValueError("INCOMPLETE_CLAIM_REVIEW")
    return ("GOOD_ANSWER" if all(r["claim_faithfulness"]=="SUPPORTED" and
                               r["answer_addresses_question"]=="YES" for r in rows)
            else "BAD_ANSWER")

def calculate(source_rows:list[dict],claim_rows:list[dict],
              passage_rows:list[dict],method_rows:list[dict],
              priority_rows:list[dict])->dict:
    by_source={r["case_sha256"]:r for r in source_rows}
    by_claim=collections.defaultdict(list)
    for r in claim_rows:by_claim[r["case_sha256"]].append(r)
    by_candidate={r["candidate_sha256"]:r for r in passage_rows}
    by_method={r["case_sha256"]:r for r in method_rows}
    if (len(by_source)!=len(source_rows) or
        len(by_candidate)!=len(passage_rows) or
        len(by_method)!=len(method_rows) or
        set(by_source)!=set(by_claim) or set(by_source)!=set(by_method)):
        raise ValueError("PRIVATE_CASE_OR_CANDIDATE_IDENTITY_MISMATCH")
    by_priority={r["candidate_sha256"]:r for r in priority_rows}
    if len(by_priority)!=len(priority_rows) or not set(by_priority)<=set(by_candidate):
        raise ValueError("PRIORITY_CANDIDATE_MISSING")
    for cid,row in by_priority.items():
        if (row["case_sha256"]!=by_candidate[cid]["case_sha256"] or
            row["passage_sha256"]!=by_candidate[cid]["passage_sha256"]):
            raise ValueError("PRIORITY_CANDIDATE_SOURCE_CHANGED")
    prior_cases={r["case_sha256"] for r in priority_rows}
    totals=collections.defaultdict(collections.Counter)
    judged=collections.defaultdict(collections.Counter)
    categories=collections.Counter()
    for key,row in by_source.items():
        if row["language"] not in ("en","es") or row["source_answerability"] not in (
            "ANSWERABLE_EXPLICIT","NOT_ANSWERABLE"):
            raise ValueError("INVALID_SOURCE_REVIEW")
        if any(c["language"]!=row["language"] or
               c["question"]!=row["question"] or
               c["source_answerability"]!=row["source_answerability"] for c in by_claim[key]):
            raise ValueError("SOURCE_AND_CLAIM_REVIEW_DRIFT")
        label=category(by_claim[key])
        categories[label]+=1
        if label=="JUSTIFIED_ABSTENTION":continue
        quote=row["reviewer_evidence_quote"]
        originals=json.loads(row["verified_originals"])
        if not quote or not any(quote in value for value in originals.values()):
            raise ValueError("REVIEWER_QUOTE_NOT_FOUND_IN_VERIFIED_ORIGINAL")
        selections={}
        for name,(field,limit) in METHODS.items():
            selected=by_method[key][field]
            if not isinstance(selected,list):
                raise ValueError("INVALID_METHOD_SELECTION")
            selection=selected if limit is None else selected[:limit]
            if any(cid not in by_candidate or by_candidate[cid]["case_sha256"]!=key
                   for cid in selection):
                raise ValueError("METHOD_SELECTION_BELONGS_TO_OTHER_CASE")
            selections[name]=selection
        present={name:any(quote in by_candidate[cid]["passage_text"]
                          for cid in selection)
                 for name,selection in selections.items()}
        for group in ("all",row["language"]):
            values=totals[(label,group)]
            values["cases"]+=1
            for name in METHODS:
                values["quote_"+name]+=int(present[name])
                if name!="original":
                    values["quote_original_plus_"+name]+=int(
                        present[name] or present["original"])
            if key in prior_cases:
                counts=judged[(label,group)]
                counts["reviewed_cases"]+=1
                direct={name:any(by_priority.get(cid,{}).get("relevance_verdict")==
                                 "DIRECT_ANSWER" for cid in selections[name])
                        for name in METHODS}
                for name in METHODS:
                    counts["direct_"+name]+=int(direct[name])
                    if name!="original":
                        counts["direct_original_plus_"+name]+=int(
                            direct[name] or direct["original"])
    return {
        "schema":"akp.s2.posthoc-source-window-failure-diagnostics.v1",
        "reviewed_case_count":len(by_source),
        "category_counts":dict(sorted(categories.items())),
        "quote_coverage_by_failure":{
            f"{category}:{lang}":dict(counts)
            for (category,lang),counts in sorted(totals.items())},
        "human_direct_relevance_priority_only":{
            f"{category}:{lang}":dict(counts)
            for (category,lang),counts in sorted(judged.items())},
        "meaning":"Post-hoc quote coverage only; direct-relevance scores only from human-reviewed priority cases.",
        "not_a_new_human_relevance_verdict":True,
        "not_writer_correctness_or_holdout":True,
        "model_inference_executed":False,
        "runtime_policy_promoted":False,
        "release_gate_accepted":False,
    }

def main()->None:
    p=argparse.ArgumentParser()
    for arg in ("source-review","claim-review","capture","precision-receipt",
                "whole-queue","whole-manifest","priority-queue",
                "priority-manifest","originals","methods","output"):
        p.add_argument("--"+arg,required=True,type=Path)
    a=vars(p.parse_args())
    out=a["output"]
    if out.exists():raise ValueError("PRIVATE_DIAGNOSTIC_RECEIPT_ALREADY_EXISTS")
    pin=json.loads(a["precision_receipt"].read_text(encoding="utf8"))
    for file,label in (("source_review","source_review_sha256"),
                       ("claim_review","claim_review_sha256"),
                       ("capture","capture_original_sha256")):
        if pin[label]!=sha(a[file]):
            raise ValueError("PINNED_HUMAN_REVIEW_OR_CAPTURE_CHANGED")
    for label in ("whole","priority"):
        PASSAGES.validate(a[label+"_queue"],a["originals"],
                          a[label+"_manifest"],create=False)
    report=calculate(csv_rows(a["source_review"]),csv_rows(a["claim_review"]),
                     csv_rows(a["whole_queue"]),
                     json.loads(a["methods"].read_text(encoding="utf8"))["cases"],
                     csv_rows(a["priority_queue"]))
    report["input_sha256"]={
        key:sha(a[key]) for key in ("source_review","claim_review","capture",
                                    "precision_receipt","whole_queue",
                                    "whole_manifest","priority_queue",
                                    "priority_manifest","methods")}
    out.write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
    print(json.dumps({"status":"VERIFIED_AGGREGATE_ONLY",
                      "categories":report["category_counts"],
                      "receipt_sha256":sha(out)}))

if __name__=="__main__":
    main()
