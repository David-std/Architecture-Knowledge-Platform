#!/usr/bin/env python3
"""Run real Haystack InMemoryBM25Retriever on frozen AKP-S2 SOURCE originals.

Haystack handles retrieval; captures and authorized SHA filters restrict scope.
Reviewers' quotes and verdicts are NOT available to retrieval; post-hoc diagnostics
do not count new, unreviewed passages as negative.
"""
from __future__ import annotations
import argparse
import collections
import csv
import hashlib
import importlib.util
import json
import math
import os
import statistics
import time
from pathlib import Path

os.environ["HAYSTACK_TELEMETRY_ENABLED"]="false"
os.environ["HF_HUB_OFFLINE"]="1"
os.environ["TRANSFORMERS_OFFLINE"]="1"

P=Path(__file__).resolve().parent
def load(name:str):
    spec=importlib.util.spec_from_file_location(name,P/(name+".py"))
    mod=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod
E=load("s2_multilingual_e5_offline")
R=load("s2_passage_relevance_review")

def checksum(path:Path)->str:
    return hashlib.sha256(path.read_bytes()).hexdigest()

def read_csv(path:Path)->list[dict]:
    csv.field_size_limit(100_000_000)
    with path.open(encoding="utf-8-sig",newline="") as handle:
        return list(csv.DictReader(handle))

def quantile(data:list[float],position:float)->float:
    if not data:return 0.0
    ordered=sorted(data)
    return round(ordered[math.ceil((len(ordered)-1)*position)],2)

def window_id(original_sha:str,start:int,end:int)->str:
    return hashlib.sha256(f"{original_sha}:{start}:{end}".encode("ascii")).hexdigest()

def select_only(captures:list[dict],verified_original_dir:Path)->tuple[list[dict],dict]:
    from importlib.metadata import version
    if version("haystack-ai")!="3.4.1":
        raise ValueError("PINNED_HAYSTACK_PACKAGE_VERSION_CHANGED")
    from haystack import Document
    from haystack.document_stores.in_memory import InMemoryDocumentStore
    from haystack.components.retrievers.in_memory import InMemoryBM25Retriever

    if len(captures)!=215 or len({c["caseSha256"] for c in captures})!=len(captures):
        raise ValueError("FROZEN_215_CAPTURE_DRIFT")
    originals=E.source_bundle(captures)
    if len(originals)!=12:
        raise ValueError("FROZEN_ORIGINAL_COUNT_DRIFT")
    for original_sha,text in originals.items():
        if checksum(verified_original_dir/(original_sha+".txt"))!=original_sha:
            raise ValueError("ORIGINAL_SHA256_FILE_MISMATCH")
        if (verified_original_dir/(original_sha+".txt")).read_bytes()!=text.encode("utf8"):
            raise ValueError("ORIGINAL_BYTES_NOT_CAPTURE_IDENTICAL")
    pool=E.windows(originals)
    if len(pool)!=2057:
        raise ValueError("FROZEN_SAME_WIDTH_SOURCE_WINDOW_COUNT_DRIFT")
    document_index={}
    documents=[]
    for idx,(original_sha,start,end,content) in enumerate(pool):
        ident=window_id(original_sha,start,end)
        if ident in document_index:
            raise ValueError("DUPLICATE_WINDOW_ID")
        document_index[ident]=idx
        documents.append(Document(id=ident,content=content,meta={
            "original_sha":original_sha,"start":start,"end":end}))
    store=InMemoryDocumentStore(bm25_algorithm="BM25L")
    started=time.perf_counter()
    number=store.write_documents(documents=documents)
    if number!=len(documents):
        raise ValueError("HAYSTACK_DOCUMENT_INDEX_COUNT_MISMATCH")
    index_seconds=time.perf_counter()-started
    retriever=InMemoryBM25Retriever(document_store=store)

    picks=[]
    timings=[]
    for n,case in enumerate(captures):
        allowed={p["originalSourceSha256"] for p in case["passages"]}
        authorized=E.candidate_ids(case,pool)
        eligible=set(authorized)
        own_count=sum(1 for entry in pool if entry[0] in allowed)
        started=time.perf_counter()
        raw=retriever.run(query=case["question"],top_k=own_count,
             filters={"field":"meta.original_sha","operator":"in",
                      "value":sorted(allowed)})["documents"]
        ms=(time.perf_counter()-started)*1000
        timings.append(ms)
        selected=None
        for document in raw:
            idx=document_index.get(document.id)
            if idx is None:
                raise ValueError("HAYSTACK_RETURNED_UNINDEXED_DOCUMENT")
            item=pool[idx]
            if item[0] not in allowed or document.content!=item[3]:
                raise ValueError("HAYSTACK_RETURNED_UNAUTHORIZED_OR_MUTATED_CONTENT")
            if idx not in eligible:
                continue
            selected=idx
            break
        # Haystack BM25 may return no matching documents, or only already
        # presented SOURCE spans. This is a genuine no-retrieval outcome;
        # never manufacture an unrelated fallback to inflate coverage.
        pick=None
        if selected is not None:
            sha,start,end,chunk=pool[selected]
            pick={"source_sha":sha,"start":start,"end":end,
                  "candidate_sha256":E.passage_key(case["caseSha256"],sha,start,end,chunk),
                  "passage_sha256":E.sha(chunk.encode("utf8")),
                  "content":chunk}
        picks.append({"case_sha256":case["caseSha256"],
                      "language":case["language"],
                      "question":case["question"],
                      "selected":pick,
                      "authorized_sha_count":len(allowed),
                      "eligible_window_count":len(eligible),
                      "retrieval_ms":round(ms,3)})
    stats={"framework":"haystack-ai",
           "algorithm":"InMemoryDocumentStore BM25L + InMemoryBM25Retriever",
           "haystack_version":"3.4.1",
           "case_count":len(captures),
           "verified_original_count":len(originals),
           "window_count":len(pool),
           "width_codepoints":E.WIDTH,"stride_codepoints":E.STRIDE,
           "index_seconds":round(index_seconds,2),
           "median_retrieval_ms":round(statistics.median(timings),2),
           "p95_retrieval_ms":quantile(timings,.95),
           "selected_cases":sum(p["selected"] is not None for p in picks),
           "filter":"ONLY_ORIGINAL_SHA_IN_CAPTURED_CONTEXT",
           "baseline_window_exclusion":"same 75-percent overlap exclusion as E5",
           "reviewer_labels_in_retrieval":False,
           "originals_not_sent_to_external_provider":True,
           "model_inference_executed":False,
           "production_admission":False}
    return picks,stats

def score_after_selection(captures:list[dict],picks:list[dict],
                          source_rows:list[dict],old_rows:list[dict],
                          new_rows:list[dict],whole_rows:list[dict],
                          originals_dir:Path)->tuple[dict,list[dict]]:
    indexed={r["case_sha256"]:r for r in source_rows}
    if len(indexed)!=215 or len(source_rows)!=215 or len(picks)!=215:
        raise ValueError("HUMAN_SOURCE_REVIEW_CASES_CHANGED")
    by_pool={r["candidate_sha256"]:r for r in whole_rows}
    if len(by_pool)!=len(whole_rows):
        raise ValueError("SOURCE_POOL_CANDIDATE_DUPLICATE")
    human={}
    for row in old_rows+new_rows:
        cid=row["candidate_sha256"]
        original_candidate=by_pool.get(cid)
        if original_candidate is None or any(
            row[name]!=original_candidate[name] for name in R.PROTECTED
        ):
            raise ValueError("REVIEWED_CANDIDATE_IMMUTABLE_FIELDS_CHANGED")
        if cid in human:
            raise ValueError("HUMAN_CANDIDATE_DUPLICATED")
        if row["relevance_verdict"] not in R.VERDICTS or cid not in by_pool:
            raise ValueError("MISSING_OR_CHANGED_HUMAN_VERDICT")
        human[cid]=row
    human_cases={r["case_sha256"] for r in human.values()}
    if len(human_cases)!=68:
        raise ValueError("FROZEN_68_HUMAN_CASES_CHANGED")
    counts=collections.defaultdict(collections.Counter)
    new_review=[]
    for case,pick in zip(captures,picks):
        caseid=case["caseSha256"]
        if pick["case_sha256"]!=caseid or caseid not in indexed:
            raise ValueError("CAPTURE_SOURCE_REVIEW_PICK_IDENTITY_DRIFT")
        src=indexed[caseid]
        if src["question"]!=case["question"] or src["language"]!=case["language"]:
            raise ValueError("SOURCE_REVIEW_QUESTION_DRIFT")
        quote=src["reviewer_evidence_quote"]
        source_answerable=src["source_answerability"]=="ANSWERABLE_EXPLICIT"
        if src["source_answerability"] not in ("ANSWERABLE_EXPLICIT","NOT_ANSWERABLE"):
            raise ValueError("SOURCE_REVIEW_LABEL_INVALID")
        if not quote or not any(quote in p["originalSourceText"] for p in case["passages"]):
            raise ValueError("EXACT_REVIEWER_QUOTE_NOT_IN_ORIGINAL")
        selected=pick["selected"]
        if selected is not None and selected["source_sha"] not in {
            p["originalSourceSha256"] for p in case["passages"]
        }:
            raise ValueError("HAYSTACK_CANDIDATE_OUTSIDE_AUTHORIZED_ORIGINALS")
        if selected is not None:
            origin=(originals_dir/(selected["source_sha"]+".txt")).read_bytes().decode("utf8")
            if origin[selected["start"]:selected["end"]]!=selected["content"]:
                raise ValueError("HAYSTACK_PASSAGE_NOT_LITERAL_ORIGINAL")
            if selected["candidate_sha256"]!=E.passage_key(
                caseid,selected["source_sha"],selected["start"],selected["end"],selected["content"]):
                raise ValueError("HAYSTACK_CANDIDATE_SHA_INVALID")
        baseline_hit=any(quote in p["sourceText"] for p in case["passages"])
        selected_hit=bool(selected and quote in selected["content"])
        for group in ("all",case["language"]):
            c=counts[group]
            c["cases"]+=1
            c["selected"]+=int(selected is not None)
            c["review_source_answerable"]+=int(source_answerable)
            if source_answerable:
                c["baseline_quote_hit"]+=int(baseline_hit)
                c["baseline_plus_haystack_quote_hit"]+=int(baseline_hit or selected_hit)
                c["haystack_quote_hit"]+=int(selected_hit)
        if caseid in human_cases:
            key=selected["candidate_sha256"] if selected else None
            reviewed=(human.get(key) if key else None)
            for group in ("reviewed","reviewed:"+case["language"]):
                c=counts[group]
                c["cases"]+=1
                c["haystack_candidate_human_judged"]+=int(reviewed is not None)
                c["haystack_candidate_direct_known"]+=int(
                    bool(reviewed and reviewed["relevance_verdict"]=="DIRECT_ANSWER"))
                c["haystack_candidate_partial_known"]+=int(
                    bool(reviewed and reviewed["relevance_verdict"]=="PARTIAL_EVIDENCE"))
            if selected and not reviewed:
                newrow={field:"" for field in R.FIELDS}
                original=(originals_dir/(selected["source_sha"]+".txt")).read_bytes().decode("utf8")
                newrow.update({
                    "case_sha256":caseid,
                    "language":case["language"],
                    "question":case["question"],
                    "candidate_sha256":selected["candidate_sha256"],
                    "original_sha256":selected["source_sha"],
                    "start_utf16":str(E.utf16_offset(original,selected["start"])),
                    "end_utf16":str(E.utf16_offset(original,selected["end"])),
                    "passage_sha256":selected["passage_sha256"],
                    "passage_text":selected["content"],
                })
                new_review.append(newrow)
    return {k:dict(v) for k,v in sorted(counts.items())},new_review

def run(args:argparse.Namespace)->dict:
    if args.output_dir.exists():
        raise ValueError("HAYSTACK_BENCHMARK_OUTPUT_ALREADY_EXISTS")
    args.output_dir.mkdir(parents=True)
    for queue,manifest,expected_complete in (
        (args.whole_queue,args.whole_manifest,False),
        (args.old_review,args.old_manifest,True),
        (args.new_review,args.new_manifest,True),
    ):
        review_status=R.validate(queue,args.originals,manifest,create=False)
        if review_status["complete"]!=expected_complete:
            raise ValueError("FROZEN_HUMAN_PASSAGE_REVIEW_STATE_CHANGED")
    captures=[json.loads(s) for s in args.capture.read_text(encoding="utf8").splitlines() if s]
    picks,stat=select_only(captures,args.originals)
    after,missing=score_after_selection(
        captures,picks,read_csv(args.source_review),
        read_csv(args.old_review),read_csv(args.new_review),
        R.load_rows(args.whole_queue),args.originals)
    receipt={"schema":"akp.s2.haystack-bm25-frozen-source-retrieval-v1",
             "experiment":"OFFLINE_HAYSTACK_REAL_RETRIEVER_ONLY",
             "stats":stat,"metrics":after,
             "unreviewed_selected_passages":len(missing),
             "human_passage_verdicts_filled_by_program":0,
             "quote_coverage_is_not_semantic_accuracy":True,
             "qwen_answer_generation_not_run":True,
             "human_answer_quality_not_retested":True,
             "production_admission":False,
             "input_sha256":{name:checksum(path) for name,path in
                            (("capture",args.capture),
                             ("source_review",args.source_review),
                             ("old_passage_review",args.old_review),
                             ("new_passage_review",args.new_review),
                             ("pool",args.whole_queue),
                             ("whole_manifest",args.whole_manifest),
                             ("old_manifest",args.old_manifest),
                             ("new_manifest",args.new_manifest))}}
    path=args.output_dir/"aggregate-only.json"
    path.write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
    with (args.output_dir/"blind-new-haystack-passages.csv").open(
        "w",encoding="utf-8-sig",newline="") as output:
        writer=csv.DictWriter(output,fieldnames=R.FIELDS)
        writer.writeheader()
        writer.writerows(missing)
    # Keep selected case mappings PRIVATE and separate from human-blind review.
    (args.output_dir/"private-method-selection.json").write_text(
        json.dumps([{"case_sha256":x["case_sha256"],
                     "candidate_sha256":x["selected"]["candidate_sha256"] if x["selected"] else None,
                     "original_source_sha":x["selected"]["source_sha"] if x["selected"] else None}
                    for x in picks],indent=2),encoding="utf8")
    print(json.dumps({"status":"HAYSTACK_BM25_REAL_RUN_COMPLETE",
                      "cases":stat["case_count"],
                      "windows":stat["window_count"],
                      "selected":stat["selected_cases"],
                      "metrics":after,
                      "needs_blind_review":len(missing),
                      "qwen_run":False,
                      "production_admission":False}))
    return receipt

def main():
    p=argparse.ArgumentParser()
    for name in ("capture","originals","source-review","old-review",
                 "new-review","whole-queue","old-manifest","new-manifest",
                 "whole-manifest","output-dir"):
        p.add_argument("--"+name.replace("_","-"),required=True,type=Path)
    a=p.parse_args()
    run(a)

if __name__=="__main__":
    main()
