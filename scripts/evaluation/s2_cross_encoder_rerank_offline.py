#!/usr/bin/env python3
"""Offline second-stage multilingual cross-encoder relevance benchmark for S2.

Grounded in Sentence Transformers Retrieve & Re-Rank and the multilingual
Apache-2.0 cross-encoder/mmarco-mMiniLMv2-L12-H384-v1 model card.
The source-only human quote is scored AFTER inference, never used to rank.
No original, case, question, model output or quote is emitted in the receipt.
"""
from __future__ import annotations
import argparse
import collections
import csv
import hashlib
import importlib.util
import json
import math
import time
from pathlib import Path

BASE = Path(__file__).resolve().with_name("s2_bm25_original_window_benchmark.py")
SPEC = importlib.util.spec_from_file_location("bm25_offline", BASE)
S = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(S)
TOP_K = 12
REVISION = "1427fd652930e4ba29e8149678df786c240d8825"
# Public, pinned model assets. Fail closed if any cached file changes.
MODEL_SHA256 = {
    "config.json": "cc2cfe51aa3fd759d21d21acf5dfd6994aa67a3c9210636d22e143699d336c77",
    "model.safetensors": "5daeca2481a76b5976a2bdc32f0a78532b6716da4f8cd3ff59460ef8d2f359b4",
    "sentencepiece.bpe.model": "cfc8146abe2a0488e9e2a0c56de7952f7c11ab059eca145a0a727afce0db2865",
    "special_tokens_map.json": "378eb3bf733eb16e65792d7e3fda5b8a4631387ca04d2015199c4d4f22ae554d",
    "tokenizer.json": "62c24cdc13d4c9952d63718d6c9fa4c287974249e16b7ade6d5a85e7bbb75626",
    "tokenizer_config.json": "e7fbfbfa6347b4e414c1cee50d142e2c2f9a895dad68b068ae83a8b564c3837e",
}


def verify_public_model_bundle(model_dir: Path) -> None:
    for filename, expected_sha in MODEL_SHA256.items():
        path = model_dir / filename
        digest = hashlib.sha256()
        with path.open("rb") as stream:
            for block in iter(lambda: stream.read(4 * 1024 * 1024), b""):
                digest.update(block)
        if digest.hexdigest() != expected_sha:
            raise ValueError("PINNED_PUBLIC_RERANKER_BUNDLE_HASH_MISMATCH")



def stage1_windows(question: str, originals: dict[str, str],
                   exclusions: list[tuple[str, int, int]]) -> list[tuple[str,int,str]]:
    """BM25 and lexical candidate union; does not consume human labels/quotes."""
    terms = set(S.tokens(question))
    if not terms or len(question) > 2048 or len(terms) > 100:
        return []
    raw = []
    for sha, source in sorted(originals.items()):
        if not source or len(source) > 2_000_000:
            continue
        end_start = max(0, len(source) - S.WIDTH)
        starts = sorted(set([*range(0, end_start + 1, S.STEP), end_start]))
        for start in starts:
            end = min(len(source), start + S.WIDTH)
            if any(
                old_sha == sha and
                max(0,min(end, old_end)-max(start,old_start)) >=
                .75*min(end-start,old_end-old_start)
                for old_sha,old_start,old_end in exclusions
            ):
                continue
            text = source[start:end]
            counts = collections.Counter(S.tokens(text))
            overlap = len(terms.intersection(counts))
            if overlap < min(2, len(terms)):
                continue
            raw.append((sha,start,text,counts,overlap,max(1,sum(counts.values()))))
    if not raw:
        return []
    n = len(raw)
    avg = sum(row[5] for row in raw)/n
    df = collections.Counter()
    for row in raw:
        df.update(term for term in terms if term in row[3])
    scored=[]
    for sha,start,text,counts,overlap,length in raw:
        bm25 = sum(
            math.log(1+(n-df[term]+.5)/(df[term]+.5)) *
            counts[term]*(S.K1+1)/(counts[term]+S.K1*(1-S.B+S.B*length/avg))
            for term in terms if term in counts
        )
        scored.append((sha,start,text,overlap,bm25))
    lexical=sorted(scored,key=lambda x:(-x[3],x[0],x[1]))
    bm25=sorted(scored,key=lambda x:(-x[4],x[0],x[1]))
    chosen=[]
    # 6 from each independent first-stage signal, fixed before evaluation.
    for lane in (lexical, bm25):
        for sha,start,text,*_ in lane:
            if len(chosen) >= TOP_K:
                break
            if any(prev_sha == sha and
                   max(0,min(start+len(text), prev_start+len(prev_text)) -
                       max(start,prev_start)) >= .80*min(len(text),len(prev_text))
                   for prev_sha,prev_start,prev_text in chosen):
                continue
            chosen.append((sha,start,text))
            if len(chosen) == (TOP_K//2 if lane is lexical else TOP_K):
                break
    return chosen


class LocalCrossEncoder:
    def __init__(self, model_dir: Path):
        import os
        verify_public_model_bundle(model_dir)
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["TRANSFORMERS_OFFLINE"] = "1"
        import torch
        from transformers import AutoModelForSequenceClassification, AutoTokenizer
        self.torch=torch
        torch.set_num_threads(4)
        self.tokenizer=AutoTokenizer.from_pretrained(str(model_dir),local_files_only=True)
        self.model=AutoModelForSequenceClassification.from_pretrained(
            str(model_dir),local_files_only=True).eval().to("cpu")
        if self.model.config.num_labels != 1:
            raise ValueError("CROSS_ENCODER_UNEXPECTED_LOGIT_SHAPE")

    def scores(self, question: str, candidates: list[tuple[str,int,str]]) -> list[float]:
        result=[]
        with self.torch.inference_mode():
            for i in range(0,len(candidates),4):
                batch=candidates[i:i+4]
                values=self.tokenizer(
                    [question]*len(batch),[row[2] for row in batch],
                    padding=True,truncation=True,max_length=512,return_tensors="pt")
                logits=self.model(**values).logits.reshape(-1).tolist()
                if not all(math.isfinite(x) for x in logits):
                    raise ValueError("CROSS_ENCODER_NONFINITE_SCORE")
                result.extend(logits)
        return result


def benchmark(capture_path: Path, review_path: Path, output_path: Path,
              model_dir: Path | None, split: str) -> dict:
    if output_path.exists():
        raise ValueError("RERANK_RECEIPT_ALREADY_EXISTS")
    csv.field_size_limit(100_000_000)
    capture={}
    with capture_path.open(encoding="utf8") as stream:
        for line in stream:
            if line.strip():
                item=json.loads(line)
                if item["caseSha256"] in capture:
                    raise ValueError("DUPLICATE_CAPTURE")
                capture[item["caseSha256"]]=item
    with review_path.open(encoding="utf-8-sig", newline="") as stream:
        rows=list(csv.DictReader(stream))
    # Model is loaded only if an offline model directory was explicitly given.
    ranker=LocalCrossEncoder(model_dir) if model_dir is not None else None
    groups=collections.defaultdict(collections.Counter)
    started=time.monotonic()
    processed=0
    for r in rows:
        if r["source_answerability"] != "ANSWERABLE_EXPLICIT":
            continue
        key=r["case_sha256"]
        group="holdout" if int(key[:8],16)%5 == 0 else "development"
        if split != "all" and split != group:
            continue
        example=capture[key]
        if r["question"] != example["question"] or r["language"] != example["language"]:
            raise ValueError("REVIEW_IDENTITY_DRIFT")
        sources, excluded=S.validate_original_windows(example["passages"])
        quote=r["reviewer_evidence_quote"]
        if not quote or not any(quote in text for text in sources.values()):
            raise ValueError("REVIEW_EVIDENCE_NOT_IN_ORIGINAL")
        candidates=stage1_windows(example["question"],sources,excluded)
        before=any(quote in p["sourceText"] for p in example["passages"])
        oracle=before or any(quote in item[2] for item in candidates)
        lexfirst=before or bool(candidates and quote in candidates[0][2])
        selected_extra=False
        if ranker is not None and candidates:
            scores=ranker.scores(example["question"],candidates)
            index=max(range(len(scores)),key=lambda i:scores[i])
            selected_extra=quote in candidates[index][2]
        # No candidate means an unchanged baseline, not a missing evaluation row.
        reranked=(before or selected_extra) if ranker is not None else None
        for name in ("all",group,r["language"],f'{r["language"]}:{group}'):
            metrics=groups[name]
            metrics["cases"]+=1
            metrics["baseline"]+=int(before)
            metrics["first_stage_top1"]+=int(lexfirst)
            metrics["stage1_oracle_top12"]+=int(oracle)
            metrics["candidate_pairs"]+=len(candidates)
            metrics["no_candidates"]+=int(not candidates)
            metrics["first_stage_new_quote_hits"]+=int(not before and lexfirst)
            metrics["oracle_new_quote_hits"]+=int(not before and oracle)
            if reranked is not None:
                metrics["cross_encoder_top1"]+=int(reranked)
                metrics["cross_encoder_new_quote_hits"]+=int(not before and selected_extra)
                metrics["cross_encoder_measured"]+=1
        processed+=1
    result={
      "schema":"akp.s2.local-cross-encoder-stage1-v1",
      "split":split,
      "model":"cross-encoder/mmarco-mMiniLMv2-L12-H384-v1" if ranker else None,
      "modelRevision":REVISION if ranker else None,
      "candidateLimit":TOP_K,
      "sameOriginalUtf16Custody":True,
      "quotesUsedForRanking":False,
      "quotesUsedAfterPredictionOnly":True,
      "cases":processed,
      "seconds":round(time.monotonic()-started,1),
      "groups":{k:dict(v) for k,v in sorted(groups.items())},
      "answersGenerated":False,
      "productionAdmission":False,
    }
    output_path.write_text(json.dumps(result,indent=2),encoding="utf8")
    print(json.dumps(result))
    return result


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--capture",required=True,type=Path)
    parser.add_argument("--review",required=True,type=Path)
    parser.add_argument("--output",required=True,type=Path)
    parser.add_argument("--model-dir",type=Path)
    parser.add_argument("--split",choices=("all","development","holdout"),default="all")
    args=parser.parse_args()
    benchmark(args.capture,args.review,args.output,args.model_dir,args.split)

if __name__=="__main__":
    main()
