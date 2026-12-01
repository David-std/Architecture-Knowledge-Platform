#!/usr/bin/env python3
"""Authenticated SOURCE-passages evaluation on a disposable AKP HTTP deployment.

Owner-proposed quotes are locator proxies, NOT independently adjudicated
answer gold. Do not report these metrics as full-RAG correctness or E5 recall.
"""
from __future__ import annotations
import argparse, hashlib, json, math, re, statistics, subprocess, time
from collections import Counter
from pathlib import Path
from urllib import request, error
import zipfile

RANKS = (1, 5, 10, 20)
API_BASE = "http://127.0.0.1:18080"

def sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()

def utf16_position(text: str, cp: int) -> int:
    return len(text[:cp].encode("utf-16-le")) // 2

def locate_quote(raw: str, quote: str, owner_start_utf16: int) -> tuple[int,int]:
    positions, cursor = [], 0
    while True:
        pos = raw.find(quote, cursor)
        if pos < 0: break
        positions.append(pos)
        cursor = pos + 1
    if not positions: raise ValueError("Owner quote missing from raw original")
    pos = min(positions, key=lambda i: abs(utf16_position(raw, i) - owner_start_utf16))
    if abs(utf16_position(raw,pos) - owner_start_utf16)>4:
        raise ValueError("Owner locator not aligned to raw bytes")
    return pos, pos+len(quote)

def locate_body(raw: str, body: str) -> tuple[int,int] | None:
    if len(body)<10: return None
    a=raw.find(body)
    if a>=0:
        return (a,a+len(body)) if raw.find(body,a+1)<0 else None
    terms=re.split(r"\s+",body.strip())
    if len(terms)<2 or not all(terms): return None
    expression=r"\s+".join(re.escape(t) for t in terms)
    try:
        matches=list(re.finditer(expression,raw,flags=re.UNICODE))
    except re.error:
        return None
    if len(matches)!=1: return None
    return matches[0].span()

def coverage(spans:list[tuple[int,int]],gold:list[tuple[int,int]]) -> bool:
    if not gold: return False
    for a,b in gold:
        right=a; covered=0
        for x,y in sorted((max(a,s),min(b,e)) for s,e in spans if s<b and e>a):
            covered+=max(0,y-max(right,x));right=max(right,y)
        if covered/(b-a)<.9: return False
    return True

def qtile(nums:list[float],q:float)->float|None:
    if not nums:return None
    values=sorted(nums)
    return round(values[math.ceil(q*len(values))-1],2)

def db_rows(sql: str) -> list[str]:
    p=subprocess.run(
        ["docker","exec","akp-s2-eval-postgres-1","psql","-U","akp","-d","akp",
         "-At","-F","|","-c",sql],capture_output=True,text=True,check=True)
    return [row for row in p.stdout.splitlines() if row.strip()]

def evaluate(archive:Path,state_path:Path,output:Path,pace:float,route:str):
    state=json.loads(state_path.read_text(encoding="utf-8"))
    sources=db_rows("select id::text,sha256,title from sources order by title")
    source_by_id={row.split("|")[0]:row.split("|")[2] for row in sources}
    if len(sources)!=12: raise ValueError("12 indexed original source rows required")
    unit_count=int(db_rows("select count(*) from source_projection_units")[0])
    source_count=int(db_rows("select count(distinct source_id) from source_projection_units")[0])
    if source_count!=12: raise ValueError("12 projected original sources required")
    embeddings=int(db_rows("select count(*) from embedding_generations")[0])
    with zipfile.ZipFile(archive) as z:
        owner=json.loads(z.read("owner-case-proposals-240.json"))["cases"]
        manifest=json.loads(z.read("candidate-source-manifest.json"))["families"]
        content={}
        for f in manifest:
            entry=f["files"][0];raw=z.read(entry["localRelativePath"])
            if hashlib.sha256(raw).hexdigest()!=entry["sourceSha256"]:
                raise ValueError("Frozen original source SHA mismatch")
            content[f["publisherFamily"]]=raw.decode("utf-8-sig")
    cases=[c for c in owner if c["proposedDisposition"]=="EXPLICITLY_DECIDABLE"]
    if len(cases)!=120:raise ValueError("Expected 120 owner-proposed answerable questions")
    results=[]
    for i,c in enumerate(cases):
        family=c["sourceFamily"]
        original=content[family]
        gold=[locate_quote(original,g["quote"],g["startUtf16"]) for g in c["proposedQuotes"]]
        payload={"spaceId":state["spaceId"],"vaultId":state["vaultId"],"query":c["question"],"limit":20}
        if route=="search":
            payload.update({"mode":"SOURCE_BACKED","includeSourceCandidates":True})
        endpoint="/v1/search" if route=="search" else "/v1/source-passages/search"
        req=request.Request(API_BASE+endpoint,json.dumps(payload).encode(),method="POST",
                            headers={"Authorization":"Bearer "+state["token"],"Content-Type":"application/json"})
        start=time.perf_counter()
        try:
            with request.urlopen(req,timeout=45) as res:
                status=res.status;body=json.load(res)
        except error.HTTPError as ex:
            status=ex.code; body={"errorCode":ex.read().decode()[:130]}
        except Exception as ex:
            status=0;body={"errorCode":type(ex).__name__}
        elapsed=round(1000*(time.perf_counter()-start),2)
        candidates=body.get("sourceCandidates",[])
        mapped=[]
        for unit in candidates:
            source=source_by_id.get(unit.get("sourceId"))
            span=locate_body(content[source],unit.get("body","")) if source else None
            mapped.append((source,span))
        row={"questionKeySha256":c["questionKeySha256"],"language":c["language"],
             "sourceFamily":family,"http":status,"latencyMs":elapsed,
             "returnedCandidates":len(candidates),"originallyMappableCandidates":sum(s is not None for _,s in mapped),
             "responseCode":body.get("errorCode"),
             "canonicalHits":len(body.get("hits",[])),
             "noAnswerStatus":body.get("noAnswer",{}).get("status") if isinstance(body.get("noAnswer"),dict) else None,
             "sourceCandidateStatus":body.get("sourceCandidateStatus","SEARCHED" if status==200 else None)}
        for k in RANKS:
            top=mapped[:k]
            spans=[span for src,span in top if src==family and span is not None]
            row[f"sourceFamily@{k}"]=any(src==family for src,_ in top)
            row[f"goldQuote90Original@{k}"]=coverage(spans,gold)
        results.append(row)
        if (i+1)%20==0:print("AUTHENTICATED_HTTP_CASES",i+1,"of",len(cases),flush=True)
        if pace>0:time.sleep(pace)
    groups={}
    for lang in ("en","es","all"):
        arr=[r for r in results if lang=="all" or r["language"]==lang]
        good=[r for r in arr if r["http"]==200]
        stats={"cases":len(arr),"http200":len(good),"non200":Counter(str(r["http"]) for r in arr if r["http"]!=200),
               "averageCandidates":round(statistics.mean(r["returnedCandidates"] for r in good),2) if good else None,
               "p50HttpMs":qtile([r["latencyMs"] for r in arr],.5),
               "p95HttpMs":qtile([r["latencyMs"] for r in arr],.95)}
        for k in RANKS:
            for key in ("sourceFamily","goldQuote90Original"):
                n=sum(r[f"{key}@{k}"] for r in good)
                stats[f"{key}@{k}"]={"numerator":n,"denominator":len(arr),"percent":round(100*n/len(arr),2)}
        groups[lang]=stats
    report={"schemaVersion":"akp.s2.http-original-source-recall.v1",
            "executionKind":"AUTHENTICATED_DISPOSABLE_HTTP_REAL_SOURCE_PROJECTION",
            "route":"/v1/search" if route=="search" else "/v1/source-passages/search",
            "embeddingMode":"NOT_ACTIVE_SOURCE_LEXICAL_ONLY",
            "embeddingGenerations":embeddings,"readOnlyEvaluation":True,
            "productionAnswerCorrectnessMeasured":False,
            "goldKind":"OWNER_PROPOSED_UNADJUDICATED_ORIGINAL_QUOTATIONS",
            "sourceCount":len(sources),"projectedSourceCount":source_count,"sourceProjectionUnits":unit_count,
            "kValues":RANKS,"groups":groups,"perCase":results}
    output.parent.mkdir(parents=True,exist_ok=True)
    output.write_text(json.dumps(report,indent=2,ensure_ascii=False),encoding="utf-8")
    print("RESULT",json.dumps(groups,ensure_ascii=False),flush=True)
    print("REPORT_FILE",output,flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--input-zip",type=Path,required=True)
    parser.add_argument("--state",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--pace",type=float,default=.72)
    parser.add_argument("--route",choices=["source","search"],default="source")
    args=parser.parse_args()
    evaluate(args.input_zip,args.state,args.output,args.pace,args.route)
