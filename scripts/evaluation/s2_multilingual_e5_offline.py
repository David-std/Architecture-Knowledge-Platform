#!/usr/bin/env python3
"""Pinned, offline multilingual-E5 SOURCE passage experiment.

Uses only authenticated, originally captured SOURCE originals and question text
to choose passages. Existing human quotes are consulted AFTER ranking, only
for a conditional literal-coverage diagnostic. Writes private review material
locally; never writes human relevance or support verdicts.
"""
from __future__ import annotations
import argparse
import collections
import csv
import hashlib
import importlib.util
import json
import os
import time
from pathlib import Path

import numpy as np

MODULE = Path(__file__).with_name("s2_bm25_original_window_benchmark.py")
SPEC = importlib.util.spec_from_file_location("s2_original_custody", MODULE)
assert SPEC and SPEC.loader
S = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(S)
MODEL_REVISION = "614241f622f53c4eeff9890bdc4f31cfecc418b3"
WIDTH, STRIDE, MAX_TOKENS = 1100, 330, 512
ALGORITHM = "e5-small-question-vs-original-window-v1"
MODEL_SHA256 = {
    "config.json": "69137736cab8b8903a07fe8afaafdda25aac55415a12a55d1bffa9f581abf959",
    "model.safetensors": "1a55775f53449dac10a2bcbc312469fac40b96d53198c407081a831f81c98477",
    "sentencepiece.bpe.model": "cfc8146abe2a0488e9e2a0c56de7952f7c11ab059eca145a0a727afce0db2865",
    "special_tokens_map.json": "d05497f1da52c5e09554c0cd874037a083e1dc1b9cfd48034d1c717f1afc07a7",
    "tokenizer.json": "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
    "tokenizer_config.json": "a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b",
}


def verify_public_model_bundle(local_dir:Path) -> None:
    for name,expected in MODEL_SHA256.items():
        digest=hashlib.sha256()
        with (local_dir/name).open("rb") as stream:
            for block in iter(lambda:stream.read(4*1024*1024),b""):
                digest.update(block)
        if digest.hexdigest()!=expected:
            raise ValueError("E5_PINNED_PUBLIC_MODEL_HASH_MISMATCH")


ALLOWED_LABELS = ("DIRECT_ANSWER", "PARTIAL_EVIDENCE", "RELATED_NOT_ANSWER",
                  "IRRELEVANT", "CONTRADICTS_QUESTION", "UNCLEAR")


def sha(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def source_bundle(captures: list[dict]) -> dict[str,str]:
    originals = {}
    for record in captures:
        owned, _ = S.validate_original_windows(record["passages"])
        for key, content in owned.items():
            if key in originals and originals[key] != content:
                raise ValueError("ORIGINAL_HASH_COLLISION")
            originals[key] = content
    return originals


def windows(originals: dict[str,str]) -> list[tuple[str,int,int,str]]:
    result=[]
    for key, text in sorted(originals.items()):
        end_start=max(0,len(text)-WIDTH)
        starts=sorted(set([*range(0,end_start+1,STRIDE),end_start]))
        for start in starts:
            end=min(start+WIDTH,len(text))
            chunk=text[start:end]
            if chunk.strip():
                result.append((key,start,end,chunk))
    return result


def verified_exclusions(record: dict) -> list[tuple[str,int,int]]:
    _, span_index = S.validate_original_windows(record["passages"])
    return span_index


def overlap(a: tuple[str,int,int,str], b: tuple[str,int,int]) -> bool:
    key,start,end,_=a
    previous_key,left,right=b
    overlap_length=max(0,min(end,right)-max(start,left))
    return key==previous_key and overlap_length>=.75*min(end-start,right-left)


def candidate_ids(record:dict, pool:list[tuple[str,int,int,str]]) -> list[int]:
    originals = {p["originalSourceSha256"] for p in record["passages"]}
    excluded=verified_exclusions(record)
    return [index for index,item in enumerate(pool)
            if item[0] in originals and
            not any(overlap(item,old) for old in excluded)]


def utf16_offset(original: str, pos: int) -> int:
    return len(original[:pos].encode("utf-16-le"))//2


def passage_key(case_key: str, src: str, start: int, end: int, body: str) -> str:
    return sha((case_key+":"+src+":"+str(start)+":"+str(end)+":"+sha(body.encode("utf8"))).encode("ascii"))


class LocalE5:
    def __init__(self, local_dir:Path):
        verify_public_model_bundle(local_dir)
        os.environ["HF_HUB_OFFLINE"]="1"
        os.environ["TRANSFORMERS_OFFLINE"]="1"
        import torch
        from transformers import AutoTokenizer, AutoModel
        self.torch=torch
        torch.set_num_threads(4)
        self.tokenizer=AutoTokenizer.from_pretrained(local_dir,local_files_only=True)
        self.model=AutoModel.from_pretrained(local_dir,local_files_only=True).eval().cpu()

    def embed(self, texts:list[str], prefix:str, batch:int=16)->np.ndarray:
        import torch.nn.functional as F
        vectors=[]
        with self.torch.inference_mode():
            for cursor in range(0,len(texts),batch):
                current=[prefix+text for text in texts[cursor:cursor+batch]]
                tokens=self.tokenizer(current,max_length=MAX_TOKENS,
                                      padding=True,truncation=True,return_tensors="pt")
                prediction=self.model(**tokens).last_hidden_state
                mask=tokens["attention_mask"]
                weighted=prediction.masked_fill(~mask[...,None].bool(),0.0)
                pooled=weighted.sum(dim=1)/mask.sum(dim=1)[...,None]
                normalized=F.normalize(pooled,p=2,dim=1).cpu().numpy()
                if not np.isfinite(normalized).all():
                    raise ValueError("NONFINITE_DENSE_EMBEDDING")
                vectors.append(normalized.astype(np.float32))
        return np.concatenate(vectors) if vectors else np.empty((0,384),dtype=np.float32)


def read_capture_and_review(capture_path:Path,review_path:Path):
    captures=[]
    cases=set()
    for line in capture_path.read_text(encoding="utf8").splitlines():
        if not line: continue
        record=json.loads(line)
        if record["caseSha256"] in cases:
            raise ValueError("DUPLICATE_CAPTURE")
        cases.add(record["caseSha256"])
        captures.append(record)
    csv.field_size_limit(100_000_000)
    with review_path.open(encoding="utf-8-sig",newline="") as handle:
        reviews=list(csv.DictReader(handle))
    indexed={}
    for row in reviews:
        key=row["case_sha256"]
        if key in indexed or key not in cases:
            raise ValueError("REVIEW_CASE_DUPLICATE_OR_UNKNOWN")
        indexed[key]=row
    if len(indexed)!=len(captures):
        raise ValueError("INCOMPLETE_SOURCE_REVIEW_ALIGNMENT")
    return captures,indexed


def compare(capture_path:Path,review_path:Path,model_path:Path,output_dir:Path,
            *, write_review:bool=True)->dict:
    if output_dir.exists():
        raise ValueError("DENSE_EVALUATION_OUTPUT_ALREADY_EXISTS")
    output_dir.mkdir(parents=True)
    captures,review=read_capture_and_review(capture_path,review_path)
    originals=source_bundle(captures)
    pool=windows(originals)
    model=LocalE5(model_path)
    started=time.perf_counter()
    passage_vectors=model.embed([item[3] for item in pool],"passage: ",batch=16)
    query_vectors=model.embed([item["question"] for item in captures],"query: ",batch=16)
    if passage_vectors.shape[0]!=len(pool) or query_vectors.shape[0]!=len(captures):
        raise ValueError("EMBEDDING_COUNT_MISMATCH")
    metrics=collections.defaultdict(collections.Counter)
    selections=[]
    queue_map={}
    for index,case in enumerate(captures):
        key=case["caseSha256"]
        judge=review[key]
        if judge["question"]!=case["question"] or judge["language"]!=case["language"]:
            raise ValueError("SOURCE_REVIEW_IDENTITY_DRIFT")
        ids=candidate_ids(case,pool)
        selected=sorted(ids,key=lambda idx:(-float(query_vectors[index]@passage_vectors[idx]),
                                             pool[idx][0],pool[idx][1]))[:3]
        # Lexical comparator uses the same verified originals, exclusions,
        # and fixed 1100-character supplemental context budget.
        owned,_=S.validate_original_windows(case["passages"])
        lexical=S.propose_bm25_window(case["question"],owned,verified_exclusions(case))
        direct=judge["source_answerability"]=="ANSWERABLE_EXPLICIT"
        quote=judge["reviewer_evidence_quote"] if direct else ""
        if direct and (not quote or not any(quote in source for source in owned.values())):
            raise ValueError("SOURCE_REVIEW_QUOTE_NOT_LITERAL")
        before=bool(quote and any(quote in p["sourceText"] for p in case["passages"]))
        dense_hit=bool(selected and quote and quote in pool[selected[0]][3])
        bm25_hit=bool(lexical and quote and quote in lexical[1])
        if direct:
            partition="holdout" if int(key[:8],16)%5==0 else "development"
            for group in ("all",case["language"],partition,case["language"]+":"+partition):
                m=metrics[group]
                m["answerable"]+=1
                m["baseline_literal"]+=int(before)
                m["bm25_literal_union"]+=int(before or bm25_hit)
                m["dense_literal_union"]+=int(before or dense_hit)
                m["dense_top3_oracle_union"]+=int(before or any(quote in pool[i][3] for i in selected))
                m["new_dense_hits"]+=int(not before and dense_hit)
                m["dense_no_candidates"]+=int(not selected)
        if write_review:
            # The reviewer receives a single shuffled union of baseline,
            # BM25 and top semantic candidates, with algorithm identities hidden.
            candidates={}
            for original_passage in case["passages"]:
                src=original_passage["originalSourceSha256"]
                source=owned[src]
                a=S.utf16_to_python_index(source,original_passage["startUtf16"])
                b=S.utf16_to_python_index(source,original_passage["endUtf16"])
                candidates[(src,a,b)]=original_passage["sourceText"]
            if lexical:
                src,fragment=lexical
                source=owned[src]
                pos=source.find(fragment)
                if pos<0:raise ValueError("BM25_CANDIDATE_NOT_ORIGINAL")
                candidates[(src,pos,pos+len(fragment))]=fragment
            for idx in selected:
                src,a,b,fragment=pool[idx]
                candidates[(src,a,b)]=fragment
            for (src,a,b),text in candidates.items():
                if owned[src][a:b]!=text:
                    raise ValueError("REVIEW_CANDIDATE_CUSTODY_MISMATCH")
                identity=passage_key(key,src,a,b,text)
                queue_map[identity]={
                    "case_sha256":key, "language":case["language"],
                    "question":case["question"],"candidate_sha256":identity,
                    "original_sha256":src,
                    "start_utf16":utf16_offset(owned[src],a),
                    "end_utf16":utf16_offset(owned[src],b),
                    "passage_sha256":sha(text.encode("utf8")),
                    "passage_text":text,
                    "relevance_verdict":"","supporting_literal_quote":"",
                    "reviewer_id":"","reviewer_notes":""}
        selections.append({"case_sha256":key,
                           "selected_dense": [
                               passage_key(key,pool[i][0],pool[i][1],pool[i][2],pool[i][3])
                               for i in selected],
                           "candidate_count":len(ids)})
    result={"schema":"akp.s2.multilingual-e5-offline.v1",
            "model":"intfloat/multilingual-e5-small",
            "model_revision":MODEL_REVISION,
            "window_codepoints":WIDTH,"stride_codepoints":STRIDE,
            "input_truncation_tokens":MAX_TOKENS,
            "capture_cases":len(captures),"unique_originals":len(originals),
            "embedded_original_windows":len(pool),
            "offline_evaluation_wall_seconds_excluding_model_init":round(time.perf_counter()-started,1),
            "groups":{k:dict(v) for k,v in sorted(metrics.items())},
            "automatic_semantic_verdicts":0,
            "human_review_completed":False,
            "source_quotes_used_for_ranking":False,
            "full_corpus_answerability_certified":False,
            "production_admission":False}
    (output_dir/"aggregate-only.json").write_text(json.dumps(result,indent=2),encoding="utf8")
    (output_dir/"private-selection-keys.json").write_text(json.dumps(selections,indent=2),encoding="utf8")
    if write_review:
        originals_dir=output_dir/"verified_originals"
        originals_dir.mkdir()
        for original_sha,full in sorted(originals.items()):
            (originals_dir/(original_sha+".txt")).write_bytes(full.encode("utf8"))
        output=output_dir/"blind-passage-relevance-review.csv"
        headers=["case_sha256","language","question","candidate_sha256",
                 "original_sha256","start_utf16","end_utf16",
                 "passage_sha256","passage_text","relevance_verdict",
                 "supporting_literal_quote","reviewer_id","reviewer_notes"]
        with output.open("w",encoding="utf-8-sig",newline="") as stream:
            writer=csv.DictWriter(stream,fieldnames=headers)
            writer.writeheader()
            for identity in sorted(queue_map):
                writer.writerow(queue_map[identity])
        result["private_blind_review_rows"]=len(queue_map)
        (output_dir/"aggregate-only.json").write_text(json.dumps(result,indent=2),encoding="utf8")
    print(json.dumps(result,ensure_ascii=False))
    return result


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--capture",required=True,type=Path)
    parser.add_argument("--review",required=True,type=Path)
    parser.add_argument("--model-dir",required=True,type=Path)
    parser.add_argument("--output-dir",required=True,type=Path)
    options=parser.parse_args()
    compare(options.capture,options.review,options.model_dir,options.output_dir)

if __name__=="__main__":
    main()
