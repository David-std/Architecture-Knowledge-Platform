#!/usr/bin/env python3
"""Strict, equal-budget human relevance after 20-case blind diagnostic review.

No partial/pending human judgments accepted. Method identities remain private
until after all candidate passages have been reviewed.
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
SPEC=importlib.util.spec_from_file_location("local_human_gate",
                                         ROOT/"s2_passage_relevance_review.py")
REVIEW=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(REVIEW)

METHODS={
    "original":"original_baseline",
    "lexical":"lexical_top1",
    "bm25":"bm25_top1",
    "e5":"multilingual_e5_top3",
}
RELEVANT={"DIRECT_ANSWER","PARTIAL_EVIDENCE"}

def score(case_rows:list[dict],method_map:dict[str,dict],
          failure_map:dict[str,str])->dict:
    judged=collections.defaultdict(dict)
    for row in case_rows:
        cid=row["candidate_sha256"]
        key=row["case_sha256"]
        if cid in judged[key]:
            raise ValueError("DUPLICATED_HUMAN_CANDIDATE")
        if not row["relevance_verdict"] or row["relevance_verdict"] not in REVIEW.VERDICTS:
            raise ValueError("UNREVIEWED_HUMAN_CANDIDATE")
        judged[key][cid]=row["relevance_verdict"]
    if set(judged)!=set(failure_map) or not set(judged)<=set(method_map):
        raise ValueError("TARGETED_CASE_OR_METHOD_COVERAGE_DRIFT")
    counts=collections.defaultdict(collections.Counter)
    for key, labels in judged.items():
        group=failure_map[key]
        if group not in ("UNJUSTIFIED_ABSTENTION","BAD_ANSWER"):
            raise ValueError("UNEXPECTED_PRIVATE_FAILURE_CATEGORY")
        method=method_map[key]
        rows=[r for r in case_rows if r["case_sha256"]==key]
        language={r["language"] for r in rows}
        if len(language)!=1 or next(iter(language)) not in ("en","es"):
            raise ValueError("TARGET_LANGUAGE_DRIFT")
        lang=next(iter(language))
        baseline=method[METHODS["original"]]
        if not baseline:
            raise ValueError("BASELINE_MISSING")
        selection={}
        for name,field in METHODS.items():
            # At most one additional passage, *never* the E5 top-three oracle.
            chosen=baseline if name=="original" else baseline+method[field][:1]
            if any(cid not in labels for cid in chosen):
                raise ValueError("UNJUDGED_OR_CROSS_CASE_METHOD_CANDIDATE")
            selection[name]={
                "direct":any(labels[cid]=="DIRECT_ANSWER" for cid in chosen),
                "direct_or_partial":any(labels[cid] in RELEVANT for cid in chosen),
            }
        for stratum in ("all",group,lang,f"{group}:{lang}"):
            m=counts[stratum]
            m["cases"]+=1
            for name in METHODS:
                m[name+"_has_direct"]+=int(selection[name]["direct"])
                m[name+"_has_direct_or_partial"]+=int(
                    selection[name]["direct_or_partial"])
                if name!="original":
                    m[name+"_new_direct_vs_original"]+=int(
                        selection[name]["direct"] and
                        not selection["original"]["direct"])
    if counts["all"]["cases"]!=20 or (
        counts["UNJUSTIFIED_ABSTENTION"]["cases"],
        counts["BAD_ANSWER"]["cases"])!=(6,14):
        raise ValueError("HISTORICAL_20_CASE_SET_CHANGED")
    return {
        "schema":"akp.s2.historical-targeted-human-relevance-v1",
        "groups":{k:dict(v) for k,v in sorted(counts.items())},
        "methods_compared":"original + at most one additional verified passage",
        "previous_failure_categories_used_only_after_review":True,
        "not_model_answer_precision":True,
        "not_new_holdout":True,
        "model_generation_executed":False,
        "release_gate_accepted":False,
    }

def main()->None:
    parser=argparse.ArgumentParser()
    for name in ("queue","manifest","originals","method-map","private-selection",
                 "source-review","claim-review","precision-receipt","output"):
        parser.add_argument("--"+name,required=True,type=Path)
    a=parser.parse_args()
    if a.output.exists():
        raise ValueError("HUMAN_DIAGNOSTIC_METRICS_ALREADY_EXIST")
    state=REVIEW.validate(a.queue,a.originals,a.manifest,create=False)
    if not state["complete"]:
        raise ValueError("HUMAN_REVIEW_INCOMPLETE_NO_METRICS")
    selection=json.loads(a.private_selection.read_text(encoding="utf8"))
    mapping={row["case_sha256"]:row for row in
             json.loads(a.method_map.read_text(encoding="utf8"))["cases"]}
    private=selection["case_ids_sorted_private_only"]
    if (len(private)!=20 or len(set(private))!=20 or
        selection["source_criterion_counts"]!={"UNJUSTIFIED_ABSTENTION":6,
                                               "BAD_ANSWER":14}):
        raise ValueError("PRIVATE_TARGETED_SELECTION_NOT_FROZEN")
    receipt=json.loads(a.precision_receipt.read_text(encoding="utf8"))
    if (receipt["source_review_sha256"]!=hashlib.sha256(a.source_review.read_bytes()).hexdigest()
        or receipt["claim_review_sha256"]!=hashlib.sha256(a.claim_review.read_bytes()).hexdigest()):
        raise ValueError("PREVIOUS_HUMAN_REVIEW_PIN_MISMATCH")
    csv.field_size_limit(100_000_000)
    def read_csv(path:Path)->list[dict]:
        with path.open(encoding="utf-8-sig",newline="") as handle:
            return list(csv.DictReader(handle))
    original=read_csv(a.source_review)
    source_index={r["case_sha256"]:r for r in original}
    if len(original)!=len(source_index):
        raise ValueError("HISTORICAL_SOURCE_ID_DUPLICATE")
    claim_index=collections.defaultdict(list)
    for row in read_csv(a.claim_review):
        claim_index[row["case_sha256"]].append(row)
    failure={}
    reviewed_rows=REVIEW.load_rows(a.queue)
    for key in private:
        if key not in source_index or key not in claim_index:
            raise ValueError("HISTORICAL_SOURCE_AND_CLAIM_REVIEW_MISSING")
        src=source_index[key]
        claims=claim_index[key]
        if any(r["question"]!=src["question"] or r["language"]!=src["language"]
               for r in claims):
            raise ValueError("HISTORICAL_QUESTION_IDENTITY_DRIFT")
        if claims[0]["writer_abstained"]=="true":
            if len(claims)!=1 or claims[0]["abstention_justified"]!="NO":
                raise ValueError("HISTORICAL_TARGETED_ABSTENTION_CHANGED")
            failure[key]="UNJUSTIFIED_ABSTENTION"
        elif claims[0]["writer_abstained"]=="false":
            if all(r["claim_faithfulness"]=="SUPPORTED" and
                   r["answer_addresses_question"]=="YES" for r in claims):
                raise ValueError("HISTORICAL_BAD_ANSWER_BECAME_GOOD")
            failure[key]="BAD_ANSWER"
        else:
            raise ValueError("HISTORICAL_WRITER_ABSTENTION_INVALID")
    if any(r["question"]!=source_index[r["case_sha256"]]["question"] or
           r["language"]!=source_index[r["case_sha256"]]["language"]
           for r in reviewed_rows):
        raise ValueError("HUMAN_CANDIDATE_QUESTION_SOURCE_DRIFT")
    report=score(reviewed_rows,mapping,failure)
    report["input_sha256"]={
        label:hashlib.sha256(path.read_bytes()).hexdigest()
        for label,path in (("queue",a.queue),("immutable_manifest",a.manifest),
                           ("method_map",a.method_map),("private_selection",a.private_selection),
                           ("source_review",a.source_review),("claim_review",a.claim_review))}
    a.output.write_text(json.dumps(report,indent=2),encoding="utf8")
    print(json.dumps({"status":"COMPLETE_HUMAN_ONLY_AGGREGATE","cases":20,
                      "groups":list(report["groups"]),"release_gate_accepted":False}))

if __name__=="__main__":
    main()
