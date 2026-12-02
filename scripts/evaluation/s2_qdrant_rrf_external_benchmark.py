#!/usr/bin/env python3
"""Real Qdrant 1.16.2 in-memory hybrid RRF benchmark, frozen private S2 corpus.

E5 is the existing pinned multilingual model. Sparse input uses explicitly
documented offline BM25 weights; Qdrant performs actual sparse/dense retrieval
and RRF fusion. No source material is sent to a network service. Human
quotes/labels are consulted ONLY after selections have been frozen.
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
import re
import statistics
import time
import unicodedata
from pathlib import Path
import numpy as np
from qdrant_client import QdrantClient,models
from importlib.metadata import version

os.environ["HF_HUB_OFFLINE"]="1"
os.environ["TRANSFORMERS_OFFLINE"]="1"
HERE=Path(__file__).resolve().parent

def import_script(name:str):
    spec=importlib.util.spec_from_file_location(name,HERE/(name+".py"))
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
    return m

E=import_script("s2_multilingual_e5_offline")
R=import_script("s2_passage_relevance_review")
H=import_script("s2_haystack_bm25_external_benchmark")

def tokenize(text:str)->list[str]:
    value=unicodedata.normalize("NFKD",text.casefold())
    value="".join(c for c in value if unicodedata.category(c)!="Mn")
    return re.findall(r"[^\W_]+",value,flags=re.UNICODE)

def sparse_inputs(texts:list[str])->tuple[list[models.SparseVector],dict[str,int],dict[str,float]]:
    # Deterministic BM25 document-term weighting. Query weights are binary.
    # Qdrant does exact sparse dot products; it does NOT learn or compute this
    # weighting itself, and we do NOT claim this equals Qdrant server BM25.
    corpus=[collections.Counter(tokenize(s)) for s in texts]
    if not corpus:raise ValueError("EMPTY_SPARSE_CORPUS")
    df=collections.Counter(term for doc in corpus for term in doc)
    vocab={term:i for i,term in enumerate(sorted(df))}
    average=sum(sum(doc.values()) for doc in corpus)/len(corpus)
    if average<=0:raise ValueError("EMPTY_SPARSE_TOKENIZATION")
    idf={term:math.log(1+(len(corpus)-count+0.5)/(count+0.5))
         for term,count in df.items()}
    k1,b=1.5,0.75
    result=[]
    for bag in corpus:
        length=sum(bag.values())
        weights={vocab[t]:idf[t]*(k1+1)*f/(f+k1*(1-b+b*length/average))
                 for t,f in bag.items()}
        idx=sorted(weights)
        result.append(models.SparseVector(indices=idx,values=[weights[x] for x in idx]))
    return result,vocab,idf

def sparse_query(question:str,vocab:dict[str,int])->models.SparseVector:
    indices=sorted({vocab[t] for t in tokenize(question) if t in vocab})
    return models.SparseVector(indices=indices,values=[1.]*len(indices))

def qdrant_rank(client:QdrantClient,question_embedding:np.ndarray,
                sparse:models.SparseVector,allowed:list[str],
                own_count:int)->list[int]:
    allowed=sorted(set(allowed))
    if not allowed or own_count<1:return []
    filters=models.Filter(must=[models.FieldCondition(
        key="original_sha",match=models.MatchAny(any=allowed))])
    prefetch=[models.Prefetch(query=question_embedding.astype(float).tolist(),
                             using="dense",filter=filters,limit=own_count)]
    if sparse.indices:
        prefetch.append(models.Prefetch(query=sparse,using="sparse",
                                       filter=filters,limit=own_count))
    if len(prefetch)==1:
        query=models.FusionQuery(fusion=models.Fusion.RRF)
    else:
        query=models.FusionQuery(fusion=models.Fusion.RRF)
    points=client.query_points(
        collection_name="akp_source_frozen",
        prefetch=prefetch,
        query=query,
        limit=own_count,with_payload=True).points
    indices=[]
    for point in points:
        payload=point.payload or {}
        if payload.get("original_sha") not in allowed:
            raise ValueError("QDRANT_CROSS_SCOPE_SOURCE_LEAK")
        idx=payload.get("window_index")
        if not isinstance(idx,int) or idx in indices:
            raise ValueError("QDRANT_UNEXPECTED_OR_DUPLICATE_INDEX")
        indices.append(idx)
    return indices

def benchmark(captures:list[dict],originals_dir:Path,model_dir:Path,
              output_dir:Path,review_rows:list[dict])->dict:
    if output_dir.exists():raise ValueError("QDRANT_BENCHMARK_OUTPUT_EXISTS")
    if version("qdrant-client")!="1.16.2":
        raise ValueError("QDRANT_LIBRARY_VERSION_NOT_PINNED")
    if len(captures)!=215 or len({r["caseSha256"] for r in captures})!=215:
        raise ValueError("FROZEN_S2_CAPTURES_NOT_215")
    originals=E.source_bundle(captures)
    if len(originals)!=12:raise ValueError("FROZEN_ORIGINAL_COUNT_DRIFT")
    for sha,body in originals.items():
        if H.checksum(originals_dir/(sha+".txt"))!=sha:
            raise ValueError("ORIGINAL_FILE_HASH_MISMATCH")
        if (originals_dir/(sha+".txt")).read_bytes()!=body.encode("utf8"):
            raise ValueError("ORIGINAL_FILE_BYTES_DIFFER")
    pool=E.windows(originals)
    if len(pool)!=2057:raise ValueError("FROZEN_ORIGINAL_WINDOW_COUNT_DRIFT")
    labels={r["case_sha256"]:r for r in review_rows}
    if len(labels)!=215:raise ValueError("HUMAN_REVIEW_CASE_COUNT_DRIFT")
    # No human review field is read above this point until all method choices freeze.
    start=time.perf_counter()
    e5=E.LocalE5(model_dir)
    vectors=e5.embed([w[3] for w in pool],"passage: ",batch=16)
    qvectors=e5.embed([c["question"] for c in captures],"query: ",batch=16)
    if vectors.shape!=(2057,384) or qvectors.shape!=(215,384):
        raise ValueError("DENSE_VECTOR_DIMENSION_DRIFT")
    embeddings_seconds=round(time.perf_counter()-start,2)
    sparse,vocab,df=sparse_inputs([w[3] for w in pool])
    client=QdrantClient(":memory:")
    client.create_collection(
        collection_name="akp_source_frozen",
        vectors_config={"dense":models.VectorParams(size=384,distance=models.Distance.COSINE)},
        sparse_vectors_config={"sparse":models.SparseVectorParams()})
    # Explicit provenance bound: index payload is an immutable original window.
    indexed_at=time.perf_counter()
    for cursor in range(0,len(pool),64):
        points=[]
        for idx in range(cursor,min(cursor+64,len(pool))):
            sha,start_pos,end_pos,body=pool[idx]
            points.append(models.PointStruct(
                id=idx+1,vector={
                    "dense":vectors[idx].tolist(),
                    "sparse":sparse[idx]},
                payload={"original_sha":sha,"start":start_pos,
                         "end":end_pos,"window_index":idx}))
        client.upsert(collection_name="akp_source_frozen",points=points,wait=True)
    if client.count("akp_source_frozen",exact=True).count!=2057:
        raise ValueError("QDRANT_INDEXED_WINDOWS_NOT_2057")
    index_seconds=round(time.perf_counter()-indexed_at,2)
    picks=[];ms=[]
    for k,case in enumerate(captures):
        allowed={p["originalSourceSha256"] for p in case["passages"]}
        eligible=set(E.candidate_ids(case,pool))
        own_count=sum(p[0] in allowed for p in pool)
        started=time.perf_counter()
        ranked=qdrant_rank(client,qvectors[k],sparse_query(case["question"],vocab),
                           list(allowed),own_count)
        elapsed=(time.perf_counter()-started)*1000
        ms.append(elapsed)
        selected=next((idx for idx in ranked if idx in eligible),None)
        pick=None
        if selected is not None:
            orig,left,right,text=pool[selected]
            if orig not in allowed or (originals[orig][left:right]!=text):
                raise ValueError("FROZEN_WINDOW_AUTHORIZATION_OR_SPAN_MISMATCH")
            pick={"source_sha":orig,"start":left,"end":right,
                  "candidate_sha256":E.passage_key(case["caseSha256"],orig,left,right,text),
                  "passage_sha256":E.sha(text.encode("utf8")),
                  "content":text}
        picks.append({"case_sha256":case["caseSha256"],"language":case["language"],
                      "question":case["question"],"selected":pick,
                      "eligible_window_count":len(eligible),
                      "retrieval_ms":round(elapsed,3)})
    # Quotes and verdicts are only inspected AFTER every Qdrant result is frozen.
    aggregate=collections.defaultdict(collections.Counter)
    misses=[]
    for case,choice in zip(captures,picks):
        row=labels.get(case["caseSha256"])
        if row is None or row["question"]!=case["question"] or row["language"]!=case["language"]:
            raise ValueError("FROZEN_REVIEW_QUESTION_IDENTITY")
        if row["source_answerability"] not in ("ANSWERABLE_EXPLICIT","NOT_ANSWERABLE"):
            raise ValueError("FROZEN_SOURCE_ANSWERABILITY_INVALID")
        quote=row["reviewer_evidence_quote"]
        if not quote or not any(quote in p["originalSourceText"] for p in case["passages"]):
            raise ValueError("SOURCE_REVIEW_LITERAL_QUOTE_INVALID")
        positive=row["source_answerability"]=="ANSWERABLE_EXPLICIT"
        baseline=any(quote in p["sourceText"] for p in case["passages"])
        selected=choice["selected"]
        hit=bool(selected and quote in selected["content"])
        for group in ("all",case["language"]):
            c=aggregate[group];c["cases"]+=1;c["selected"]+=int(selected is not None)
            if positive:
                c["source_answerable"]+=1
                c["baseline_quote_coverage"]+=int(baseline)
                c["qdrant_hybrid_quote_coverage"]+=int(baseline or hit)
                c["qdrant_added_window_quote_coverage"]+=int(hit)
    result={
        "schema":"akp.s2.real-qdrant-local-hybrid-frozen-215.v1",
        "framework":"qdrant-client","version":version("qdrant-client"),
        "query":"dense E5 + offline BM25-weighted sparse, Qdrant-native RRF",
        "sparse_weight_source":"deterministic local BM25 k1=1.5 b=0.75 IDF fixed over 2057 windows (not Qdrant BM25 server)",
        "local_qdrant_mode":True,
        "frozen_captured_questions":215,
        "frozen_authorized_originals":12,
        "frozen_1100_codepoint_windows":2057,
        "embedding_seconds":embeddings_seconds,
        "qdrant_upsert_seconds":index_seconds,
        "retrieval_p50_ms":round(statistics.median(ms),2),
        "retrieval_p95_ms":H.quantile(ms,.95),
        "selected_cases":sum(x["selected"] is not None for x in picks),
        "groups":{key:dict(val) for key,val in sorted(aggregate.items())},
        "source_originals_private":True,
        "human_labels_consulted_after_selection":True,
        "writer_inference_executed":False,
        "no_unreviewed_candidate_assumed_irrelevant":True,
        "production_admission":False}
    output_dir.mkdir(parents=True)
    (output_dir/"aggregate-only.json").write_text(json.dumps(result,indent=2)+"\n",encoding="utf8")
    (output_dir/"private-method-selection.json").write_text(json.dumps([
        {"case_sha256":row["case_sha256"],"candidate_sha256":
         row["selected"]["candidate_sha256"] if row["selected"] else None}
        for row in picks],indent=2)+"\n",encoding="utf8")
    print(json.dumps({"status":"REAL_QDRANT_LOCAL_RRF_COMPLETE",
                      "groups":result["groups"],"retrieval_p50_ms":result["retrieval_p50_ms"],
                      "retrieval_p95_ms":result["retrieval_p95_ms"],
                      "embedding_seconds":embeddings_seconds,
                      "qdrant_upsert_seconds":index_seconds,
                      "production_admission":False}))
    return result

def main():
    p=argparse.ArgumentParser()
    for name in ("capture","originals","source-review","model-dir","output-dir"):
        p.add_argument("--"+name,required=True,type=Path)
    a=p.parse_args()
    records=[json.loads(line) for line in a.capture.read_text(encoding="utf8").splitlines() if line]
    benchmark(records,a.originals,a.model_dir,a.output_dir,H.read_csv(a.source_review))
if __name__=="__main__":main()
