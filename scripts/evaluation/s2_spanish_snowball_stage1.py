#!/usr/bin/env python3
"""Offline Spanish Snowball stemming candidate coverage, same 12-window budget.

Snowball 3.0.1 (BSD-3-Clause) is documented at
https://snowballstem.org/algorithms/spanish/stemmer.html .
Stemming changes only keyword matching; it does not certify source support.
"""
from __future__ import annotations
import argparse
import collections
import csv
import importlib.util
import json
import math
from pathlib import Path

BASE=Path(__file__).resolve().with_name("s2_cross_encoder_rerank_offline.py")
SPEC=importlib.util.spec_from_file_location("rerank_source",BASE)
R=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(R)
import snowballstemmer

STEM=snowballstemmer.stemmer("spanish")


def stems(text: str) -> list[str]:
    """Normalize query and source identically; do not use review labels."""
    return STEM.stemWords(R.S.tokens(text))


def spanish_candidates(question: str, originals: dict[str,str],
                       excluded: list[tuple[str,int,int]]) -> list[tuple[str,int,str]]:
    terms=set(stems(question))
    if not terms or len(question)>2048 or len(terms)>100:
        return []
    raw=[]
    for sha,original in sorted(originals.items()):
        if not original or len(original)>2_000_000:
            continue
        last=max(0,len(original)-R.S.WIDTH)
        for start in sorted(set([*range(0,last+1,R.S.STEP),last])):
            end=min(start+R.S.WIDTH,len(original))
            if any(sha==old_sha and
                   max(0,min(end,old_end)-max(start,old_start)) >=
                   .75*min(end-start,old_end-old_start)
                   for old_sha,old_start,old_end in excluded):
                continue
            passage=original[start:end]
            histogram=collections.Counter(stems(passage))
            overlap=len(terms.intersection(histogram))
            if overlap<min(2,len(terms)):
                continue
            raw.append((sha,start,passage,histogram,overlap,max(1,sum(histogram.values()))))
    if not raw:
        return []
    n=len(raw)
    avg=sum(row[5] for row in raw)/n
    df=collections.Counter()
    for row in raw:
        df.update(term for term in terms if term in row[3])
    scored=[]
    for sha,start,text,counts,overlap,length in raw:
        score=sum(
            math.log(1+(n-df[t]+.5)/(df[t]+.5)) *
            counts[t]*(R.S.K1+1)/(counts[t]+R.S.K1*(1-R.S.B+R.S.B*length/avg))
            for t in terms if t in counts)
        scored.append((sha,start,text,overlap,score))
    first=sorted(scored,key=lambda item:(-item[3],item[0],item[1]))
    second=sorted(scored,key=lambda item:(-item[4],item[0],item[1]))
    selected=[]
    for lane,limit in ((first,6),(second,12)):
        for sha,start,text,*_ in lane:
            if len(selected)>=limit:
                break
            if any(prior_sha==sha and
                   max(0,min(start+len(text),prior_start+len(prior_text))-
                       max(start,prior_start))>=.80*min(len(text),len(prior_text))
                   for prior_sha,prior_start,prior_text in selected):
                continue
            selected.append((sha,start,text))
    return selected


def evaluate(capture_path:Path,review_path:Path,output:Path):
    if output.exists():
        raise ValueError("SPANISH_STEMMING_RECEIPT_EXISTS")
    csv.field_size_limit(100_000_000)
    capture={}
    with capture_path.open(encoding="utf8") as file:
        for line in file:
            if line.strip():
                example=json.loads(line)
                capture[example["caseSha256"]]=example
    with review_path.open(encoding="utf-8-sig",newline="") as file:
        reviews=list(csv.DictReader(file))
    metrics=collections.defaultdict(collections.Counter)
    for row in reviews:
        if row["source_answerability"]!="ANSWERABLE_EXPLICIT":
            continue
        key=row["case_sha256"]
        example=capture[key]
        if row["question"]!=example["question"] or row["language"]!=example["language"]:
            raise ValueError("STEMMING_QUESTION_IDENTITY_DRIFT")
        originals,excluded=R.S.validate_original_windows(example["passages"])
        quote=row["reviewer_evidence_quote"]
        if not any(quote in text for text in originals.values()):
            raise ValueError("STEMMING_QUOTE_NOT_IN_ORIGINAL")
        plain=R.stage1_windows(example["question"],originals,excluded)
        adjusted=(spanish_candidates(example["question"],originals,excluded)
                  if row["language"]=="es" else plain)
        before=any(quote in p["sourceText"] for p in example["passages"])
        names=("all",row["language"],
               "holdout" if int(key[:8],16)%5==0 else "development")
        for name in names:
            stat=metrics[name]
            stat["cases"]+=1
            stat["baseline"]+=int(before)
            stat["plain_top1"]+=int(before or (bool(plain) and quote in plain[0][2]))
            stat["stem_top1"]+=int(before or (bool(adjusted) and quote in adjusted[0][2]))
            stat["plain_oracle12"]+=int(before or any(quote in p[2] for p in plain))
            stat["stem_oracle12"]+=int(before or any(quote in p[2] for p in adjusted))
            stat["plain_no_candidates"]+=int(not plain)
            stat["stem_no_candidates"]+=int(not adjusted)
    result={"schema":"akp.s2.spanish-snowball-stage1-v1","snowballVersion":"3.0.1",
            "fixedCandidateBudget":12,"humanQuotesUsedForRanking":False,
            "groups":{k:dict(v) for k,v in sorted(metrics.items())},
            "modelInferencePerformed":False,"newWriterAnswersMeasured":False,
            "productionAdmission":False}
    output.write_text(json.dumps(result,indent=2),encoding="utf8")
    print(json.dumps(result))


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--capture",required=True,type=Path)
    p.add_argument("--review",required=True,type=Path)
    p.add_argument("--output",required=True,type=Path)
    a=p.parse_args()
    evaluate(a.capture,a.review,a.output)

if __name__=="__main__":
    main()
