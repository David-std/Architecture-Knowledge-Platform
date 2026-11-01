# S2 integrated SOURCE E5 candidate retrieval — 2026-10-31

## Integration, not a second RAG

The opt-in multilingual E5 index is a derived semantic ranking channel over the **same immutable `source_projection_units` written by normal SOURCE ingestion**. It never creates an alternative evidence corpus, a `knowledge_document`, a reviewed claim, an independent Search engine, or a new Writer.

```text
Authenticated ingest -> raw SOURCE + structured artifact
    -> faithful Markdown -> source_projection_units
        -> lexical index
        -> optional, pinned local E5 embedding projection (same unit IDs)
Authenticated Search / Context
    -> current actor source:read + whole-vault authorization
    -> lexical pair/anchor ranking + E5 cosine ranking
    -> bounded rank fusion + existing full artifact/Markdown/unit SHA checks
    -> SOURCE candidate-only references (ContextPacket) -> native Writer audit
    -> separately enforced original-byte custody + optional Reader
    -> candidate claim diagnostics, never automatic production admission
```

The existing `LocalSemanticEmbeddingAdapter` provides 384-dimensional, L2-normalized, role-prefixed embeddings (query vs passage) with model revision pinned by `LOCAL_MULTILINGUAL_E5_SMALL_DESCRIPTOR`. A profile SHA-256 derived from that entire descriptor is stored on each source embedding and its activation state; query and indexing use the **same descriptor digest**.

## Runtime changes

- Migration `095_source_projection_e5_embeddings.sql` introduces one unit-attached vector table and a per-artifact activation table, both foreign-keyed to SOURCE revisions.
- `indexSourceProjectionE5` in `@akp/indexing` is the **single materializer** for fresh Worker ingestion and existing-source backfill. It writes `ready=false` before updating, hashes and joins each original unit body, and only activates when exactly every projected unit is covered by the matching model/profile.
- The normal Worker calls this materializer during `NORMALIZING` when `AKP_SOURCE_VECTOR_ENABLED=true`; lexical/reviewed-knowledge indexing remains separate and unchanged. The backfill script invokes the same implementation, not a new benchmark indexer.
- `runAuthorizedSourceDiscovery`, already called by `/v1/search`, `/v1/context` and `/v1/source-passages/search`, performs E5 query embedding and bounded rank fusion **only when the entire currently authorized source corpus is complete**. Missing, non-current, partially embedded or otherwise incompatible sources disable the vector channel for the request, preserving the previous lexical ordering.
- Every vector hit is re-fetched through the same SQL source scopes and original artifact/unit verification used by lexical candidates. E5 cannot confer `HUMAN_REVIEWED` trust or canonical citation authority.
- Model load/inference errors fall back to lexical retrieval; the local model is restricted to cached files on the API side, avoiding implicit model downloads from authorized source traffic.

## Reproducible evaluation boundary

- Laboratory: disposable `akp-s2-eval` PostgreSQL, MinIO and extractor, verified raw original SHA package, 12 SOURCE artifacts under `REVIEW_REQUIRED`.
- E5 source index: **12 complete artifacts, 4,502/4,502 vector rows**, all joined to exact existing SOURCE `unit_key` and `body_sha256`. A restart/re-run of the Rust original was idempotent (`reused=true`).
- Prior lexical authenticated 120-case baseline: `docs/architecture/s2-http-originals-evaluation-20261031.md`, original proposed quotation coverage@20 54/120 (EN 31/60, ES 23/60); no vector generations then.
- Hybrid benchmark is run using the existing `scripts/s2-http-source-recall.py` over the **same corpus and questions** with `AKP_SOURCE_VECTOR_ENABLED=true`; persist per-case results only under git-ignored `reports/local/`.
- All metrics concern machine-extracted SOURCE **candidate recall**, not independently adjudicated semantic correctness or finalized Writer answers. Only independently checked claims can become an answer correctness numerator.
- Node 25 was used on this local Windows machine; project CI must revalidate on its supported Node 24 range.

## Activation and backfill

```powershell
# Requires all usual normal Worker configuration and source artifact DB.
$env:AKP_SOURCE_VECTOR_ENABLED = 'true'
$env:AKP_LOCAL_FILES_ONLY = '1'
# For explicitly scoped local-only backfill of already extracted SOURCE units:
$env:AKP_SOURCE_E5_VAULT_ID = '<authorized-local-vault-uuid>'
pnpm exec tsx scripts/source-e5-backfill.ts
```

Never point the backfill script at a remote database: it rejects non-loopback database hosts. The evaluator's API token and original source files reside exclusively in the git-ignored local run directory.

## Pending

- Compare complete lexical and E5 hybrid top 1/5/10/20 by EN/ES with **both gains and losses** and HTTP p50/p95.
- Check whether top-6 ContextPacket references and actual claim audits improve, instead of treating raw candidate recall as an accepted answer.
- Fix cases where the correct source consists of multiple small adjacent units or non-literal RST/HTML source mappings; do not weaken the original-source identity and revocation checks.
- Get independent atomic claim and citation gold before reporting a new answer precision or replacing the previous 15/120 correctly resolved baseline.

## Measured paired HTTP retrieval, 120 cases

The same original-source archive, 120 owner-proposed positive cases, authenticated SOURCE endpoint, source:read scope, extraction-unit database and 20-candidate limit were used for both arms. Only E5 indexing/enablement and SOURCE hybrid ranking changed. All 120 requests completed HTTP 200 in both runs.

| Coverage numerator / denominator | Lexical | Hybrid E5 |          Paired gain/loss |
| -------------------------------- | ------: | --------: | ------------------------: |
| Family @1                        |  89/120 |    95/120 | see local per-case record |
| Family @5                        | 104/120 |   118/120 | see local per-case record |
| Family @10                       | 109/120 |   118/120 | see local per-case record |
| Family @20                       | 113/120 |   119/120 |         6 gained / 0 lost |
| Original proposed quote ≥90% @1  |  25/120 |    27/120 | see local per-case record |
| Original proposed quote ≥90% @5  |  43/120 |    59/120 |        18 gained / 2 lost |
| Original proposed quote ≥90% @10 |  47/120 |    65/120 | see local per-case record |
| Original proposed quote ≥90% @20 |  54/120 |    66/120 |        13 gained / 1 lost |

At original proposed quote ≥90% @20, English moved **31/60 → 36/60** (5 gained, 0 lost); Spanish moved **23/60 → 30/60** (8 gained, 1 lost). At @5 English moved **27/60 → 33/60** (7 gained, 1 lost) and Spanish **16/60 → 26/60** (11 gained, 1 lost). The improvement is real within this frozen, owner-proposed locator evaluation, with explicit remaining regressions.

HTTP latency: lexical p50 **527.36 ms**, p95 **1,768.80 ms**; E5 p50 **1,623.12 ms**, p95 **3,649.24 ms**, measured with the same client but separate sequential runs on the same local computer. The increase is a material tradeoff; no CPU/GPU cross-device throughput claims are justified.

Paired exact results and question hashes: `reports/local/s2-paired-authenticated-e5-vs-lexical-20261031.json`. Full hybrid per-case SOURCE observations: `reports/local/s2-http-e5-hybrid-source-20261031.json`, both ignored by Git. These rates do **not** represent independent final-answer recall, automatic reviewed evidence admission, or model-generated answer correctness.

## End-to-end native Writer follow-through, not a separate experiment

The same authenticated `POST /v1/context` -> `POST /v1/s2/source-discovery/generate-audit` runner (`scripts/s2-http-source-writer-audit.py`) was extended to request between 1 and 4 SOURCE references, without changing its question selection, original SHA archive, local pinned Qwen 2.5 7B model, Reviewer safety policy or production admission flags.

**Technical integration:** The previously all-or-nothing original-custody gate now checks each SOURCE reference independently. A machine-extracted RST/HTML snippet with no **unique literal or strictly whitespace-equivalent original byte span** is excluded from _model input only_; a missing raw object, invalid original SHA, changed unit/artifact, failed source:read permission, revoked packet, or post-Writer provenance mismatch still WITHHOLDS THE WHOLE REQUEST. All included raw-original bytes are verified again after inference. A packet containing zero verifiable passages is withheld. Each generated atomic statement is still limited to the specific SECTION identifier of its verified original, never implicitly admitted. No new Writer provider was created.

**Paired 12-case structural diagnostic, E5 active in both runs:**

| Outcome                                                     | One SOURCE passage | Up to four SOURCE passages, origin-filtered |
| ----------------------------------------------------------- | -----------------: | ------------------------------------------: |
| Structurally valid affirmative, requires independent review |               3/12 |                                        6/12 |
| Abstained                                                   |               6/12 |                                        2/12 |
| Model output structurally rejected                          |               1/12 |                                        3/12 |
| Original custody withheld                                   |               2/12 |                                        1/12 |
| Independently verified correct final answers                |       Not measured |                                Not measured |
| Production-admitted claims                                  |                  0 |                                           0 |

The six structurally affirmative cases in the four-reference run are Node.js ES, Pandas ES, scikit-learn EN, PyTorch ES, NumPy EN, Celery ES. Pandas and Celery were previously wholly blocked by a single unanchored fragment and can now proceed using remaining truly original-backed references. Python EN regressed from a structurally valid affirmative to structurally rejected; Redis EN also regressed from abstention to structurally rejected, illustrating that more retrieved context is NOT monotonically better. No reviewer-certified question correctness can be inferred from any structural status.

**Causal limit:** The one-vs-four experiment mixes the number of references and the safer per-reference original filter. An otherwise identical `lexical-only + four-reference` control was **not completed** because the subsequent local Writer server restart failed an environment/tool safety gate. It is **not defensible to credit E5 with increasing Writer affirmative responses**. The separate E5-only retrieval comparison did pass and is reported above. The uncompleted control remains the next paired benchmark, on the same API/Writer; do not create a new provider, model or fixture.

Private per-case diagnostics, no source texts/credentials committed: `reports/local/s2-http-e5-writer-evaluation-20261031.json` and `reports/local/s2-http-e5-writer-four-passages-20261031.json`.

**Next integration steps:** Run lexical+4 against E5+4 under identical code/settings; implement a per-case scored independent atomic answer/citation gold review; improve source-window assembly and provenance for multi-unit RST/HTML (without accepting non-verifiable raw spans), then measure independently verified answer resolution across all 120. Node 24 CI and a bounded model timeout remain release gates. Avoid adding isolated model hacks or counting abstentions as resolved positive questions.
