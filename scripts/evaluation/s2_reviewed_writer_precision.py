#!/usr/bin/env python3
"""Source-custody-checked S2 answer precision from completed private human reviews.

Scores ONLY the reviewed, captured Writer run; never transfers claim verdicts
to another run merely because its question hash is identical. Writes aggregate
metrics, denominators, Wilson intervals and file hashes, never private text.
"""
from __future__ import annotations
import argparse
import collections
import csv
import hashlib
import json
import math
import re
from pathlib import Path

def sha(raw:bytes)->str:
    return hashlib.sha256(raw).hexdigest()

def read_rows(path:Path)->list[dict]:
    csv.field_size_limit(100_000_000)
    with path.open(encoding="utf-8-sig",newline="") as fd:
        return list(csv.DictReader(fd))

def group_by(rows:list[dict],field:str)->dict[str,list[dict]]:
    result=collections.defaultdict(list)
    for row in rows:
        result[row[field]].append(row)
    return dict(result)

def utf16_slice(s:str,start:int,end:int)->str:
    data=s.encode("utf-16-le")
    if not 0<=start<end<=len(data)//2:
        raise ValueError("SOURCE_UTF16_SPAN_OUT_OF_BOUNDS")
    try:
        return data[start*2:end*2].decode("utf-16-le")
    except UnicodeDecodeError as exc:
        raise ValueError("SOURCE_UTF16_SPLITS_SURROGATE") from exc

def wilson(success:int,total:int)->dict|None:
    if total==0:return None
    z=1.959963984540054
    p=success/total
    denominator=1+z*z/total
    mean=(p+z*z/(2*total))/denominator
    delta=z*math.sqrt((p*(1-p)+z*z/(4*total))/total)/denominator
    return {"numerator":success,"denominator":total,
            "percent":round(100*p,2),
            "wilson95_lower_percent":round(100*(mean-delta),2),
            "wilson95_upper_percent":round(100*(mean+delta),2)}

def validate_and_measure(capture_path:Path,source_path:Path,claim_path:Path,
                         replay_paths:list[Path],out:Path)->dict:
    if out.exists():
        raise ValueError("REVIEWED_PRECISION_RECEIPT_EXISTS")
    captures=[json.loads(line) for line in capture_path.read_text(encoding="utf8").splitlines() if line.strip()]
    if not captures:raise ValueError("EMPTY_CAPTURE")
    source_review=read_rows(source_path)
    claim_review=read_rows(claim_path)
    source_index=group_by(source_review,"case_sha256")
    claim_index=group_by(claim_review,"case_sha256")
    capture_index=group_by(captures,"caseSha256")
    keys=set(capture_index)
    if (keys!=set(source_index) or keys!=set(claim_index) or
        any(len(v)!=1 for v in capture_index.values()) or
        any(len(v)!=1 for v in source_index.values())):
        raise ValueError("CAPTURE_AND_REVIEW_CASE_SET_DRIFT")
    if len(captures)!=215:
        raise ValueError("FROZEN_REVIEW_COHORT_SIZE_CHANGED")
    metrics=collections.defaultdict(collections.Counter)
    source_labels={}
    writer_by_key={}
    reviewed_statements=0
    for key in sorted(keys):
        capture=capture_index[key][0]
        source_row=source_index[key][0]
        claims=claim_index[key]
        lang=capture["language"]
        if (not re.fullmatch("[a-f0-9]{64}",key) or lang not in ("en","es")
            or source_row["case_sha256"]!=key
            or source_row["language"]!=lang
            or source_row["question"]!=capture["question"]
            or source_row["review_scope"]!="PRESENTED_ORIGINALS_NOT_ENTIRE_CORPUS"):
            raise ValueError("SOURCE_REVIEW_IDENTITY_MISMATCH")
        if (not source_row["independent_reviewer_id"].strip() or
            not source_row["reviewed_at_utc"].strip()):
            raise ValueError("SOURCE_REVIEWER_ATTESTATION_MISSING")
        originals={}
        citations={}
        for passage in capture["passages"]:
            original=passage["originalSourceText"]
            digest=passage["originalSourceSha256"]
            if sha(original.encode("utf8"))!=digest:
                raise ValueError("ORIGINAL_SHA_INVALID")
            if utf16_slice(original,passage["startUtf16"],passage["endUtf16"])!=passage["sourceText"]:
                raise ValueError("ORIGINAL_SOURCE_SPAN_DRIFT")
            if digest in originals and originals[digest]!=original:
                raise ValueError("ORIGINAL_HASH_COLLISION")
            originals[digest]=original
            citation=passage["citationId"]
            if citation in citations:
                raise ValueError("DUPLICATE_CAPTURE_CITATION_ID")
            citations[citation]=passage
        if json.loads(source_row["verified_originals"])!=originals:
            raise ValueError("SOURCE_REVIEW_ORIGINALS_CHANGED")
        label=source_row["source_answerability"]
        quote=source_row["reviewer_evidence_quote"]
        if label not in ("ANSWERABLE_EXPLICIT","NOT_ANSWERABLE"):
            raise ValueError("SOURCE_REVIEW_INVALID_LABEL")
        # Both positive and negative source-only reviews cite the literal
        # passage considered. A negative quote is NOT proof of answerability.
        if not quote or not any(quote in s for s in originals.values()):
            raise ValueError("SOURCE_REVIEW_QUOTE_NOT_EXACT_ORIGINAL")
        writer=capture["writer"]
        statements=writer["statements"]
        abstained=writer["abstained"]
        if not isinstance(abstained,bool):
            raise ValueError("CAPTURE_WRITER_ABSTENTION_INVALID")
        if abstained and (statements or writer["answerText"]):
            raise ValueError("ABSTAINED_WRITER_CONTAINS_ANSWER")
        if not abstained and (not statements or not writer["answerText"]):
            raise ValueError("EMITTED_WRITER_MISSING_CLAIMS")
        if len(claims)!=(1 if abstained else len(statements)):
            raise ValueError("CLAIM_REVIEW_ROW_COUNT_MISMATCH")
        for j,row in enumerate(claims):
            if (row["case_sha256"]!=key or row["language"]!=lang or
                row["question"]!=capture["question"] or
                row["writer_answer"]!=writer["answerText"] or
                row["writer_abstained"]!=str(abstained).lower() or
                row["source_answerability"]!=label or
                not row["independent_reviewer_id"].strip() or
                not row["reviewed_at_utc"].strip()):
                raise ValueError("CLAIM_REVIEW_IDENTITY_OR_PROVENANCE_DRIFT")
            displayed=json.loads(row["verified_source_passages"])
            expected=[{name:p[name] for name in ("citationId","originalSourceSha256",
                "startUtf16","endUtf16","sourceText")} for p in capture["passages"]]
            if displayed!=expected:
                raise ValueError("CLAIM_REVIEW_CONTEXT_DRIFT")
            if abstained:
                if (row["statement"] or row["citation_id"] or
                    row["claim_faithfulness"]!="NOT_APPLICABLE" or
                    row["answer_addresses_question"]!="NOT_APPLICABLE" or
                    row["abstention_justified"] not in ("YES","NO")):
                    raise ValueError("ABSTENTION_REVIEW_INVALID")
            else:
                item=statements[j]
                citation=citations.get(item["citationId"])
                if not citation or any((
                    row["statement"]!=item["text"],
                    row["citation_id"]!=item["citationId"],
                    row["original_source_sha256"]!=citation["originalSourceSha256"],
                    row["start_utf16"]!=str(citation["startUtf16"]),
                    row["end_utf16"]!=str(citation["endUtf16"]),
                    row["verified_source_excerpt"]!=citation["sourceText"],
                )):
                    raise ValueError("REVIEWED_CLAIM_NOT_FROZEN_CAPTURE")
                if row["claim_faithfulness"] not in (
                    "SUPPORTED","PARTIALLY_SUPPORTED","UNSUPPORTED") or (
                    row["answer_addresses_question"] not in ("YES","NO")) or (
                    row["abstention_justified"]!="NOT_APPLICABLE"):
                    raise ValueError("CLAIM_REVIEW_INVALID_VERDICT")
                reviewed_statements+=1
        fully_answered=not abstained and all(
            c["claim_faithfulness"]=="SUPPORTED" and
            c["answer_addresses_question"]=="YES" for c in claims)
        source_labels[key]=label
        writer_by_key[key]=fully_answered
        for cohort in ("all",lang):
            m=metrics[cohort]
            m["captured_questions"]+=1
            m["source_answerable"]+=int(label=="ANSWERABLE_EXPLICIT")
            m["source_not_answerable"]+=int(label=="NOT_ANSWERABLE")
            m["negative_source_abstentions"]+=int(label=="NOT_ANSWERABLE" and abstained)
            m["negative_source_emissions"]+=int(label=="NOT_ANSWERABLE" and not abstained)
            m["successful_source_answerable"]+=int(label=="ANSWERABLE_EXPLICIT" and fully_answered)
            m["emitted_answers"]+=int(not abstained)
            m["abstentions"]+=int(abstained)
            m["fully_supported_and_addresses_question"]+=int(fully_answered)
            m["emitted_not_fully_supported_or_off_question"]+=int(not abstained and not fully_answered)
            m["unjustified_abstentions_with_presented_source_evidence"]+=int(
                abstained and row["abstention_justified"]=="NO")
            m["justified_abstentions_from_presented_source_review"]+=int(
                abstained and row["abstention_justified"]=="YES")
            m["reviewed_atomic_claims"]+=len(statements)
            m["claims_supported"]+=sum(c["claim_faithfulness"]=="SUPPORTED" for c in claims)
            m["claims_partial"]+=sum(c["claim_faithfulness"]=="PARTIALLY_SUPPORTED" for c in claims)
            m["claims_unsupported"]+=sum(c["claim_faithfulness"]=="UNSUPPORTED" for c in claims)
            m["claims_do_not_address_question"]+=sum(
                c["answer_addresses_question"]=="NO" for c in claims)
    if reviewed_statements!=metrics["all"]["reviewed_atomic_claims"]:
        raise ValueError("CLAIM_TOTAL_MISMATCH")
    if (metrics["all"]["captured_questions"]!=215 or
        metrics["all"]["source_answerable"]!=93 or
        metrics["all"]["source_not_answerable"]!=122 or
        metrics["all"]["emitted_answers"]!=82):
        raise ValueError("REVIEWED_S2_COHORT_COUNTS_CHANGED")
    rates={}
    for name,values in metrics.items():
        rates[name]={
            "precision_emitted_strict":wilson(
                values["fully_supported_and_addresses_question"],values["emitted_answers"]),
            "positive_source_success_strict":wilson(
                values["successful_source_answerable"],values["source_answerable"]),
            "abstention_rate_when_source_explicit":wilson(
                values["unjustified_abstentions_with_presented_source_evidence"],values["source_answerable"]),
            "negative_source_abstention_rate":wilson(
                values["negative_source_abstentions"],values["source_not_answerable"]),
        }
    transition=collections.Counter()
    if replay_paths:
        if len(replay_paths)!=5:
            raise ValueError("NEED_FIVE_FROZEN_POSITIVE_BATCHES")
        replay={}
        for path in replay_paths:
            batch=json.loads(path.read_text(encoding="utf8"))
            if (batch["selection"]!="ALL" or
                batch["disposition"]!="EXPLICITLY_DECIDABLE" or
                not batch["batchComplete"]):
                raise ValueError("INVALID_HISTORIC_POSITIVE_REPLAY")
            for row in batch["cases"]:
                key=row["questionKeySha256"]
                if key in replay:
                    raise ValueError("DUPLICATED_POSITIVE_REPLAY_CASE")
                replay[key]=row
        if len(replay)!=120:
            raise ValueError("INCOMPLETE_HISTORIC_POSITIVE_REPLAY")
        for key,row in replay.items():
            if key not in source_labels:
                transition["replay_cases_without_same_question_review"]+=1
                continue
            transition["reviewed_question_overlap"]+=1
            label=source_labels[key]
            status=row["status"]
            transition[f"overlap_{status}_{label}"]+=1
            if status=="SOURCE_WRITER_ABSTAINED" and label=="ANSWERABLE_EXPLICIT":
                transition["replay_abstained_question_prior_source_review_answerable"]+=1
            if status=="SOURCE_WRITER_ABSTAINED" and label=="NOT_ANSWERABLE":
                transition["replay_abstained_question_prior_source_review_unanswerable"]+=1
        if transition["reviewed_question_overlap"]+transition[
            "replay_cases_without_same_question_review"]!=120:
            raise ValueError("REPLAY_COHORT_OVERLAP_COUNT_CHANGED")
    result={
        "schema":"akp.s2.human-reviewed-capture-answer-precision.v1",
        "capture_original_sha256":sha(capture_path.read_bytes()),
        "source_review_sha256":sha(source_path.read_bytes()),
        "claim_review_sha256":sha(claim_path.read_bytes()),
        "replay_batch_sha256":[sha(p.read_bytes()) for p in replay_paths],
        "groups":{k:dict(v) for k,v in sorted(metrics.items())},
        "rates":rates,
        "replay_question_overlap_only":dict(sorted(transition.items())),
        "semantic_review_scope":"original passages presented to captured Writer; not whole corpus",
        "reviewer_identity_independently_authenticated":False,
        "reviewer_human_judgements_accepted_as_provided":True,
        "matched_question_older_verdicts_not_transferred_to_replay_answers":True,
        "current_replay_240_answer_precision_measured":False,
        "production_admission":False,
        "release_gate_accepted":False,
    }
    out.write_text(json.dumps(result,indent=2)+"\n",encoding="utf8")
    print(json.dumps(result,ensure_ascii=False))
    return result

def main()->None:
    parser=argparse.ArgumentParser()
    parser.add_argument("--capture",required=True,type=Path)
    parser.add_argument("--source-review",required=True,type=Path)
    parser.add_argument("--claim-review",required=True,type=Path)
    parser.add_argument("--replay-positive",nargs="*",type=Path,default=[])
    parser.add_argument("--output",required=True,type=Path)
    args=parser.parse_args()
    validate_and_measure(args.capture,args.source_review,args.claim_review,
                         args.replay_positive,args.output)

if __name__=="__main__":
    main()
