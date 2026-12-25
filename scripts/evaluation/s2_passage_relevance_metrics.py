#!/usr/bin/env python3
"""Aggregate blinded human passage-relevance labels, only after completion.

Direct answer is grade 2, partial evidence grade 1, all other labels 0.
This is pooled-candidate passage relevance, not whole-corpus completeness
and not ground truth for the Writer's answers.
"""
from __future__ import annotations
import argparse
import collections
import json
from pathlib import Path

ROOT=Path(__file__).resolve().parent
import importlib.util
SPEC=importlib.util.spec_from_file_location("relevance_lock",ROOT/"s2_passage_relevance_review.py")
LOCK=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(LOCK)
GRADE={"DIRECT_ANSWER":2,"PARTIAL_EVIDENCE":1,
       "RELATED_NOT_ANSWER":0,"IRRELEVANT":0,
       "CONTRADICTS_QUESTION":0,"UNCLEAR":0}


def summarize(queue:Path,manifest:Path,original_dir:Path,
              methods_path:Path,output:Path)->dict:
    if output.exists():
        raise ValueError("JUDGED_METRICS_OUTPUT_EXISTS")
    attestation=LOCK.validate(queue,original_dir,manifest,create=False)
    if not attestation["complete"]:
        raise ValueError("HUMAN_PASSAGE_REVIEW_INCOMPLETE")
    grades={}
    questions={}
    for row in LOCK.load_rows(queue):
        grades[row["candidate_sha256"]]=GRADE[row["relevance_verdict"]]
        questions[row["case_sha256"]]=row["language"]
    method_map=json.loads(methods_path.read_text(encoding="utf8"))["cases"]
    case_map={entry["case_sha256"]:entry for entry in method_map}
    scores=collections.defaultdict(collections.Counter)
    relevant_cases=0
    for case_id,language in questions.items():
        run=case_map[case_id]
        if any(cid not in grades for method in ("original_baseline",
             "lexical_top1","bm25_top1","multilingual_e5_top3")
             for cid in run[method]):
            raise ValueError("UNJUDGED_CANDIDATE_IN_METHOD_POOL")
        per_method={}
        for method in ("original_baseline","lexical_top1","bm25_top1","multilingual_e5_top3"):
            labels=[grades[ident] for ident in run[method]]
            per_method[method]=labels
        for cohort in ("all",language):
            counter=scores[cohort]
            counter["reviewed_cases"]+=1
            counter["any_pooled_direct"]+=int(any(grades[cid]==2
                for cid in grades if cid in set().union(
                    *(set(run[m]) for m in per_method))))
            counter["original_has_direct"]+=int(any(g==2 for g in per_method["original_baseline"]))
            counter["lexical_top1_direct"]+=int(per_method["lexical_top1"][:1]==[2])
            counter["bm25_top1_direct"]+=int(per_method["bm25_top1"][:1]==[2])
            counter["e5_top1_direct"]+=int(per_method["multilingual_e5_top3"][:1]==[2])
            counter["e5_top3_has_direct"]+=int(any(g==2 for g in per_method["multilingual_e5_top3"]))
            counter["e5_top1_partial_or_direct"]+=int(bool(per_method["multilingual_e5_top3"])
                                                        and per_method["multilingual_e5_top3"][0]>=1)
    result={"schema":"akp.s2.pooled-human-relevance-metrics.v1",
            "data_source":"completed human-only passage relevance judgments",
            "cases":len(questions),
            "groups":{k:dict(v) for k,v in sorted(scores.items())},
            "unjudged_documents_assumed_irrelevant":False,
            "all_corpus_answerability_certified":False,
            "writer_answer_accuracy_measured":False,
            "model_used_as_reviewer":False,
            "production_admission":False}
    output.write_text(json.dumps(result,indent=2),encoding="utf8")
    print(json.dumps(result))
    return result


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--queue",required=True,type=Path)
    parser.add_argument("--manifest",required=True,type=Path)
    parser.add_argument("--originals",required=True,type=Path)
    parser.add_argument("--methods",required=True,type=Path)
    parser.add_argument("--output",required=True,type=Path)
    a=parser.parse_args()
    summarize(a.queue,a.manifest,a.originals,a.methods,a.output)

if __name__=="__main__":main()
