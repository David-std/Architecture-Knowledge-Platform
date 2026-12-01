#!/usr/bin/env python3
"""Run a bounded, authenticated SOURCE -> ContextPacket -> native Writer audit.

The result is structural / Reader diagnostic only. It NEVER labels a final
answer correct or enables production/source claim admission.
"""
from __future__ import annotations
import argparse, hashlib, json, time, urllib.request, urllib.error, zipfile
from collections import Counter
from pathlib import Path
import re

BASE = "http://127.0.0.1:18080"
SHA256 = re.compile(r"^[a-f0-9]{64}$")
REJECTION_DETAILS = frozenset({
    "CLAIM_FOUND_LATER_AFTER_UNCITED_TEXT",
    "CLAIM_NOT_VERBATIM_IN_ANSWER",
    "UNCITED_NON_WHITESPACE_ANSWER_SUFFIX",
    "ABSTENTION_WITH_TEXT",
    "ABSTENTION_WITH_STATEMENTS",
})


def safe_rejection_detail(value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or value not in REJECTION_DETAILS:
        raise ValueError("SOURCE_WRITER_REJECTION_DETAIL_INVALID")
    return value


def context_reference_metrics(references: list[dict], expected_source_sha: str | None) -> dict:
    """Measure original-family rank in the *actual* four-reference ContextPacket.

    It is an owner-proposed original identity check, not evidence entailment.
    The identity fingerprint never contains text, bearer tokens or source paths.
    """
    if expected_source_sha is not None and not SHA256.fullmatch(expected_source_sha):
        raise ValueError("SOURCE_WRITER_ORIGINAL_SHA_INVALID")
    if len(references) > 4:
        raise ValueError("SOURCE_WRITER_CONTEXT_REFERENCE_LIMIT_EXCEEDED")
    identities = []
    for ref in references:
        if not isinstance(ref, dict) or any(
            not isinstance(ref.get(key), str) or not SHA256.fullmatch(ref[key])
            for key in ("sourceSha256", "bodySha256")
        ) or any(not isinstance(ref.get(key), str) or not ref[key]
                 for key in ("unitKey", "sourceArtifactId")):
            raise ValueError("SOURCE_WRITER_CONTEXT_REFERENCE_IDENTITY_INVALID")
        identities.append([ref[k] for k in (
            "sourceSha256", "sourceArtifactId", "unitKey", "bodySha256")])
    if len({tuple(identity) for identity in identities}) != len(identities):
        raise ValueError("SOURCE_WRITER_CONTEXT_REFERENCE_DUPLICATE")
    rank = next((i for i, ref in enumerate(references, start=1)
                 if ref["sourceSha256"] == expected_source_sha), None)
    return {
        "proposedOriginalFamilyRankInContext": rank,
        "proposedOriginalFamilyHitAt1": rank == 1 if expected_source_sha else None,
        "proposedOriginalFamilyHitAt4": rank is not None if expected_source_sha else None,
        "contextReferenceIdentitySha256": hashlib.sha256(json.dumps(
            identities, separators=(",", ":"), ensure_ascii=False).encode("utf8")
        ).hexdigest(),
        "contextOriginalQuoteCoverageMeasured": False,
    }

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

def choose_cases(cases: list[dict], families: list[str], disposition: str, selection: str) -> list[dict]:
    if len(families) != len(set(families)):
        raise ValueError("SOURCE_WRITER_FAMILY_DUPLICATE")
    case_keys = [c["questionKeySha256"] for c in cases]
    if len(case_keys) != len(set(case_keys)):
        raise ValueError("SOURCE_WRITER_CASE_KEY_DUPLICATE")
    if any(c["sourceFamily"] not in families for c in cases):
        raise ValueError("SOURCE_WRITER_CASE_FAMILY_UNKNOWN")
    if any(c["language"] not in ("en", "es") for c in cases):
        raise ValueError("SOURCE_WRITER_CASE_LANGUAGE_INVALID")
    if any(c["proposedDisposition"] not in ("EXPLICITLY_DECIDABLE", "NOT_SUPPORTED") for c in cases):
        raise ValueError("SOURCE_WRITER_CASE_DISPOSITION_INVALID")
    chosen = []
    eligible = [c for c in cases if c["proposedDisposition"] == disposition]
    if selection == "STRATIFIED":
        for i, family in enumerate(families):
            preferred = "en" if i % 2 == 0 else "es"
            entry = next((c for c in eligible
                          if c["sourceFamily"] == family and c["language"] == preferred), None)
            if entry is not None:
                chosen.append(entry)
    elif selection == "ALL":
        # Interleave families and languages so a bounded evaluation slice
        # represents the corpus rather than only the first publisher.
        family_batches = []
        for family in families:
            en = sorted((c for c in eligible if c["sourceFamily"] == family
                         and c["language"] == "en"),
                        key=lambda c: c["questionKeySha256"])
            es = sorted((c for c in eligible if c["sourceFamily"] == family
                         and c["language"] == "es"),
                        key=lambda c: c["questionKeySha256"])
            family_batches.append([c for i in range(max(len(en),len(es)))
                                   for c in (en[i:i+1] + es[i:i+1])])
        for depth in range(max(map(len, family_batches), default=0)):
            chosen.extend(batch[depth] for batch in family_batches if depth < len(batch))
    else:
        raise ValueError("SOURCE_WRITER_SELECTION_INVALID")
    hashes = [c["questionKeySha256"] for c in chosen]
    if len(hashes) != len(set(hashes)):
        raise ValueError("SOURCE_WRITER_CASE_KEY_DUPLICATE")
    return chosen


def run(zip_path:Path, state_path:Path, output:Path, max_cases:int=12, candidate_limit:int=1,
        disposition:str="EXPLICITLY_DECIDABLE", selection:str="STRATIFIED", offset:int=0,
        family:str|None=None):
    if output.resolve() in (zip_path.resolve(), state_path.resolve()):
        raise ValueError("SOURCE_WRITER_OUTPUT_INPUT_COLLISION")
    if output.exists():
        raise ValueError("SOURCE_WRITER_OUTPUT_EXISTS")
    with zip_path.open("rb") as dataset_file:
        dataset_sha256=hashlib.file_digest(dataset_file, "sha256").hexdigest()
    evaluator_sha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    state=json.loads(state_path.read_text("utf8"))
    with zipfile.ZipFile(zip_path) as archive:
        cases=json.loads(archive.read("owner-case-proposals-240.json"))["cases"]
        source_manifest=json.loads(archive.read("candidate-source-manifest.json"))["families"]
        families=[f["publisherFamily"] for f in source_manifest]
        original_sha_by_family={}
        for family_entry in source_manifest:
            originals=family_entry.get("files") or []
            if len(originals) != 1 or not SHA256.fullmatch(
                str(originals[0].get("sourceSha256", ""))
            ):
                raise ValueError("SOURCE_WRITER_FROZEN_ORIGINAL_IDENTITY_INVALID")
            original_sha_by_family[family_entry["publisherFamily"]] = originals[0]["sourceSha256"]
        if len(set(original_sha_by_family.values())) != len(families):
            raise ValueError("SOURCE_WRITER_ORIGINAL_SHA_COLLISION")
    chosen=choose_cases(cases, families, disposition, selection)
    disposition_case_count=sum(c["proposedDisposition"]==disposition for c in cases)
    if family is not None:
        if family not in families:
            raise ValueError("SOURCE_WRITER_UNKNOWN_FAMILY")
        chosen=[case for case in chosen if case["sourceFamily"]==family]
    if offset < 0 or max_cases < 1 or not chosen[offset:offset+max_cases]:
        raise ValueError("SOURCE_WRITER_CASE_RANGE_INVALID")
    batch=chosen[offset:offset+max_cases]
    batch_sha256=hashlib.sha256(json.dumps(
        [c["questionKeySha256"] for c in batch], separators=(",", ":")
    ).encode("utf8")).hexdigest()
    results=[]
    for case in batch:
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
        if context_http==200:
            row.update(context_reference_metrics(
                refs, original_sha_by_family[case["sourceFamily"]]))
        if context_http==200 and refs and packet.get("packetId") and packet.get("packetHash"):
            writer_http,diag=post("/v1/s2/source-discovery/generate-audit",
                state["token"],
                {"packetId":packet["packetId"],"packetHash":packet["packetHash"],
                 "language":case["language"]},timeout=75)
            row["writerHttp"]=writer_http
            row["status"]=diag.get("status") or diag.get("code")
            row["reasonCode"]=diag.get("reason")
            detail=safe_rejection_detail(diag.get("rejectionDetail"))
            if detail is not None:
                row["reasonDetail"]=detail
            for k in ("modelInvoked","sourcePassageCount",
                      "verifiedSourceReferenceCount",
                      "queryOriginalWindowAdded","queryOriginalWindowBudgetFallback",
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
        print("WRITER_CASE",len(results),"/",len(batch),case["language"],
              case["sourceFamily"],row["writerHttp"],row["status"],"model",row["modelInvoked"],flush=True)
        output.parent.mkdir(parents=True,exist_ok=True)
        output.write_text(json.dumps({"executionKind":"AUTHENTICATED_DISPOSABLE_SOURCE_WRITER_EVAL",
            "selection":selection,"offset":offset,"familyFilter":family,
            "eligibleCaseCount":len(chosen),
            "plannedCaseCount":len(batch),"completedCaseCount":len(results),
            "batchComplete":len(results)==len(batch),
            "dispositionCaseCount":disposition_case_count,
            "entireDispositionComplete":selection=="ALL" and family is None and offset==0 and len(results)==disposition_case_count,
            "datasetSha256":dataset_sha256,"evaluatorSha256":evaluator_sha256,
            "orderedBatchSha256":batch_sha256,
            "runtimeProvenanceVerified":False,
            "disposition":disposition,"candidateLimit":candidate_limit,
            "productionAnswerAccuracyMeasured":False,
            "claimsIndependentlyAdjudicated":False,
            "cases":results},ensure_ascii=False,indent=2),encoding="utf8")
    statuses=Counter(row["status"] for row in results)
    print("COMPLETE",len(results),dict(statuses),flush=True)

if __name__=="__main__":
    a=argparse.ArgumentParser()
    a.add_argument("--base-url", choices=["http://127.0.0.1:18080",
                                           "http://127.0.0.1:18081"],
                   default="http://127.0.0.1:18080")
    a.add_argument("--input-zip",required=True,type=Path)
    a.add_argument("--state",required=True,type=Path)
    a.add_argument("--output",required=True,type=Path)
    a.add_argument("--max-cases",type=int,default=12)
    a.add_argument("--candidate-limit",type=int,choices=[1,2,3,4,5,6],default=1)
    a.add_argument("--disposition",choices=["EXPLICITLY_DECIDABLE","NOT_SUPPORTED"],
                   default="EXPLICITLY_DECIDABLE")
    a.add_argument("--selection",choices=["STRATIFIED","ALL"],default="STRATIFIED")
    a.add_argument("--offset",type=int,default=0)
    a.add_argument("--family",type=str)
    args=a.parse_args()
    BASE=args.base_url
    run(args.input_zip,args.state,args.output,args.max_cases,args.candidate_limit,
        args.disposition,args.selection,args.offset,args.family)
