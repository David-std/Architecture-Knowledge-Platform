# S2 authenticated original-source evaluation — 2026-10-31

## Scope and environment

This report records an actual authenticated local run against an isolated disposable AKP environment. It is **not** a production release gate, model accuracy certification, independent answer gold, or active E5/vector benchmark.

- Branch: `fix/s2-retrieval-consolidation`, original code SHA `7498546f4e136314dc9bc0fcced17547adda0a66`. The source Writer startup-guard repair in this run was typechecked and subsequently committed separately with this report.
- Corpus: 12 independently SHA-checked originals from the frozen `AKP_S2_V3_EVALUACION_REAL_HTTP_RAG_20261030.zip` on the authorized local computer. Evaluation cases: 120 owner-proposed answerable questions, 60 English and 60 Spanish; proposed quotations are **locators**, not independent proof of semantic answerability.
- Isolated Docker Compose project: `akp-s2-eval` (PostgreSQL 16 with pgvector, MinIO, extractor). All 94 migrations applied.
- HTTP intake: 12/12 authenticated `POST /v1/ingest` returned 202 with supplied expected original SHA.
- Ingest first attempt: all 12 reached `GIT_REPOSITORY_ROOT_INVALID` at Git compilation because the managed repository was nested beneath the application worktree. This is a valid security check. Reconfigured `AKP_MANAGED_REPO` to a separate temporary directory, retried 12 via the authorized API, and reran the normal Worker in drain mode.
- Final ingest: 12/12 `REVIEW_REQUIRED` (expected; automatic approval was deliberately disabled), 12 SOURCE artifacts, **4,502 projected original units**. In SQL, 4,502/4,502 rows matched current SOURCE SHA, Markdown SHA and SHA-256 of the UTF-8 unit body.
- Index/model: SOURCE lexical discovery using PostgreSQL, with bounded query anchors and fallback. **0 active embedding generations**; E5 is **not** enabled/indexed in this run. The source lexical candidate sidecar is not the canonical knowledge engine. Runtime: Node 25.2.0 locally, outside declared Node `>=24 <25`. No externally hosted model was used.

## Authenticated HTTP retrieval metrics

Per-case measurement is `/v1/source-passages/search` or `/v1/search` with explicit `includeSourceCandidates=true`, `mode=SOURCE_BACKED`, original question, one authorized vault, and limit 20. k means rank among candidate **SOURCE projected units**, not canonical knowledge results.

`sourceFamily@k` checks that any returned unit belongs to the owner-proposed original document family. `goldQuote90Original@k` requires that uniquely mappable retrieved raw-original spans cumulatively cover at least 90% of **every** owner-proposed reference quotation for that case. Missing, transformed, non-unique or unmappable spans are scored as misses. The second measure is deliberately stricter than document-family recall but is not independent semantic evidence precision.

### Dedicated SOURCE search (120/120 HTTP 200)

| Group       | Family @1 | Family @5 | Family @10 | Family @20 | Quote ≥90% @1 | Quote ≥90% @5 | Quote ≥90% @10 | Quote ≥90% @20 |
| ----------- | --------: | --------: | ---------: | ---------: | ------------: | ------------: | -------------: | -------------: |
| EN (60)     |        50 |        57 |         60 |         60 |            20 |            27 |             30 |             31 |
| ES (60)     |        39 |        47 |         49 |         53 |             5 |            16 |             17 |             23 |
| Total (120) |        89 |       104 |        109 |        113 |            25 |            43 |             47 |             54 |

Global family@20 = **113/120 (94.17%)**; mapped quotation coverage@20 = **54/120 (45.00%)**. HTTP latency p50 = **527.36 ms**, p95 = **1,768.8 ms**.

### Integrated Search SOURCE sidecar (119/120 HTTP 200)

| Group       | Family @1 | Family @5 | Family @10 | Family @20 | Quote ≥90% @1 | Quote ≥90% @5 | Quote ≥90% @10 | Quote ≥90% @20 |
| ----------- | --------: | --------: | ---------: | ---------: | ------------: | ------------: | -------------: | -------------: |
| EN (60)     |        49 |        56 |         59 |         59 |            20 |            26 |             29 |             30 |
| ES (60)     |        39 |        47 |         49 |         53 |             5 |            16 |             17 |             23 |
| Total (120) |        88 |       103 |        108 |        112 |            25 |            42 |             46 |             53 |

One English Pandas query timed out at **122,060 ms** in the local benchmark client and was counted as a failure, **not** an HTTP 200. Hash: `76deeb3a3b7f4254f8fd4d24df60302077dabdd9ee927022566971b4b0a9aef9`. Global family@20 = **112/120 (93.33%)**, mapped quote@20 = **53/120 (44.17%)**, p50 **512.7 ms**, p95 **1,859.09 ms**. Direct versus integrated search is not a controlled A/B: API processing and network/load differ, and the integrated result includes this one timeout.

### Current safety and coverage boundaries

A source-only query returned HTTP 401 without a token and HTTP 403 for a vault outside the user’s authorized scope. One authenticated `POST /v1/context` returned HTTP 200 and four stored original SOURCE references, with `INSUFFICIENT_KNOWLEDGE` as canonical status. The corresponding `POST /v1/search` check had `sourceCandidateStatus=SEARCHED`, 20 source candidates, **zero canonical hits** and `NO_SUPPORTED_MATCH`. SOURCE discovery does not promote machine-extracted text to reviewed knowledge.

Family-level raw-original mapped-quote coverage @20, from the direct SOURCE query (10 cases each): Rust 10, Pandas 8, Celery 7, Kubernetes 7, Python 7, scikit-learn 6, Node.js 3, PyTorch 3, NumPy 3, Django 0, Redis 0, Go specification 0. Redis proposed quotations are 402–495 characters long, while its SOURCE projection units average 140 characters. This reveals a multi-unit fragment coverage problem as well as semantic/ranking retrieval limitations; **do not interpret a 0 in this metric as proof the original lacks the answer**.

## Native Writer local experimental sample

- A previously existing global startup guard incorrectly required the human-reviewed SOURCE feature even when the new evaluation-only SOURCE Writer feature was explicitly enabled. Fixed this narrow conflict while preserving both opt-ins, raw ObjectStore dependency, pinned immutable local model digest and non-admission semantics.
- The 12-case stratified sample contains one case from each source family, alternating EN and ES. All HTTP Writer requests completed with HTTP 200.
- Local model: `qwen2.5:7b-instruct` with pinned installed Ollama digest, temperature 0. **10 model invocations**:
  - 3 `SOURCE_WRITER_CLAIM_REVIEW_REQUIRED`: structurally valid affirmative response, still only a candidate for independent review.
  - 6 `SOURCE_WRITER_ABSTAINED`: structurally valid abstentions.
  - 1 `WITHHELD_SOURCE_WRITER_OUTPUT`, reason `CLAIM_GAP_OR_UNAUTHORIZED_CITATION`: rejected because atomic statement/citation coverage failed.
  - 2 additional `WITHHELD_LITERAL_ORIGINAL_CUSTODY` before calling the model (transformed extracted SOURCE not uniquely anchored to immutable original).
- **0 independently approved SOURCE claims; 0 production admissions; 0 independently verified correctly resolved questions.** The Reader verifier was not configured in this runtime, so the 3 structurally positive outputs must not be counted as semantically correct.
- An alternative stricter Writer prompt was drafted but **not benchmarked**. The unmeasured change was reverted; these results describe the actual frozen prompt. No release default or trust threshold was relaxed.

## Reproduction and artifacts

For the existing isolated, disposable DB and same local source package, the evaluator can be rerun with:

```powershell
python scripts/s2-http-source-recall.py --input-zip <frozen-s2-package.zip> --state reports/local/s2-http-run-state.json --output reports/local/s2-http-source-recall-20261031.json --route source
python scripts/s2-http-source-recall.py --input-zip <frozen-s2-package.zip> --state reports/local/s2-http-run-state.json --output reports/local/s2-http-integrated-search-recall-20261031.json --route search
python scripts/s2-http-source-writer-audit.py --input-zip <frozen-s2-package.zip> --state reports/local/s2-http-run-state.json --output reports/local/s2-http-writer-evaluation-20261031.json --max-cases 12
python scripts/test_s2_http_source_recall.py
```

The local `reports/local/` directory stores run results, original source copies and a disposable bearer credential. It is **git-ignored as an entire directory** and must never be staged, published or attached unfiltered. The tracked Python scripts contain no credentials. This report retains only aggregate metrics and non-secret case hashes, not source bytes.

## Next decisive engineering tasks

1. Improve SOURCE passage discovery/admission **after a per-case retrieval error analysis**, especially cross-unit quotation support, transformed original provenance (RST/HTML) and query-language mismatch. Preserve current authorization and hash gates.
2. Implement a real independent question/claim semantic review contract and original quotation support. Separate “model produced a formally valid answer” from “all claims are supported and answer the question.”
3. Integrate active E5 embeddings with the **SOURCE projection units** in the same authorized retrieval pipeline (no premature promotion to `knowledge_documents`), and evaluate passage recall against the same frozen original cases.
4. Repeat Search → Context → native Writer on the same original corpus after verifying E5 activation, report success, abstentions, cite/claim precision, p50/p95 cost, and regression by EN/ES. The previous “15/120 correctly resolved” and 88% conditional accuracy are not replaced by this report.
