# S2 reviewer calibration rubric v1.1 (post hoc, 2026-10-17)

**Scope:** one source-bound question/passage candidate at a time; assess the evidence _within that passage_, not other retrieved chunks. Verify entity, requested attribute or relation, time, unit, version, proposition, and negation. **This operational clarification was created after observing disagreements in the first reviewer pair.** It is a calibration protocol, **not** the original preregistered independent blind holdout.

## Decision order

1. `ANSWERS`: the passage independently determines the requested answer with matching entity, attribute, value, period, unit and constraints. A clear negative may answer a yes/no question, but the mere absence of a requested numerical measurement is not an answer to that value.
2. `CONTRADICTS`: the passage explicitly falsifies a factual _premise asserted by the query_. A source saying that a report **omits** the requested measurement does not contradict a numeric value the question never asserted. Do not count contradiction as an answer-bearing span for an open numeric question.
3. `RELATED_NOT_ANSWERING`: the passage directly addresses the _requested property/relation_, including explicitly saying the relevant report lacks that measurement, but cannot determine the asked answer. The same device, document or domain alone is insufficient for this label.
4. `INSUFFICIENT`: the passage addresses another property, entity, time, or relationship, or otherwise lacks material evidence concerning the specific requested slot. Fictional, non-corpus example: a temperature reading from sensor Z-99 does not establish its requested pressure, even though both refer to Z-99.

**Acceptance for open-question evidence:** only independently supported `ANSWERS` is provisionally answer-bearing; `CONTRADICTS` is a separate query-premise challenge requiring contextual evaluation, not automatically an admitted value; the other two labels are **NOT ADMIT**.

## Human source quotes

For `ANSWERS` or `CONTRADICTS`, cite an exact source substring containing enough subject/attribute/value or explicit falsifying clause, preserving original UTF-16 boundaries. Neither quote paraphrasing nor replacement by a hash is valid. Negative labels have no quote offsets. A reviewer note should explain ambiguous premise, timeline, entity or attribute cases.

## Two-set reconciliation (without label leakage)

- **Set A:** 155 pairwise disagreements of the original 288 candidate judgments across 38 questions: 145 class-label disagreements (`INSUFFICIENT` vs `RELATED_NOT_ANSWERING`) and ten quote-offset disagreements. Source-only blank annotations; third evaluator must not see either original verdict or author gold. The existing `validate-s2-adjudications.mjs --resolution` accepts **only** this exact disputed set.
- **Set B:** three source-bound candidate pairs on which both original reviewers chose `CONTRADICTS`, although the source apparently says the _requested measurement is not present_. This is a separate consensus-control evaluation; its three labels are **not** appended to Set A or silently changed in either original CSV. Do not submit Set B as the CLI dispute-resolution file. Require a separate explicit, independently documented control adjudication.
- Exact frozen packet SHA-256: `fd2645f75713389d89492128027bb02a618b2a383774341d6d4fd74deb8d1daa` (frozen source Git blob `a61a24df46c0351115cd09e079ae0d8383033082`). Original 288-pair CSVs remain external and unmodified; do not commit reviewer responses.
- Descriptive initial agreement: 143/288 identical labels, 133/288 identical label+quote offsets, 145 class-label conflicts, ten quote-offset conflicts, descriptive four-label Cohen kappa ~0.2705. The two input CSVs are structurally source-bound and complete; distinct human authors were reported by the user, but independence/blinding and human identity are **not verified by the CLI**.
- Do not treat label agreement as precision, actual runtime reader admission or a passing S2 gate. The original 48-question synthetic author-built corpus was exposed during rubric calibration; any post-calibration performance claim requires **a separately frozen, independently authored/annotated holdout not used to tune labels or runtime**.

## Release conditions

Preserve original reviewer submissions and their byte digests. Validate third submission structurally and publish a _separate_ provenance receipt for the three consensus controls; record adjudicator procedure and disagreements explicitly. Then measure actual API/reader admissions, evidence sufficiency, no-answer false admission, final grounded answers, paired manual baseline, tokenizer and p95 on fixed model/policy under source ACL. S2 remains open; E5 remains shadow; S3-S5 remain blocked. This document changes no runtime thresholds, corpus, gold, model, or retrieval default.

## Private SOURCE Writer review exports

The original-custody auditor supports two private review stages. First export
`--source-review-csv` for the question and complete SHA-verified originals,
without the Writer answer, abstention, claim, proposed answer or model verdict.
The reviewer records answerability and literal evidence before opening the
ordinary `--review-csv` claim/citation view. Both views retain all supplied
evidence for abstentions; no statement or citation is invented.

The scope is the presented originals, not an exhaustive corpus absence claim.
CSV fields contain JSON and may exceed spreadsheet cell limits; use a UTF-8
text/CSV reader that preserves complete fields (Python readers must explicitly
raise their field-size limit). Never silently truncate the originals.
All exports must stay beside the ignored private capture or in its descendants,
with distinct paths that cannot overwrite the input. These files contain raw
source material and must never be committed or sent to a remote reviewer
without owner authorization. Empty reviewer fields and structural custody
checks do not establish independent adjudication, answer correctness or S2
acceptance.
