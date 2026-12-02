#!/usr/bin/env python3
"""Post-hoc human-relevance comparison over ALL 29 historic S2 Writer failures.

Join only frozen SHA-verified originals and two independently reviewed passage
queues. Human source/claim verdicts select failure strata, NEVER candidate
ranking. No private source, question, answer, quote or case ID in the receipt.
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
S=importlib.util.spec_from_file_location(
    "s2_human_review",ROOT/"s2_passage_relevance_review.py")
REVIEW=importlib.util.module_from_spec(S)
S.loader.exec_module(REVIEW)

FIELDS=tuple(k for k in REVIEW.FIELDS if k not in (
    "relevance_verdict","supporting_literal_quote","reviewer_id","reviewer_notes"))
METHODS={"original":"original_baseline","lexical":"lexical_top1",
         "bm25":"bm25_top1","e5":"multilingual_e5_top3"}

def sha(path:Path)->str:
    return hashlib.sha256(path.read_bytes()).hexdigest()

def csv_read(path:Path)->list[dict]:
    csv.field_size_limit(100_000_000)
    with path.open(encoding="utf-8-sig",newline="") as stream:
        return list(csv.DictReader(stream))

def get_failure_map(sources:list[dict],claims:list[dict])->dict[str,str]:
    if len({r["case_sha256"] for r in sources})!=len(sources):
        raise ValueError("DUPLICATE_SOURCE_ONLY_CASE")
    by_source={r["case_sha256"]:r for r in sources}
    by_claim=collections.defaultdict(list)
    for row in claims: by_claim[row["case_sha256"]].append(row)
    if set(by_source)!=set(by_claim):
        raise ValueError("CLAIM_AND_SOURCE_CASE_SET_MISMATCH")
    failure={}
    for key,row in by_source.items():
        c=by_claim[key]
        if any(x["question"]!=row["question"] or
               x["language"]!=row["language"] or
               x["source_answerability"]!=row["source_answerability"]
               for x in c):
            raise ValueError("SOURCE_AND_CLAIM_QUESTION_DRIFT")
        if c[0]["writer_abstained"]=="true":
            if len(c)!=1 or c[0]["abstention_justified"] not in ("YES","NO"):
                raise ValueError("HISTORICAL_ABSTENTION_REVIEW_INVALID")
            if c[0]["abstention_justified"]=="NO":
                failure[key]="UNJUSTIFIED_ABSTENTION"
        elif c[0]["writer_abstained"]=="false":
            if not all(x["claim_faithfulness"]=="SUPPORTED" and
                       x["answer_addresses_question"]=="YES" for x in c):
                failure[key]="BAD_ANSWER"
        else: raise ValueError("INVALID_HISTORICAL_WRITER_DISPOSITION")
    if collections.Counter(failure.values())!={"UNJUSTIFIED_ABSTENTION":11,
                                                "BAD_ANSWER":18}:
        raise ValueError("HISTORIC_FAILURE_COUNTS_NOT_FROZEN")
    return failure

def compare(source_rows:list[dict],old_rows:list[dict],
            new_rows:list[dict],all_rows:list[dict],
            methods:list[dict],failure:dict[str,str])->dict:
    source_index={r["case_sha256"]:r for r in source_rows}
    all_by_id={r["candidate_sha256"]:r for r in all_rows}
    if len(all_by_id)!=len(all_rows):
        raise ValueError("DUPLICATE_SOURCE_POOL_CANDIDATE")
    method_index={r["case_sha256"]:r for r in methods}
    if len(method_index)!=len(methods):
        raise ValueError("DUPLICATE_METHOD_CASE")
    old_cases={r["case_sha256"] for r in old_rows}
    new_cases={r["case_sha256"] for r in new_rows}
    if (old_cases & new_cases or
        len(old_cases & set(failure))!=9 or
        len(new_cases)!=20 or
        (old_cases|new_cases)&set(failure)!=set(failure)):
        raise ValueError("TWENTY_NINE_FAILURE_CASES_NOT_COVERED")
    labels={}
    review_question_by_case={}
    review_language_by_case={}
    for row in old_rows+new_rows:
        cid=row["candidate_sha256"];key=row["case_sha256"]
        old=all_by_id.get(cid)
        if old is None or any(row[f]!=old[f] for f in FIELDS):
            raise ValueError("IMMUTABLE_PASSAGE_CANDIDATE_CHANGED")
        if cid in labels:
            raise ValueError("DUPLICATED_HUMAN_CANDIDATE_JUDGEMENT")
        if row["relevance_verdict"] not in REVIEW.VERDICTS:
            raise ValueError("HUMAN_PASSAGE_VERDICT_PENDING")
        if (key in review_question_by_case and
            review_question_by_case[key]!=row["question"]):
            raise ValueError("REVIEW_QUESTION_INCONSISTENT")
        review_question_by_case[key]=row["question"]
        review_language_by_case[key]=row["language"]
        labels[cid]=row["relevance_verdict"]
    if (set(failure)-set(source_index) or
        set(failure)-set(method_index)):
        raise ValueError("FROZEN_FAILURE_CASE_NOT_IN_METHOD_MAP")
    if any(review_question_by_case.get(key)!=source_index[key]["question"] or
           review_language_by_case.get(key)!=source_index[key]["language"]
           for key in failure):
        raise ValueError("REVIEWED_FAILURE_QUESTION_IDENTITY_DRIFT")

    counts=collections.defaultdict(collections.Counter)
    pairing=collections.defaultdict(collections.Counter)
    for key in sorted(failure):
        method=method_index[key]
        original=method["original_baseline"]
        if not original:
            raise ValueError("MISSING_BASELINE_SOURCE")
        selected={}
        for name,field in METHODS.items():
            extra=[] if name=="original" else method[field][:1]
            if len(extra)>1:
                raise ValueError("EVIDENCE_BUDGET_EXCEEDED")
            citations=list(dict.fromkeys(original+extra))
            if any(cid not in labels or
                   all_by_id[cid]["case_sha256"]!=key for cid in citations):
                raise ValueError("MISSING_JUDGEMENT_OR_CROSS_CASE_PASSAGE")
            selected[name]={
                "direct":any(labels[cid]=="DIRECT_ANSWER" for cid in citations),
                "direct_or_partial":any(labels[cid] in
                                        ("DIRECT_ANSWER","PARTIAL_EVIDENCE")
                                        for cid in citations),
            }
        cat=failure[key]; lang=source_index[key]["language"]
        if lang not in ("en","es"):raise ValueError("HISTORIC_LANGUAGE_INVALID")
        for cohort in ("all",cat,lang,f"{cat}:{lang}"):
            count=counts[cohort];count["cases"]+=1
            for name,values in selected.items():
                count[name+"_direct"]+=int(values["direct"])
                count[name+"_direct_or_partial"]+=int(values["direct_or_partial"])
                if name!="original":
                    count[name+"_new_direct_vs_original"]+=int(
                        values["direct"] and not selected["original"]["direct"])
            for other in ("lexical","bm25"):
                for level in ("direct","direct_or_partial"):
                    x=selected["e5"][level]
                    y=selected[other][level]
                    label=f"e5_vs_{other}_{level}_"
                    pairing[cohort][label+(
                        "e5_only" if x and not y else
                        "other_only" if y and not x else
                        "both" if x and y else "neither")]+=1
    if (counts["all"]["cases"]!=29 or
        counts["UNJUSTIFIED_ABSTENTION"]["cases"]!=11 or
        counts["BAD_ANSWER"]["cases"]!=18):
        raise ValueError("HISTORIC_FAILURE_STRATA_CHANGED")
    for cohort,count in counts.items():
        for name in ("lexical","bm25","e5"):
            for level in ("direct","direct_or_partial"):
                if not count[name+"_"+level]>=count["original_"+level]:
                    raise ValueError("CONTEXT_ADDITION_LOST_BASELINE_RELEVANCE")
    result={
        "schema":"akp.s2.combined-historical-human-passage-relevance.v1",
        "failure_cases":len(failure),
        "previously_reviewed_failure_cases":len(old_cases & set(failure)),
        "newly_reviewed_failure_cases":len(new_cases),
        "previously_reviewed_passages":len(old_rows),
        "newly_reviewed_passages":len(new_rows),
        "context_budget":"same frozen original SOURCE passages, at most one additional original passage",
        "groups":{k:dict(v) for k,v in sorted(counts.items())},
        "paired_discordances":{k:dict(v) for k,v in sorted(pairing.items())},
        "selection_strategy":"pre-registered, query-only and frozen before human passage judgments",
        "source_reuse_warning":"all cases from prior development, NOT an independent holdout",
        "model_answer_accuracy_measured":False,
        "new_qwen_inference_executed":False,
        "production_admission":False,
    }
    return result

def main()->None:
    p=argparse.ArgumentParser()
    for key in ("originals","source-review","claim-review","precision-receipt",
                "whole-queue","whole-manifest","priority-queue","priority-manifest",
                "target-queue","target-manifest","methods","output"):
        p.add_argument("--"+key,required=True,type=Path)
    a=p.parse_args()
    if a.output.exists():raise ValueError("COMBINED_METRICS_OUTPUT_ALREADY_EXISTS")
    pinned=json.loads(a.precision_receipt.read_text(encoding="utf8"))
    if (pinned["source_review_sha256"]!=sha(a.source_review) or
        pinned["claim_review_sha256"]!=sha(a.claim_review)):
        raise ValueError("FROZEN_HUMAN_REVIEW_FILES_CHANGED")
    for queue,seal in ((a.whole_queue,a.whole_manifest),
                       (a.priority_queue,a.priority_manifest),
                       (a.target_queue,a.target_manifest)):
        status=REVIEW.validate(queue,a.originals,seal,create=False)
        if queue!=a.whole_queue and not status["complete"]:
            raise ValueError("HUMAN_PASSAGE_REVIEW_NOT_COMPLETE")
    human_sources=csv_read(a.source_review)
    failure=get_failure_map(human_sources,csv_read(a.claim_review))
    result=compare(human_sources,REVIEW.load_rows(a.priority_queue),
                   REVIEW.load_rows(a.target_queue),
                   REVIEW.load_rows(a.whole_queue),
                   json.loads(a.methods.read_text(encoding="utf8"))["cases"],failure)
    result["input_sha256"]={
        k:sha(path) for k,path in
        (("source_review",a.source_review),("claim_review",a.claim_review),
         ("whole_queue",a.whole_queue),("whole_manifest",a.whole_manifest),
         ("priority_queue",a.priority_queue),("priority_manifest",a.priority_manifest),
         ("target_queue",a.target_queue),("target_manifest",a.target_manifest),
         ("methods",a.methods))}
    a.output.write_text(json.dumps(result,indent=2,ensure_ascii=False)+"\n",encoding="utf8")
    print(json.dumps({"result":"COMBINED_HUMAN_ONLY_AGGREGATE",
                      "cases":result["failure_cases"],
                      "passages_newly_reviewed":result["newly_reviewed_passages"],
                      "counts":result["groups"]["all"],
                      "release_admission":result["production_admission"]}))
if __name__=="__main__":main()
