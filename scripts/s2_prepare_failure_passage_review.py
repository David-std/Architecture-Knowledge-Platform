#!/usr/bin/env python3
"""Freeze a *new*, method-blind human passage review of historical failure cases.

Only case SELECTION uses earlier source/claim reviews; passage METHOD choices,
candidate content and all new relevance verdicts remain unaltered and blinded.
This is diagnostic data, never a fresh independent test or new gold.
"""
from __future__ import annotations
import argparse
import collections
import csv
import hashlib
import importlib.util
import json
from pathlib import Path

HERE=Path(__file__).resolve().parent
SPEC=importlib.util.spec_from_file_location(
    "s2_passage_review",HERE/"s2_passage_relevance_review.py")
MOD=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MOD)

def load_rows(path:Path)->list[dict]:
    csv.field_size_limit(100_000_000)
    with path.open(encoding="utf-8-sig",newline="") as source:
        return list(csv.DictReader(source))

def select(source_rows:list[dict],claim_rows:list[dict],
           available_rows:list[dict],already_reviewed:list[dict]):
    source={r["case_sha256"]:r for r in source_rows}
    if len(source)!=len(source_rows):
        raise ValueError("DUPLICATE_SOURCE_REVIEW")
    claims=collections.defaultdict(list)
    for r in claim_rows:claims[r["case_sha256"]].append(r)
    if set(claims)!=set(source):
        raise ValueError("CLAIM_REVIEW_CASE_SET_MISMATCH")
    priority={r["case_sha256"] for r in already_reviewed}
    if len(priority)!=48:
        raise ValueError("PRIORITY_48_COHORT_NOT_FROZEN")
    failure={}
    for case,row in source.items():
        c=claims[case]
        if any(x["language"]!=row["language"] or x["question"]!=row["question"]
               for x in c):
            raise ValueError("SOURCE_CLAIM_QUESTION_DRIFT")
        if c[0]["writer_abstained"]=="true":
            if len(c)!=1 or c[0]["abstention_justified"] not in ("YES","NO"):
                raise ValueError("ABSTENTION_VERDICT_INVALID")
            if c[0]["abstention_justified"]=="NO":
                failure[case]="UNJUSTIFIED_ABSTENTION"
        elif c[0]["writer_abstained"]=="false":
            if not all(x["claim_faithfulness"]=="SUPPORTED" and
                       x["answer_addresses_question"]=="YES" for x in c):
                failure[case]="BAD_ANSWER"
        else:
            raise ValueError("WRITER_ABSTENTION_INVALID")
    if collections.Counter(failure.values())!={
        "UNJUSTIFIED_ABSTENTION":11,"BAD_ANSWER":18}:
        raise ValueError("FROZEN_FAILURE_CATEGORY_COUNTS_CHANGED")
    selected=set(failure)-priority
    if len(selected)!=20 or (collections.Counter(failure[k] for k in selected)!={
        "UNJUSTIFIED_ABSTENTION":6,"BAD_ANSWER":14}):
        raise ValueError("HISTORICAL_TARGETED_REVIEW_COHORT_DRIFT")
    if any(any(r[field] for field in
              ("relevance_verdict","supporting_literal_quote","reviewer_id","reviewer_notes"))
           for r in available_rows):
        raise ValueError("ORIGINAL_BLIND_POOL_ALREADY_MODIFIED")
    result=[dict(r) for r in available_rows if r["case_sha256"] in selected]
    if {r["case_sha256"] for r in result}!=selected:
        raise ValueError("SELECTED_CASE_MISSING_FROM_BLIND_POOL")
    if not all(source[r["case_sha256"]]["question"]==r["question"] and
               source[r["case_sha256"]]["language"]==r["language"] for r in result):
        raise ValueError("CANDIDATE_QUESTION_SOURCE_DRIFT")
    # No previous judgement, failure category, model name, or method rank is in
    # any of the reviewer-facing fields. Preserve original source span hashes.
    return result,{"schema":"akp.s2.private-historical-failures-selection.v1",
        "selected_cases":len(selected),
        "selected_rows":len(result),
        "source_criterion_counts":dict(collections.Counter(failure[k] for k in selected)),
        "previously_judged_priority_excluded":len(priority & set(failure)),
        "case_ids_sorted_private_only":sorted(selected),
        "no_new_judgments_filled":True,
        "not_a_fresh_holdout":True,"production_admission":False}

def prepare(source:Path,claims:Path,whole:Path,previous:Path,
            original_dir:Path,queue:Path,manifest:Path,private_index:Path,
            precision_receipt:Path,whole_manifest:Path,priority_manifest:Path)->dict:
    if any(path.exists() for path in (queue,manifest,private_index)):
        raise ValueError("TARGETED_REVIEW_ALREADY_EXISTS")
    receipt=json.loads(precision_receipt.read_text(encoding="utf8"))
    if (receipt["source_review_sha256"]!=hashlib.sha256(source.read_bytes()).hexdigest()
        or receipt["claim_review_sha256"]!=hashlib.sha256(claims.read_bytes()).hexdigest()):
        raise ValueError("HISTORICAL_HUMAN_REVIEW_PIN_CHANGED")
    MOD.validate(whole,original_dir,whole_manifest,create=False)
    previous_status=MOD.validate(previous,original_dir,priority_manifest,create=False)
    if not previous_status["complete"]:
        raise ValueError("PRIORITY_HUMAN_PASSAGE_REVIEW_INCOMPLETE")
    rows,selection=select(load_rows(source),load_rows(claims),
                          MOD.load_rows(whole),MOD.load_rows(previous))
    with queue.open("w",encoding="utf-8-sig",newline="") as output:
        writer=csv.DictWriter(output,fieldnames=MOD.FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    outcome=MOD.validate(queue,original_dir,manifest,create=True)
    if outcome["pending"]!=len(rows):
        raise ValueError("TARGETED_REVIEW_WAS_PREFILLED")
    private_index.write_text(json.dumps(selection,indent=2),encoding="utf8")
    safe={"schema":"akp.s2.historical-targeted-review-prepared.v1",
          "cases":selection["selected_cases"],"rows":len(rows),
          "unjustified_abstention_cases":selection["source_criterion_counts"]["UNJUSTIFIED_ABSTENTION"],
          "bad_answer_cases":selection["source_criterion_counts"]["BAD_ANSWER"],
          "reviewed_passage_verdicts":0,
          "human_independent_judgments_not_yet_obtained":True,
          "model_did_not_select_verdicts":True,"not_a_fresh_holdout":True,
          "production_admission":False}
    print(json.dumps(safe))
    return safe

def main():
    p=argparse.ArgumentParser()
    for name in ("source-review","claim-review","whole-queue","priority-queue",
                 "whole-manifest","priority-manifest","precision-receipt",
                 "originals","output-queue","output-manifest","private-selection"):
        p.add_argument("--"+name,required=True,type=Path)
    args=p.parse_args()
    prepare(args.source_review,args.claim_review,args.whole_queue,
            args.priority_queue,args.originals,args.output_queue,
            args.output_manifest,args.private_selection,args.precision_receipt,
            args.whole_manifest,args.priority_manifest)
if __name__=="__main__":main()
