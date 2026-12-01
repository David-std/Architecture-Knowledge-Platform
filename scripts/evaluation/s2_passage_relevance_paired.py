#!/usr/bin/env python3
"""Source-only human-judged passage comparison, with a strict one-extra-passage budget.

No model as judge. Existing reviewer source-only answerability is used ONLY for
predefined cohort stratification after the passage-level judgments are complete.
No private text or individual case IDs are written to aggregate receipts.
"""
from __future__ import annotations
import argparse
import collections
import csv
import importlib.util
import json
from pathlib import Path

HERE=Path(__file__).resolve().parent
def load(name):
    spec=importlib.util.spec_from_file_location(name,HERE/(name+".py"))
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module
REVIEW=load("s2_passage_relevance_review")
DIRECT="DIRECT_ANSWER"
PARTIAL="PARTIAL_EVIDENCE"
EXTRAS=("lexical_top1","bm25_top1","multilingual_e5_top3")
METHODS=("baseline","lexical","bm25","e5")
def wins(case,grades):
    baseline=set(case["original_baseline"])
    extras={
        "baseline":[],
        "lexical":case["lexical_top1"][:1],
        "bm25":case["bm25_top1"][:1],
        "e5":case["multilingual_e5_top3"][:1],
    }
    selected={}
    for method,added in extras.items():
        if len(added)>1:
            raise ValueError("MORE_THAN_ONE_SUPPLEMENTAL_PASSAGE")
        ids=set(added)|baseline
        if any(cid not in grades for cid in ids):
            raise ValueError("UNJUDGED_RETRIEVED_PASSAGE")
        selected[method]={
            "direct":any(grades[cid]==DIRECT for cid in ids),
            "direct_or_partial":any(grades[cid] in (DIRECT,PARTIAL) for cid in ids),
            "selected_extra_direct":bool(added and grades[added[0]]==DIRECT),
            "selected_extra_partial":bool(added and grades[added[0]]==PARTIAL),
        }
    return selected


def compare(queue_path:Path,manifest:Path,original_dir:Path,
            method_map:Path,source_review:Path,output:Path)->dict:
    if output.exists():
        raise ValueError("PAIRED_REVIEW_METRICS_ALREADY_EXISTS")
    status=REVIEW.validate(queue_path,original_dir,manifest,create=False)
    if not status["complete"]:
        raise ValueError("HUMAN_PASSAGE_VERDICTS_INCOMPLETE")
    rows=REVIEW.load_rows(queue_path)
    grades={row["candidate_sha256"]:row["relevance_verdict"] for row in rows}
    passage_owner={row["candidate_sha256"]:row["case_sha256"] for row in rows}
    questions={row["case_sha256"]:row["question"] for row in rows}
    languages_by_case={row["case_sha256"]:row["language"] for row in rows}
    if len(grades)!=len(rows):
        raise ValueError("DUPLICATED_REVIEW_CANDIDATE")
    reviewed_cases={row["case_sha256"] for row in rows}
    details=json.loads(method_map.read_text(encoding="utf8"))["cases"]
    available={item["case_sha256"]:item for item in details}
    if not reviewed_cases<=set(available):
        raise ValueError("REVIEW_CASE_MISSING_FROM_METHOD_MAP")
    csv.field_size_limit(100_000_000)
    with source_review.open(encoding="utf-8-sig",newline="") as stream:
        source_rows=list(csv.DictReader(stream))
    strata={}
    for row in source_rows:
        key=row["case_sha256"]
        if key in strata:
            raise ValueError("SOURCE_ONLY_REVIEW_DUPLICATED")
        strata[key]={"language":row["language"],"question":row["question"],
                     "source_answerability":row["source_answerability"]}
    if not reviewed_cases<=set(strata):
        raise ValueError("REVIEW_CASE_MISSING_FROM_SOURCE_ONLY")
    count=collections.defaultdict(collections.Counter)
    transitions=collections.defaultdict(collections.Counter)
    cohort=collections.Counter()
    for key in sorted(reviewed_cases):
        profile=strata[key]
        language=profile["language"]
        if questions[key]!=profile["question"] or languages_by_case[key]!=language:
            raise ValueError("HUMAN_QUEUE_SOURCE_REVIEW_IDENTITY_DRIFT")
        old=profile["source_answerability"]
        if old not in ("ANSWERABLE_EXPLICIT","NOT_ANSWERABLE"):
            raise ValueError("UNSUPPORTED_SOURCE_STRATUM")
        if language not in ("es","en"):
            raise ValueError("UNSUPPORTED_LANGUAGE")
        selected=wins(available[key],grades)
        eligible=set().union(*(set(available[key][method]) for method in
                     ("original_baseline",*EXTRAS)))
        if not eligible<=set(grades):
            raise ValueError("SOME_METHOD_CANDIDATES_UNREVIEWED")
        if any(passage_owner[cid]!=key for cid in eligible):
            raise ValueError("METHOD_CROSS_CASE_PASSAGE_LEAK")
        relevant=any(grades[cid]==DIRECT for cid in eligible)
        strata_groups=("all",language,old,f"{language}:{old}")
        cohort[(language,old)]+=1
        for group in strata_groups:
            m=count[group]
            m["cases"]+=1
            m["pooled_any_direct"]+=int(relevant)
            for method in METHODS:
                row=selected[method]
                m[f"{method}_direct_union"]+=int(row["direct"])
                m[f"{method}_direct_or_partial_union"]+=int(row["direct_or_partial"])
                if method!="baseline":
                    m[f"{method}_extra_direct"]+=int(row["selected_extra_direct"])
                    m[f"{method}_extra_partial"]+=int(row["selected_extra_partial"])
                    m[f"{method}_new_direct_beyond_baseline"]+=int(row["direct"] and not selected["baseline"]["direct"])
            for method in ("lexical","bm25"):
                if selected["e5"]["direct"] and not selected[method]["direct"]:
                    transitions[group][f"e5_only_versus_{method}"]+=1
                if selected[method]["direct"] and not selected["e5"]["direct"]:
                    transitions[group][f"{method}_only_versus_e5"]+=1
                if selected[method]["direct"] and selected["e5"]["direct"]:
                    transitions[group][f"both_e5_and_{method}"]+=1
                if not selected[method]["direct"] and not selected["e5"]["direct"]:
                    transitions[group][f"neither_e5_nor_{method}"]+=1
    # The priority sample is explicitly a 24/12/12 question set.
    if (cohort[("es","ANSWERABLE_EXPLICIT")],
        cohort[("es","NOT_ANSWERABLE")],
        cohort[("en","NOT_ANSWERABLE")])!=(24,12,12) or sum(cohort.values())!=48:
        raise ValueError("PREDEFINED_PRIORITY_COHORT_DRIFT")
    for group,values in count.items():
        if not 0<=values["baseline_direct_union"]<=values["pooled_any_direct"]<=values["cases"]:
            raise ValueError("BASELINE_JUDGEMENT_INVARIANT")
        for method in METHODS:
            if not values["baseline_direct_union"]<=values[f"{method}_direct_union"]<=values["pooled_any_direct"]:
                raise ValueError("EXTRA_PASSAGE_JUDGEMENT_INVARIANT")
        for method in ("lexical","bm25"):
            p=transitions[group]
            if (p[f"e5_only_versus_{method}"]+p[f"{method}_only_versus_e5"]+
                p[f"both_e5_and_{method}"]+p[f"neither_e5_nor_{method}"]!=values["cases"]):
                raise ValueError("PAIRED_METHOD_TRANSITIONS_INCOMPLETE")
    result={
        "schema":"akp.s2.human-judged-source-passage-paired-v1",
        "review_cases":len(reviewed_cases),
        "review_passages":len(rows),
        "cohort_counts":{f"{a}:{b}":n for (a,b),n in sorted(cohort.items())},
        "same_budget":"baseline verified passages plus at most one selected original passage",
        "human_review_complete":True,
        "source_answerability_stratified_after_ranking":True,
        "groups":{name:dict(metric) for name,metric in sorted(count.items())},
        "paired_transitions":{name:dict(metric) for name,metric in sorted(transitions.items())},
        "unjudged_candidates_assumed_irrelevant":False,
        "original_corpus_answerability_certified":False,
        "claim_entailment_or_writer_accuracy_measured":False,
        "production_admission":False,
    }
    output.write_text(json.dumps(result,indent=2),encoding="utf8")
    print(json.dumps(result))
    return result


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--queue",required=True,type=Path)
    p.add_argument("--manifest",required=True,type=Path)
    p.add_argument("--originals",required=True,type=Path)
    p.add_argument("--methods",required=True,type=Path)
    p.add_argument("--source-only",required=True,type=Path)
    p.add_argument("--output",required=True,type=Path)
    a=p.parse_args()
    compare(a.queue,a.manifest,a.originals,a.methods,a.source_only,a.output)

if __name__=="__main__":
    main()
