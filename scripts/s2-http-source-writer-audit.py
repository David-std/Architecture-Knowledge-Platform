#!/usr/bin/env python3
"""Run a bounded, authenticated SOURCE -> ContextPacket -> native Writer audit.

The result is structural / Reader diagnostic only. It NEVER labels a final
answer correct or enables production/source claim admission.
"""
from __future__ import annotations
import argparse, json, time, urllib.request, urllib.error, zipfile
from collections import Counter
from pathlib import Path

BASE = "http://127.0.0.1:18080"

def post(path: str, token: str, payload: dict, timeout=75) -> tuple[int,dict]:
    req=urllib.request.Request(BASE+path,json.dumps(payload).encode(),method="POST",
        headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"})
    try:
        with urllib.request.urlopen(req,timeout=timeout) as resp:
            return resp.status,json.load(resp)
    except urllib.error.HTTPError as e:
        try: content=json.loads(e.read())
        except: content={"code":"HTTP_ERROR"}
        return e.code,content
    except Exception as e:
        return 0,{"code":type(e).__name__}

def run(zip_path:Path, state_path:Path, output:Path, max_cases:int=12, candidate_limit:int=1, disposition:str="EXPLICITLY_DECIDABLE"):
    state=json.loads(state_path.read_text("utf8"))
    with zipfile.ZipFile(zip_path) as archive:
        cases=[c for c in json.loads(archive.read("owner-case-proposals-240.json"))["cases"]
               if c["proposedDisposition"]==disposition]
        families=[f["publisherFamily"] for f in json.loads(archive.read("candidate-source-manifest.json"))["families"]]
    chosen=[]
    for i,family in enumerate(families):
        preferred="en" if i%2==0 else "es"
        entry=next((c for c in cases if c["sourceFamily"]==family and c["language"]==preferred),None)
        if entry is not None:chosen.append(entry)
    results=[]
    for case in chosen[:max_cases]:
        start=time.perf_counter()
        req={"spaceId":state["spaceId"],"vaultId":state["vaultId"],
             "query":case["question"],"mode":"SOURCE_BACKED",
             "packetMode":"FULL_CONTEXT_PACKET",
             "includeSourceCandidates":True,"limit":candidate_limit}
        context_http,packet=post("/v1/context",state["token"],req)
        row={"questionKeySha256":case["questionKeySha256"],
             "language":case["language"],"sourceFamily":case["sourceFamily"],
             "proposedDisposition":disposition,
             "contextHttp":context_http,"writerHttp":None,"status":None,
             "modelInvoked":False,"sourcePassageCount":0,"claimCount":None,
             "questionSupportCount":None,"claimReaderSupportCount":None,
             "productionAdmission":False,"releaseGateAccepted":False}
        discovery=packet.get("sourceDiscovery") or {}
        refs=discovery.get("references") or []
        row["contextStatus"]=packet.get("status")
        row["sourceRefs"]=len(refs)
        if context_http==200 and refs and packet.get("packetId") and packet.get("packetHash"):
            writer_http,diag=post("/v1/s2/source-discovery/generate-audit",
                state["token"],
                {"packetId":packet["packetId"],"packetHash":packet["packetHash"],
                 "language":case["language"]},timeout=75)
            row["writerHttp"]=writer_http
            row["status"]=diag.get("status") or diag.get("code")
            row["reasonCode"]=diag.get("reason")
            for k in ("modelInvoked","sourcePassageCount",
                      "expandedOriginalWindowCount",
                      "unmappableSourceReferences","bridgedOriginalReferences","claimCount",
                      "questionSupportCount","claimReaderSupportCount",
                      "questionReaderCheckedCount","questionReaderObservations",
                      "questionAndClaimsReaderProposed","claimObservations",
                      "productionAdmission","releaseGateAccepted","providerMs"):
                if k in diag:row[k]=diag[k]
        else:row["status"]="CONTEXT_WITHOUT_SOURCE_REFERENCE"
        row["elapsedMs"]=round(1000*(time.perf_counter()-start),2)
        results.append(row)
        print("WRITER_CASE",len(results),"/",len(chosen),case["language"],
              case["sourceFamily"],row["writerHttp"],row["status"],"model",row["modelInvoked"],flush=True)
        output.parent.mkdir(parents=True,exist_ok=True)
        output.write_text(json.dumps({"executionKind":"AUTHENTICATED_DISPOSABLE_SOURCE_WRITER_EVAL",
            "productionAnswerAccuracyMeasured":False,
            "claimsIndependentlyAdjudicated":False,
            "cases":results},ensure_ascii=False,indent=2),encoding="utf8")
    statuses=Counter(row["status"] for row in results)
    print("COMPLETE",len(results),dict(statuses),flush=True)

if __name__=="__main__":
    a=argparse.ArgumentParser()
    a.add_argument("--input-zip",required=True,type=Path)
    a.add_argument("--state",required=True,type=Path)
    a.add_argument("--output",required=True,type=Path)
    a.add_argument("--max-cases",type=int,default=12)
    a.add_argument("--candidate-limit",type=int,choices=[1,2,3,4],default=1)
    a.add_argument("--disposition",choices=["EXPLICITLY_DECIDABLE","NOT_SUPPORTED"],
                   default="EXPLICITLY_DECIDABLE")
    args=a.parse_args()
    run(args.input_zip,args.state,args.output,args.max_cases,args.candidate_limit,args.disposition)
