#!/usr/bin/env python3
"""Finalize human-blind passage pool with the same lexical top-1 comparator.

Adds only verified original spans, never fills human verdicts or sees labels.
Produces a private strategy identity index kept separate from review queue.
"""
from __future__ import annotations
import argparse
import csv
import importlib.util
import json
from pathlib import Path

HERE=Path(__file__).resolve().parent
def load(name):
    spec=importlib.util.spec_from_file_location(name,HERE/(name+".py"))
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module
B=load("s2_bm25_original_window_benchmark")
E=load("s2_multilingual_e5_offline")
R=load("s2_cross_encoder_rerank_offline")
V=load("s2_passage_relevance_review")


def candidate(case_key,question,language,src,start,original,text):
    end=start+len(text)
    if original[start:end]!=text:
        raise ValueError("LEXICAL_CANDIDATE_NOT_LITERAL_ORIGINAL")
    row={field:"" for field in V.FIELDS}
    row.update({"case_sha256":case_key,"language":language,"question":question,
                "original_sha256":src,
                "start_utf16":str(E.utf16_offset(original,start)),
                "end_utf16":str(E.utf16_offset(original,end)),
                "passage_sha256":E.sha(text.encode("utf8")),
                "passage_text":text,
                "candidate_sha256":E.passage_key(case_key,src,start,end,text)})
    return row


def enrich(capture_path:Path,originals_dir:Path,queue:Path,
           selections_path:Path,identity_out:Path):
    if identity_out.exists():
        raise ValueError("STRATEGY_MAP_ALREADY_EXISTS")
    reviewed=V.load_rows(queue)
    if any(any(row[k] for k in
               ("relevance_verdict","supporting_literal_quote","reviewer_id","reviewer_notes"))
           for row in reviewed):
        raise ValueError("REVIEW_ALREADY_STARTED_REFUSE_REORDER")
    by_id={row["candidate_sha256"]:row for row in reviewed}
    case_selection={r["case_sha256"]:r for r in json.loads(selections_path.read_text(encoding="utf8"))}
    coverage=[]
    seen_cases=set()
    for line in capture_path.read_text(encoding="utf8").splitlines():
        if not line.strip():continue
        record=json.loads(line)
        key=record["caseSha256"]
        if key in seen_cases:
            raise ValueError("DUPLICATE_CASE_IN_CAPTURE")
        seen_cases.add(key)
        owned,excluded=B.validate_original_windows(record["passages"])
        lexical=R.stage1_windows(record["question"],owned,excluded)
        indexed=[]
        if lexical:
            src,start,text=lexical[0]
            row=candidate(key,record["question"],record["language"],
                          src,start,owned[src],text)
            by_id.setdefault(row["candidate_sha256"],row)
            indexed.append(row["candidate_sha256"])
        original_keys=[]
        for p in record["passages"]:
            src=p["originalSourceSha256"];text=p["sourceText"]
            start=B.utf16_to_python_index(owned[src],p["startUtf16"])
            row=candidate(key,record["question"],record["language"],
                          src,start,owned[src],text)
            original_keys.append(row["candidate_sha256"])
            if row["candidate_sha256"] not in by_id:
                raise ValueError("BASELINE_MISSING_FROM_BLIND_POOL")
        bm25_keys=[]
        picked=B.propose_bm25_window(record["question"],owned,excluded)
        if picked:
            src,text=picked
            # Match the same first literal occurrence used by the offline E5 pool.
            start=owned[src].find(text)
            row=candidate(key,record["question"],record["language"],
                          src,start,owned[src],text)
            bm25_keys.append(row["candidate_sha256"])
            if row["candidate_sha256"] not in by_id:
                raise ValueError("BM25_SELECTION_MISSING_FROM_REVIEW_POOL")
        if key not in case_selection:
            raise ValueError("MISSING_E5_PRIVATE_SELECTION")
        dense_keys=case_selection[key]["selected_dense"]
        if any(identifier not in by_id for identifier in dense_keys):
            raise ValueError("DENSE_SELECTION_MISSING_FROM_REVIEW_POOL")
        coverage.append({"case_sha256":key,
                         "original_baseline":list(dict.fromkeys(original_keys)),
                         "lexical_top1":indexed,
                         "bm25_top1":bm25_keys,
                         "multilingual_e5_top3":dense_keys})
    if len(coverage)!=len(case_selection):
        raise ValueError("SELECTION_COHORT_SIZE_MISMATCH")
    with queue.open("w",encoding="utf-8-sig",newline="") as target:
        writer=csv.DictWriter(target,fieldnames=V.FIELDS)
        writer.writeheader()
        for key in sorted(by_id):
            writer.writerow(by_id[key])
    identity_out.write_text(json.dumps({"schema":"akp.s2.private-method-map.v1",
                                        "cases":coverage},indent=2),encoding="utf8")
    print(json.dumps({"cases":len(coverage),"review_rows":len(by_id),
                      "new_candidates":len(by_id)-len(reviewed),
                      "human_labels_filled":0,"algorithm_identity_hidden_from_queue":True}))


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--capture",required=True,type=Path)
    p.add_argument("--source-dir",required=True,type=Path)
    p.add_argument("--queue",required=True,type=Path)
    p.add_argument("--dense-selections",required=True,type=Path)
    p.add_argument("--method-map",required=True,type=Path)
    a=p.parse_args()
    enrich(a.capture,a.source_dir,a.queue,a.dense_selections,a.method_map)

if __name__=="__main__":main()
