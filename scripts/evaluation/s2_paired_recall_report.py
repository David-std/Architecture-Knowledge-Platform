#!/usr/bin/env python3
"""Paired raw-file proxy evaluation; not HTTP RAG accuracy or ground truth."""
from __future__ import annotations
import argparse
from collections import Counter
from math import comb, sqrt
import json
from pathlib import Path

SCHEMA = "akp.s2.raw-original-lexical-diagnostic.v1"
METRICS = [f"{kind}@{k}" for kind in ("sourceFamily","goldQuote90") for k in (1,5,10,20)]

def wilson(n, x):
    z = 1.95996398454
    p = x/n
    center = (p+z*z/(2*n))/(1+z*z/n)
    radius = z*sqrt(p*(1-p)/n+z*z/(4*n*n))/(1+z*z/n)
    return [round(100*(center-radius),2),round(100*(center+radius),2)]

def mcnemar(gains, losses):
    n=gains+losses
    return min(1.,2*sum(comb(n,i) for i in range(min(gains,losses)+1))/2**n) if n else 1.

def evaluate(data):
    if data.get("schemaVersion") != SCHEMA or data.get("executionKind") != "RAW_FILE_PROXY_NOT_AUTHENTICATED_HTTP":
        raise ValueError("Invalid proxy input")
    if data.get("dataKind") != "OWNER_PROPOSED_QUOTE_LOCATORS_NOT_INDEPENDENT_GOLD":
        raise ValueError("Missing label qualification")
    if len(data.get("sourceSha256", {})) != 12:
        raise ValueError("Missing frozen 12-original SHA inventory")
    by_mode = {}
    for mode in ("strict_pair", "content_anchor_fallback"):
        cases = data.get(mode,{}).get("perCase",[])
        indexed = {}
        for case in cases:
            key=case.get("questionKeySha256")
            if not isinstance(key,str) or len(key)!=64 or case.get("language") not in ("en","es") or key in indexed:
                raise ValueError("Invalid, duplicate or untranslated case")
            if any(type(case.get(m)) is not bool for m in METRICS):
                raise ValueError("Invalid metric")
            for prefix in ("sourceFamily","goldQuote90"):
                if any(case[f"{prefix}@{a}"] and not case[f"{prefix}@{b}"] for a,b in ((1,5),(5,10),(10,20))):
                    raise ValueError("Non-monotonic retrieval observation")
            indexed[key]=case
        by_mode[mode]=indexed
    before=by_mode["strict_pair"];after=by_mode["content_anchor_fallback"]
    if not before or set(before)!=set(after) or len(before)!=data.get("integrity",{}).get("casesVerified"):
        raise ValueError("Not a comparable frozen case set")
    if any(before[k]["language"]!=after[k]["language"] for k in before):
        raise ValueError("Language mismatch")
    report={"schemaVersion":"akp.s2.paired-proxy-recall.v1",
        "executionKind":"RAW_FILE_PROXY_NOT_AKP_HTTP",
        "productionGateAccepted":False,"writerSuccessMeasured":False,
        "labelStatus":"OWNER_PROPOSED_NOT_INDEPENDENT_GOLD",
        "sourceSha256":data["sourceSha256"],"sampleSize":len(before),
        "groups":{}}
    for lang in ("all","en","es"):
        keys=[k for k in before if lang=="all" or before[k]["language"]==lang]
        group={}
        for metric in METRICS:
            b=sum(before[k][metric] for k in keys)
            a=sum(after[k][metric] for k in keys)
            gain=sum(not before[k][metric] and after[k][metric] for k in keys)
            loss=sum(before[k][metric] and not after[k][metric] for k in keys)
            group[metric]={"n":len(keys),"before":b,"after":a,
                "beforePercent":round(100*b/len(keys),2),
                "afterPercent":round(100*a/len(keys),2),
                "deltaPercentagePoints":round(100*(a-b)/len(keys),2),
                "pairedGain":gain,"pairedLoss":loss,
                "beforeWilson95":wilson(len(keys),b),
                "afterWilson95":wilson(len(keys),a),
                "exactMcNemarP":round(mcnemar(gain,loss),8)}
        report["groups"][lang]=group
    return report

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--input",required=True,type=Path)
    p.add_argument("--output",required=True,type=Path)
    args=p.parse_args()
    result=evaluate(json.loads(args.input.read_text(encoding="utf-8")))
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(result,indent=2,ensure_ascii=False)+"\n",encoding="utf-8")
    for lang in ("en","es","all"):
        m=result["groups"][lang]["goldQuote90@20"]
        print(f"{lang}: {m['before']}/{m['n']} -> {m['after']}/{m['n']}; +{m['pairedGain']} -{m['pairedLoss']}; {m['deltaPercentagePoints']:+.2f} pp")
    print("OFFLINE_PROXY_ONLY_NOT_PRODUCTION_RECALL")
