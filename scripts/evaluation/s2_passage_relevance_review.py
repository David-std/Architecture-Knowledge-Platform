#!/usr/bin/env python3
"""Prepare and validate private blind SOURCE passage relevance review.

The reviewer's judgments are never inferred or filled by this program.
Original question, source passage, SHA and UTF-16 offsets are immutable.
One label per candidate passage, not a whole-corpus truth assertion.
"""
from __future__ import annotations
import argparse
import collections
import csv
import hashlib
import json
from pathlib import Path

VERDICTS={"DIRECT_ANSWER","PARTIAL_EVIDENCE","RELATED_NOT_ANSWER",
          "IRRELEVANT","CONTRADICTS_QUESTION","UNCLEAR"}
PROTECTED=("case_sha256","language","question","candidate_sha256",
           "original_sha256","start_utf16","end_utf16",
           "passage_sha256","passage_text")
FIELDS=(*PROTECTED,"relevance_verdict","supporting_literal_quote",
        "reviewer_id","reviewer_notes")


def checksum(raw:bytes)->str:
    return hashlib.sha256(raw).hexdigest()


def load_rows(path:Path)->list[dict]:
    csv.field_size_limit(100_000_000)
    with path.open(encoding="utf-8-sig",newline="") as source:
        reader=csv.DictReader(source)
        if tuple(reader.fieldnames or ())!=FIELDS:
            raise ValueError("PRIVATE_REVIEW_SCHEMA_CHANGED")
        rows=list(reader)
    if not rows:
        raise ValueError("PRIVATE_REVIEW_EMPTY")
    return rows


def protected_hash(rows:list[dict])->str:
    normalized=[{name:row[name] for name in PROTECTED} for row in rows]
    return checksum(json.dumps(normalized,ensure_ascii=False,
                               sort_keys=True,separators=(",",":")).encode("utf8"))


def validate(queue:Path,original_dir:Path,manifest:Path,*,create:bool)->dict:
    rows=load_rows(queue)
    seen=set()
    originals={}
    outcome=collections.Counter()
    for row in rows:
        token=row["candidate_sha256"]
        if token in seen:
            raise ValueError("REVIEW_DUPLICATE_CANDIDATE_ID")
        seen.add(token)
        doc=row["original_sha256"]
        if doc not in originals:
            data=(original_dir/(doc+".txt")).read_bytes()
            if checksum(data)!=doc:
                raise ValueError("VERIFIED_ORIGINAL_SHA_CHANGED")
            originals[doc]=data.decode("utf8")
        text=originals[doc]
        start=int(row["start_utf16"]);end=int(row["end_utf16"])
        if start<0 or end<=start:
            raise ValueError("REVIEW_INVALID_ORIGINAL_OFFSET")
        # Do not silently round a split Unicode surrogate.
        start_py=len(text.encode("utf-16-le")[:start*2].decode("utf-16-le"))
        end_py=len(text.encode("utf-16-le")[:end*2].decode("utf-16-le"))
        span=text[start_py:end_py]
        if span!=row["passage_text"] or checksum(span.encode("utf8"))!=row["passage_sha256"]:
            raise ValueError("REVIEW_SOURCE_CUSTODY_INVALID")
        expected=checksum((row["case_sha256"]+":"+doc+":"+str(start_py)+":"+
                           str(end_py)+":"+row["passage_sha256"]).encode("ascii"))
        if token!=expected:
            raise ValueError("REVIEW_CANDIDATE_KEY_CHANGED")
        judgment=row["relevance_verdict"]
        if not judgment:
            if any(row[x] for x in ("supporting_literal_quote","reviewer_id","reviewer_notes")):
                raise ValueError("REVIEW_UNLABELED_ROW_HAS_REVIEW_FIELDS")
            outcome["pending"]+=1
            continue
        if judgment not in VERDICTS:
            raise ValueError("REVIEW_UNKNOWN_RELEVANCE_VERDICT")
        if not row["reviewer_id"].strip():
            raise ValueError("REVIEW_MISSING_HUMAN_REVIEWER")
        if judgment in ("DIRECT_ANSWER","PARTIAL_EVIDENCE"):
            quote=row["supporting_literal_quote"]
            if not quote or quote not in span:
                raise ValueError("REVIEW_LITERAL_QUOTE_REQUIRED")
        elif row["supporting_literal_quote"] and row["supporting_literal_quote"] not in span:
            raise ValueError("REVIEW_NONLITERAL_NOTE")
        outcome[judgment]+=1
    digest=protected_hash(rows)
    if create:
        if manifest.exists():
            raise ValueError("PRIVATE_REVIEW_MANIFEST_EXISTS")
        if outcome["pending"]!=len(rows):
            raise ValueError("CANNOT_SEAL_ALREADY_REVIEWED_QUEUE")
        manifest.write_text(json.dumps({
            "schema":"akp.s2.passage-human-review-freeze.v1",
            "protected_fields":PROTECTED,"row_count":len(rows),
            "protected_sha256":digest,"no_labels_filled_by_program":True,
            "whole_corpus_answerability_not_inferred":True,
        },indent=2),encoding="utf8")
    else:
        state=json.loads(manifest.read_text(encoding="utf8"))
        if state["protected_sha256"]!=digest or state["row_count"]!=len(rows):
            raise ValueError("PRIVATE_REVIEW_IMMUTABLE_COLUMNS_CHANGED")
    status={"schema":"akp.s2.passage-human-review-status.v1",
            "rows":len(rows),"originals":len(originals),
            "pending":outcome["pending"],"human_reviewed":len(rows)-outcome["pending"],
            "complete":outcome["pending"]==0,
            "counts":dict(outcome),
            "review_is_independent_not_machine_attested":True}
    print(json.dumps(status))
    return status


def priority(corpus_queue:Path, prior_review:Path, output:Path):
    if output.exists():
        raise ValueError("PRIORITY_QUEUE_ALREADY_EXISTS")
    full=load_rows(corpus_queue)
    with prior_review.open(encoding="utf-8-sig",newline="") as source:
        existing=list(csv.DictReader(source))
    positive_es=sorted(r["case_sha256"] for r in existing if
                       r["language"]=="es" and r["source_answerability"]=="ANSWERABLE_EXPLICIT")
    negative_es=sorted(r["case_sha256"] for r in existing if
                       r["language"]=="es" and r["source_answerability"]=="NOT_ANSWERABLE")
    negative_en=sorted(r["case_sha256"] for r in existing if
                       r["language"]=="en" and r["source_answerability"]=="NOT_ANSWERABLE")
    if len(positive_es)<24 or len(negative_es)<12 or len(negative_en)<12:
        raise ValueError("PRIORITY_SOURCE_REVIEW_COHORT_TOO_SMALL")
    selected=set(positive_es[:24]+negative_es[:12]+negative_en[:12])
    rows=[row for row in full if row["case_sha256"] in selected]
    if len(set(row["case_sha256"] for row in rows))!=48:
        raise ValueError("PRIORITY_48_CASES_INCOMPLETE")
    with output.open("w",encoding="utf-8-sig",newline="") as stream:
        writer=csv.DictWriter(stream,fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    # Human queue has no disposition, prior answers or selection algorithm labels.
    print(json.dumps({"priority_cases":48,"priority_rows":len(rows),
                      "algorithm_labels_in_queue":False,"review_filled":False}))


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--queue",required=True,type=Path)
    parser.add_argument("--originals",required=True,type=Path)
    parser.add_argument("--manifest",type=Path)
    parser.add_argument("--seal",action="store_true")
    parser.add_argument("--priority-review",type=Path)
    parser.add_argument("--priority-out",type=Path)
    args=parser.parse_args()
    if args.priority_review or args.priority_out:
        if not(args.priority_review and args.priority_out):
            parser.error("Priority needs both review paths")
        priority(args.queue,args.priority_review,args.priority_out)
    else:
        if not args.manifest:
            parser.error("A sealed manifest is required")
        validate(args.queue,args.originals,args.manifest,create=args.seal)

if __name__=="__main__":
    main()
