#!/usr/bin/env python3
"""Aggregate disjoint S2 offline reranker receipts and check all invariants."""
from __future__ import annotations
import argparse
import collections
import json
from pathlib import Path

def join(development: Path, holdout: Path, output: Path) -> dict:
    if output.exists():
        raise ValueError("PAIRED_RERANK_RECEIPT_EXISTS")
    a=json.loads(development.read_text(encoding="utf8"))
    b=json.loads(holdout.read_text(encoding="utf8"))
    if (a["split"],b["split"])!=("development","holdout"):
        raise ValueError("NOT_DISJOINT_PRESET_SPLITS")
    for key in ("model","modelRevision","candidateLimit","schema"):
        if a[key]!=b[key]:
            raise ValueError("RERANK_MODEL_OR_CANDIDATE_DRIFT")
    if not a["model"] or a["candidateLimit"]!=12:
        raise ValueError("UNVALIDATED_MODEL_OR_BUDGET")
    if a["cases"]!=71 or b["cases"]!=22:
        raise ValueError("REVIEW_CASE_COHORT_INCOMPLETE")
    if not all(x["quotesUsedForRanking"] is False and
               x["sameOriginalUtf16Custody"] is True and
               x["answersGenerated"] is False for x in (a,b)):
        raise ValueError("RERANK_PROVENANCE_INVALID")
    combined=collections.defaultdict(collections.Counter)
    for part in (a,b):
        for category in ("all","en","es"):
            for name,value in part["groups"][category].items():
                combined[category][name]+=value
        # Preserve preset split summaries without recalculating case membership.
        combined[part["split"]].update(part["groups"]["all"])
    for group,values in combined.items():
        n=values["cases"]
        if not(0<=values["baseline"]<=values["first_stage_top1"]
               <=values["stage1_oracle_top12"]<=n):
            raise ValueError("STAGE1_COVERAGE_INVARIANT_FAILURE")
        if not(0<=values["baseline"]<=values["cross_encoder_top1"]
               <=values["stage1_oracle_top12"]<=n):
            raise ValueError("RERANK_COVERAGE_INVARIANT_FAILURE")
        if values["cross_encoder_top1"] != values["baseline"]+values["cross_encoder_new_quote_hits"]:
            raise ValueError("RERANK_UNION_AND_DELTA_MISMATCH")
        if values["candidate_pairs"]>12*n or values["no_candidates"]>n:
            raise ValueError("CANDIDATE_COUNT_BOUND_FAILURE")
        if values["cross_encoder_measured"]!=n:
            raise ValueError("UNEVALUATED_CROSS_ENCODER_CASE")
    if combined["all"]["cases"]!=93:
        raise ValueError("TOTAL_HUMAN_SOURCE_COHORT_INCOMPLETE")
    for metric,total in combined["all"].items():
        if combined["en"][metric]+combined["es"][metric]!=total:
            raise ValueError("BILINGUAL_AGGREGATE_CONFLICT")
    result={
      "schema":"akp.s2.local-cross-encoder-paired-total.v1",
      "model":a["model"],
      "modelRevision":a["modelRevision"],
      "candidateLimit":12,
      "cpuScoringSecondsExcludingModelLoad":round(a["seconds"]+b["seconds"],2),
      "groups":{k:dict(v) for k,v in sorted(combined.items())},
      "crossEncoderImprovesOverLexical":(
           combined["all"]["cross_encoder_top1"]>combined["all"]["first_stage_top1"] and
           combined["holdout"]["cross_encoder_top1"]>=combined["holdout"]["first_stage_top1"]),
      "humanQuotesRankerInputs":False,
      "semanticEntailmentMeasured":False,
      "newWriterAnswersMeasured":False,
      "productionAdmission":False,
    }
    output.write_text(json.dumps(result,indent=2),encoding="utf8")
    print(json.dumps(result))
    return result

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--development",required=True,type=Path)
    parser.add_argument("--holdout",required=True,type=Path)
    parser.add_argument("--output",required=True,type=Path)
    args=parser.parse_args()
    join(args.development,args.holdout,args.output)

if __name__=="__main__":
    main()
