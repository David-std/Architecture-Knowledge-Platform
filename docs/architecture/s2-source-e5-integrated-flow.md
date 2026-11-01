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
- Prior lexical authenticated 120-case baseline: `docs/architecture/s2-http-originals-evaluation.md`, original proposed quotation coverage@20 54/120 (EN 31/60, ES 23/60); no vector generations then.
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

## Controlled four-reference native Writer comparison (completed, 2026-10-31)

Both arms used **the same authenticated ContextPacket → verified original SOURCE references → native Writer → claim audit route**, the same 12 owner-proposed questions (six EN / six ES, one per original family), identical four-reference limit, local pinned Qwen 2.5 7B, deterministic decoding settings, original custody and non-admission safeguards. The only intentional retrieval change was `AKP_SOURCE_VECTOR_ENABLED=false` versus `true`; the new per-reference strict original filtering was active in both arms.

| HTTP Writer outcome                                           | Four references, lexical | Four references, E5 + lexical |
| ------------------------------------------------------------- | -----------------------: | ----------------------------: |
| Structurally valid affirmative **pending independent review** |                     3/12 |                          6/12 |
| Structurally valid abstention                                 |                     5/12 |                          2/12 |
| Structurally rejected model output                            |                     4/12 |                          3/12 |
| Whole request withheld by raw-original custody                |                     0/12 |                          1/12 |
| Authenticated HTTP completed                                  |                    12/12 |                         12/12 |
| Claims admitted to production                                 |                        0 |                             0 |
| Independently adjudicated correct answers                     |         **Not measured** |              **Not measured** |

Four families became structurally affirmative under E5 but not lexical: Pandas ES, PyTorch ES, NumPy EN, Celery ES. Redis EN regressed from structurally affirmative to structurally rejected; Go ES regressed from abstention to source custody withholding. These per-case regressions prevent any unqualified acceptance claim. Structural acceptance is **not answer factual accuracy**, source entailment, or an approved claim.

Local per-case data: `reports/local/s2-http-lexical-writer-four-passages-20261031.json` and `reports/local/s2-http-e5-writer-four-passages-20261031.json`, both ignored from Git. A previously failed lexical-control restart was resolved by starting the existing API using the locally scoped, git-ignored lab configuration; **no new engine, database or model was introduced**.

The existing local multilingual extractive QA Reader was also checked with the direct Rust/rustup sentence in EN and ES. It returned `INSUFFICIENT` in both cases at the initial 0.5 diagnostic score threshold. This is **not a validated semantic accuracy gate**. It remains unconfigured for admission rather than treating any model's score as independent correctness.

## Bounded verified-original windows in the same native Writer route (opt-in)

The existing `originalBoundSourcePassage` first verifies the SHA-256 of the immutable raw SOURCE object, unit identity, authorized ContextPacket and a _unique_ exact or whitespace-equivalent original anchor. The new `expandOriginalSourceWindow` may then add at most **320 UTF-16 code units on either side** by copying text directly from that verified, same original object, without crossing Unicode surrogate boundaries. No inference, synthetic summary, adjacent-foreign-document join, or additional trust is introduced. The Writer still validates its request against original raw bytes; the same artifact is re-fetched after inference, and generated claims remain unadmitted. A nonlocalizable source fragment remains excluded; this option **does not** solve transformed RST/HTML anchoring.

The feature flag `AKP_S2_SOURCE_ORIGINAL_WINDOW_ENABLED=true` applies only inside the existing evaluation-only `/v1/s2/source-discovery/generate-audit` route. It is **off by default**. The standard SOURCE index, Search/Context response and canonical answer flow are unchanged. Route tests check that no extra original text leaks through HTTP and that the original identity/revocation controls remain in force.

**Paired 12-case authenticated native Writer control:** same E5 corpus, four ContextPacket references, local pinned Qwen 2.5 7B, original SHA verification and strict atomic claim schema. Original windows off: 6/12 structurally valid affirmative candidates, 2 abstentions, 3 malformed/citation rejections, 1 custody hold. Original windows on: **9/12 structurally valid affirmative candidates**, 0 abstentions, 2 malformed/citation rejections, 1 custody hold. Four cases (Kubernetes ES, Python EN, Django EN and Redis EN) changed to structurally affirmative; Pandas ES regressed to structurally rejected. Both runs produced 12/12 HTTP 200, **zero production admissions**, and **zero independently adjudicated correct final answers**. These are diagnostic counts, not evidence of improved factual accuracy or a release gate.

Per-case output: `reports/local/s2-http-e5-four-original-window-20261031.json`; baseline `reports/local/s2-http-e5-writer-four-passages-20261031.json`. The same `scripts/s2-http-source-writer-audit.py` now records `expandedOriginalWindowCount` when returned. No separate corpus or model, private original bytes, or bearer credential was committed.

**Decision:** keep the original-window option disabled by default until independent reviewer claim/answer faithfulness and abstention adjudication are available. Higher structural throughput can mean stronger unsupported answers; it is not a sufficient reason to enable it for production.

## SOURCE Writer private review capture reuses the existing governed contract

For independent human review, the existing `S2PrivateShadowReviewSample` and `S2PrivateShadowReviewSink` from the **same** native governed Writer module are now reused by `registerS2SourceDiscoveryWriterRoutes`. The source-discovery route accepts an optional trusted in-process sink and requires it at startup if `AKP_S2_SOURCE_PRIVATE_REVIEW_CAPTURE_ENABLED=true`. The server owner supplies the already existing `s2PrivateShadowReviewSink` dependency; there is **no new HTTP route, remote review provider, persistence service or admission path**.

The hook runs only after verifying the authenticated human evaluator's `eval:run` and `source:read`, the current packet, source revision and raw object; after model inference it rechecks the original bytes and access before the private sink receives source text, answer and atomic citations. It records unfilled `sourceAnswerability`, `claimFaithfulness`, `abstentionJustified` and `semanticGoldVerified=false`: review has NOT happened merely because the sample was captured. Public HTTP continues to return **only hashes, status and nonadmitted diagnostics**, and a failing required private sink withholds the result. Without both a dedicated feature flag and a trusted injected sink, no raw answer/source capture occurs.

The new private capture and fail-closed behavior are proven by Fastify route tests with synthetic originals. Actual human adjudication or an independently blinded gold is still required before numerical answer precision. Avoid exporting private capture records into Git, logs, public HTTP or a release gate.

## Live authenticated private review capture and blind human queue

The **same local** `buildServer({ s2PrivateShadowReviewSink })` with SOURCE E5, four references, original-window opt-in and native pinned Qwen 2.5 7B was exercised on the original 12 positive-owner-proposed questions. No new service, search engine or Writer exists. A trusted localhost-only evaluation process wrote review samples to the git-ignored `reports/local/s2-source-private-review-positive-20261031.jsonl`; this private file contains complete original source, model text and citations and **must never be committed, published, or attached without authorized redaction**. Public authenticated HTTP continued returning only opaque hashes and statuses.

The run completed 12/12 HTTP: 9 structurally valid affirmative candidates, 2 structurally withheld outputs and 1 original-custody hold. Exactly **9 private sample records** were emitted, containing **9 claims and 34 cited raw-original passages**. The separate `scripts/s2-source-private-review-audit.py` checked every cited original's SHA-256 and exact UTF-16 source substring independently of the Writer's server-side check. All 34 custody checks passed; **6/9 claim texts were literal substrings of their cited passage**, whereas three were not. This metric proves no semantic entailment: e.g. a literal cited sentence may still be irrelevant to the requested answer.

A blinded, UTF-8 human-review queue with **9 rows** is available exclusively on the authorized workstation at `reports/local/s2-source-blind-review-20261031.csv`. The columns contain the question, candidate answer, atomic statement, citation, raw-original SHA and verified excerpt. They intentionally omit the frozen owner-proposed expected answer, retrieval settings, scores, prefilled verdicts and reviewer identity. Every verdict field remains blank. The local audit JSON `reports/local/s2-source-original-custody-review-20261031.json` contains hashes/counts only. Six Python tests verify proper UTF-16 mapping, corrupt SOURCE rejection, unbound citation rejection, blank verdicts and inability to export the CSV outside the private directory. The reviewer must independently validate answerability, claim faithfulness, whether the answer actually addresses the question, and abstention justification before setting any final evidence-quality metric.

A **nonblind, provisional mismatch inspection** against owner-proposed answers found that the Kubernetes ES Writer output opened an API-reference URL instead of identifying the requested Hugo Extended variant; the Django EN answer quoted the initial Hello World page instead of stating that public users can view polls and vote; and the Redis EN claim included hash-field expiration not evidenced by the selected citation. These three findings require review, they are NOT finalized independent human gold. Python's `elif` statement demonstrates that RST formatting can hide a correct explicit source claim from exact-substring scoring. **Do not count any of the nine claims as independently certified correct.**

The second diagnostic cohort uses `--disposition NOT_SUPPORTED` in the **same existing HTTP Writer evaluator**, with one proposed-negative question per frozen source family. It tests abstentions and unwanted affirmative answers under the identical E5 + original-window settings. Any affirmative negative-case output is only a _potential_ false positive until checked against original evidence. Neither a positive sample's 9/12 structural acceptance nor an owner's negative label is independently adjudicated gold.

## Negative-control Writer cases on the same integrated pipeline

The **existing** authenticated `scripts/s2-http-source-writer-audit.py` now accepts `--disposition NOT_SUPPORTED` in addition to its prior default `EXPLICITLY_DECIDABLE`; it still uses the same source archive, 12 families, E5 hybrid source discovery, up to four original-bound ContextPacket references, optional original windows, native Writer model, private reviewer capture and custody/ACL checks. This is **not** a separate negative-case engine.

The first **12 owner-proposed unsupported questions** (one per family; English/Spanish alternation) all returned HTTP 200 with:

- **5/12** structurally valid Writer abstentions after actual model inference.
- **7/12** withheld for unlocatable raw-original SOURCE custody _before_ model inference.
- **0/12** affirmative generated answers, but only five cases really exercised the Writer. **Do not report 12/12 correct abstentions**. The original owner-proposed `NOT_SUPPORTED` labels are not independently certified by a blinded reviewer, and the per-family sample is too small to represent all 120 negatives.

The raw same-run diagnostics are at `reports/local/s2-http-negative-e5-writer-four-window-20261031.json` (private and git-ignored). Private authorized captures from the 12 positive and 12 negative sample cases together yielded **14 inspectable records**, **45 original passages**, **9 affirmative atomic claims** and **5 reviewable abstentions**; all 45 source SHA-256/UTF-16 excerpt checks passed. The combined **14-row blinded review** is `reports/local/s2-source-blind-review-mixed-20261031.csv`, with all human correctness fields empty and no frozen owner expected answers. The private aggregate is `reports/local/s2-source-mixed-original-custody-audit-20261031.json` and the raw capture is kept outside Git.

The same `scripts/s2-source-private-review-audit.py` now exports the blank-verdict private CSV via `--review-csv` and refuses to place it outside the capture's directory. Seven Python tests validate UTF-16 offsets, original SHA-256, citation identity, blank verdicts, private path restriction and abstention rows. No reviewer has independently adjudicated the claims or verified the negative labels; **the production answer correctness numerator remains unknown**.

Recommended next integrated step: independently adjudicate the blinded positive claim and negative abstention rows; resolve the seven SOURCE custody holds by indexing unique original-anchored windows rather than synthetic RST/HTML; only then scale the same single HTTP pipeline to the full 120 positive/120 negative cases and report answered precision, abstention specificity, end-to-end latency, model cost and regression by language. Do not promote these shadow SOURCE snippets to governed knowledge without the existing reviewed-source authorization workflow.

## SOURCE Reader/Writer exact-original-frame parity and post-Reader freshness

Two regression tests exposed a consistency defect between Reader and Writer original passages and a freshness gap after Reader inference. The implementation and security validation address both:

- The existing SOURCE Reader observations accept an explicit **original-bound window descriptor** (the already verified SOURCE artifact ID, unit key, raw SHA-256, raw original bytes and UTF-16 start/end). The Reader no longer evaluates a projected SOURCE unit body while the Writer sees a different expanded raw original. Both evaluate the same literal verified slice; neither overwrites the candidate's unit identity or grants trust.
- The new `evidenceFrame` contains only `RAW_ORIGINAL`, source SHA, bounded UTF-16 offsets and SHA of the window. Every accepted frame proves the entire raw object's SHA and exact unit-body hash, confirms the projected candidate uniquely maps into this original, checks window boundaries, and prevents surrogate-pair splits. A forged source/unit/digest, excessive window or mismatched text returns `STRUCTURALLY_REJECTED/SOURCE_ORIGINAL_WINDOW_INVALID` **without calling the Reader**. Original-free legacy Reader use remains supported for existing non-Writer, noncanonical observation callers.
- The authenticated evaluation-only SOURCE Writer route now revalidates the **same packet hash, actor, source read scope, current source revision, raw object bytes and original span** not only after Writer inference but **again after Reader inference**, before writing to the existing private review sink or returning diagnostic results. Revocation and raw-object corruption occurring while Reader is executing return HTTP 409 and produce no private capture. No new external review provider or alternate query pipeline is introduced.
- Only nonsecret, non-admitted proposal statuses/hashes/offsets can appear in the 200 response; neither Reader `SUPPORTS` nor Writer structural validity means semantic correctness or production admission. `questionReaderObservations` now retain original evidence-frame identity so later private blinded reviewers can distinguish raw original offsets from projected-unit offsets. The shared contracts and portable ContextPacket JSON schema were extended accordingly.

Focused tests exercise: Reader and Writer use identical original window, genuinely supported original offsets with `admitted=false`, mismatched/corrupted/changed source frame rejection, revoked source during Reader inference and original corruption during Reader inference (HTTP 409, private sink not invoked). Production feature flags stay opt-in and off by default. This is a security/custody integration correction, NOT an S2 acceptance or answer-accuracy benchmark.

Current limitations: no independent human-reviewed full-corpus 120/120 correctness or complete negative-probe specificity; the 14-case blinded review is a private artifact, not publicly distributable gold. Revalidate Node 24 and exact-SHA CI before attributing any complete release gate to this local branch. The parent PR #38 remains draft, and its existing CI applies only to its remote SHA.

## Strictly original-bound rescue of transformed SOURCE units: paired control

A recurrent gap is that a `source_projection_units.body` may be a Markdown/RST/HTML rendering of a true original, but the full rendered body does not occur literally in raw original bytes. The standard unique exact/whitespace-equivalent origin check remains authoritative and unchanged. When it fails, **only the evaluation-only SOURCE Writer route** may optionally invoke `locateOriginalSourceSpanFromAnchors`, behind `AKP_S2_SOURCE_ANCHOR_BRIDGE_ENABLED=true` (**disabled by default**).

The fallback never sends projected or reconstructed text to either Reader or Writer. It requires **at least two nonoverlapping, unique verbatim anchors** of 40–72 characters from the projected unit, found in the _same SHA-256 verified immutable raw object_, in the same order, at least 96 projected characters apart, with a raw interval at most 2,048 UTF-16 units and bounded spacing drift. Ambiguous, inverted, repeated, distant or single anchors fail closed; the resulting passage consists only of `original.slice(startUtf16,endUtf16)`, carrying matching mode `ORIGINAL_ANCHOR_BRIDGE`. The standard raw-custody/actor/packet checks run before and after Writer and Reader inference. The unchanged SOURCE candidate ID/body hash is not rewritten. The separate `bridgedOriginalReferences` diagnostic is a **count**, never raw text or new admission authority. If no verifiable passage remains, model inference is withheld.

**Same-workflow controlled 12 positive / 12 owner-proposed negative runs:** existing original archive, active E5 retrieval, max four persisted SOURCE ContextPacket references, bounded original windows, same pinned local Qwen 2.5 7B model and deterministic request parameters. All routes and private authorization remain unchanged.

| Structural outcome                                                               | Bridge disabled / prior implementation | Bridge enabled |
| -------------------------------------------------------------------------------- | -------------------------------------: | -------------: |
| Proposed positive: affirmative structurally valid, **not semantically reviewed** |                                   9/12 |          10/12 |
| Proposed positive: Writer structural rejection                                   |                                   2/12 |           1/12 |
| Proposed positive: raw-original custody withheld                                 |                                   1/12 |           1/12 |
| Proposed negative: Writer abstained after inference                              |                                   5/12 |           5/12 |
| Proposed negative: original-custody withheld before inference                    |                                   7/12 |           7/12 |
| Proposed negative: generated affirmative                                         |                                   0/12 |           0/12 |
| All production claims admitted                                                   |                                      0 |              0 |

One Pandas ES case improved from a rejected model output to a structurally valid affirmative; its run included **one** anchor-bridged raw-original reference. A Celery ES case also used one anchored passage but retained its prior structural affirmative status. All other family statuses remained unchanged. This is an initial paired inference diagnostic: **not evidence that the Pandas answer is correct**. No gain for the seven negative original-custody holds. The 12 owner-proposed negatives are not independently certified gold, and model output remains nonadmitted.

Local private per-case results, not for Git: `reports/local/s2-http-positive-anchor-bridge-20261031.json`, `reports/local/s2-http-negative-anchor-bridge-20261031.json`, baseline `reports/local/s2-http-e5-four-original-window-20261031.json` and `reports/local/s2-http-negative-e5-writer-four-window-20261031.json`. The existing shared `scripts/s2-http-source-writer-audit.py` records the bridge count. Reproduce the opt-in arm by starting the same local API with `AKP_S2_SOURCE_ANCHOR_BRIDGE_ENABLED=true` and the existing E5/Writer opt-ins; unset the flag to reproduce the baseline. Do not alter the original question selection, seed, embedding model or Writer prompt between arms.

**Disposition:** retain as disabled-by-default original-custody enhancement in the existing Reader/Writer pipeline, not as a new RAG engine. Any promotion requires independent review of the newly affirmative Pandas answer, expanded real-case coverage (all 120 positive and 120 negative), and Node 24 exact-SHA checks. The seven remaining negative custody holds should not be bypassed by treating unsupported source snippets as canonical evidence; work on upstream SOURCE projection provenance and ranking rather than loosening raw-original/authorization checks.

### Private follow-up review for the newly affirmative Pandas case

With the **same pinned model, opt-in original-anchor bridge and E5 + four references**, a second authenticated run reproduced the positive Pandas ES structural result. The existing private review sink captured one Pandas question, one atomic claim and **four verified raw-original passages**. The unchanged `scripts/s2-source-private-review-audit.py` validated their SHA-256 and UTF-16 custody and exported the original-blinded reviewer forms separately. The claim's full text does **not** match its cited original as a verbatim substring because the RST source includes line breaks; preliminary source inspection nevertheless finds the explicitly requested `RangeIndex` in the cited original. No independent human reviewer has certified claim faithfulness, question resolution or gold status.

These local-only, git-ignored files are available to the authorized reviewer **in this order**: `reports/local/s2-source-pandas-anchor-source-only-review.csv` (question and originals, without Writer answer), then `reports/local/s2-source-pandas-anchor-claim-review.csv` (generated assertion and citations). The separated raw capture is `reports/local/s2-source-private-review-pandas-anchor-20261031.jsonl`, and its independent custody report is `reports/local/s2-source-pandas-anchor-custody-audit.json`. Both CSVs contain exactly one row with **blank verdict and reviewer identity fields**. Review data and model answers must not be checked in or published. Earlier 14-case reviewer annotations were neither overwritten nor counted as new validation.

## SOURCE original-format eligibility and corpus-wide Writer replay preparation

The current source corpus contains twelve immutable originals and 4,502 projected SOURCE units. The Go language-specification original is stored as `text/html`, with 1,535 projected units. Prior native SOURCE Writer evaluation permitted only `text/plain` and `text/markdown` raw originals, so even a verified HTML unit was rejected before literal-original anchoring. This was a media-format eligibility gap, not authorization to trust HTML output.

The evaluation-only `/v1/s2/source-discovery/generate-audit` route now permits **`text/html` only under `AKP_S2_SOURCE_HTML_ORIGINAL_ENABLED=true` (default off)**. It reads the SHA-256-bound raw object as UTF-8 **text**, never as browser markup or executable HTML, and still requires original-bound exact/whitespace/two-anchor mapping, immutable unit identity, current `source:read` and `eval:run` permission, current ContextPacket and post-inference object and ACL rechecks. Existing HTML documents never become canonical knowledge or governed Writer admissions. The original SOURCE material remains untrusted and susceptible to prompt injection like other untrusted source text; the feature is strictly local evaluation, not a production release proposal. Synthetic Fastify tests confirm default rejection and opt-in original-bound, non-admitted execution without leaking raw HTML.

**Matched E5 / four ContextPacket references / same local pinned Writer control (12 owner-proposed answerable questions):** with verified original-anchor bridge on but HTML disabled: 10 structurally affirmative, one structurally rejected, one raw-original custody hold (Go). With opt-in HTML: **11 structurally affirmative, one structurally rejected, zero original-custody holds**. The Go ES question moved from pre-inference hold to a structurally valid affirmative, **not yet independently evaluated for factual correctness**. A focused Go ES owner-proposed negative test still yielded a model abstention.

**Negative full 12-family preliminary run with HTML enabled:** nine real model abstentions, one raw-original hold, and **two HTTP 503 `S2_SOURCE_WRITER_UNAVAILABLE`** under concurrent repository validation; those two are failed evaluation attempts, not abstentions, false positives or correct negatives. A controlled clean-load retry is required before giving a comparable full 12-case negative result. No negative affirmative generation was observed in completed responses. Earlier HTML-off negative control was five model abstentions and seven original-custody holds. These author-proposed negative labels remain unverified by an independent reviewer.

The same tracked `scripts/s2-http-source-writer-audit.py` now supports `--selection ALL --offset N --max-cases 24` for deterministic, balanced batches covering 120 positive and 120 negative owner-proposed cases, **one continuous authenticated ContextPacket→raw original→native Writer→Reader/custody flow**, with optional `--family` for controlled single-family diagnostics. A portable synthetic 240-case selection test and the real frozen private manifest both verify 120 distinct cases per disposition, 60 EN/60 ES, first 24 consisting of exactly two questions per each of twelve families, and no repeated IDs. Use offsets 0, 24, 48, 72, 96 for each disposition. All batch artifacts, credentials, model outputs and unblinded owner answers remain exclusively in ignored `reports/local/`. A generated answer is not independent semantic gold; `productionAnswerAccuracyMeasured=false` and `claimsIndependentlyAdjudicated=false` remain mandatory.

**Discarded control:** expanding ContextPacket from four to six discovery references while still submitting at most four verified original passages produced no positive/negative status improvement in the matched 12+12 trial (positive 10/12 structurally affirmative, negative five actual abstentions and seven custody holds). The six-reference Writer change and its tests were **reverted** instead of retained as another unused runtime switch. The bounded full-corpus evaluator is retained; no general SOURCE ranking or retrieval-admission threshold changed.

Remaining gates: clean-load negative 503 replay; independent blinded review of the newly generated Go HTML answer and prior positive/negative reviewer queues; full 120+120 same-route replay and EN/ES regression metrics; release-controlled Node 24 validation/CI. Do not interpret additional structural positives as correct answers, and do not turn on HTML or anchor bridge flags in production.

### Completed isolated negative availability retries and private Go HTML reviewer capture

The two HTTP 503 Writer unavailability cases observed while Node24 repository validation was consuming the model's resources were **rerun individually without concurrent compilation**, through the SAME authenticated ContextPacket→native Writer route, still using E5, four source references, raw original windows, anchor bridge and HTML original opt-ins. Pandas ES and scikit-learn EN both returned HTTP 200 `SOURCE_WRITER_ABSTAINED`. They were not silently reclassified in the original JSON; separate ignored retry receipts preserve their provenance: `reports/local/s2-http-html-neg-pandas-retry-20261031.json` and `reports/local/s2-http-html-neg-scikit-retry-20261031.json`.

Combining that clean-load retry _explicitly_ with the original 12-family HTML-enabled negative sample yields **11 genuine Writer abstentions, 1 raw-original custody hold (Celery ES), zero affirmative answers and zero unresolved 503**. This does not measure blind negative specificity, as the negative labels are owner-proposed; notably the one custody hold never invoked the model. Do not conflate observed abstentions, rejected requests and independent correctness.

The newly unlocked **Go ES HTML-backed affirmative case** was also run through the **existing private in-process S2 reviewer sink** (separate ignored local receiver, no new endpoint). Its claim captured one model answer and four raw-original citations. The existing independent **original-byte SHA256/UTF16 custody auditor** confirmed all four passages; **zero statements were exact verbatim substrings** of their cited passage (the Writer paraphrases raw HTML), so semantic entailment is unresolved rather than automatically failed or approved. The Go user question asks which programming domain influenced the design of Go as a general-purpose language; the Writer's provisional answer references systems programming. This is a potentially relevant factual response, **not independent human approval**.

A one-row blinded reviewer pair was generated exclusively under git-ignored `reports/local/`. The reviewer must complete `s2-source-go-html-source-only-review.csv` first (question and verified originals, **without Writer text**), then `s2-source-go-html-claim-review.csv` (atomic claim, proposed answer and cited raw original). The files contain zero pre-filled verdicts and no independent reviewer identity. Full authorized raw capture: `s2-source-private-review-html-go-20261031.jsonl`; custody-only report: `s2-source-go-html-custody-audit-20261031.json`. No private records or credentials have been staged to Git.

The full repository `pnpm check` passed under installed **Node v24.20.0** (37/37 task graph; 240 API unit tests, 733 retrieval tests, other packages, with environment-gated integration suites still skipped), and `pnpm build` passed, including the web/Next.js build. Format, contracts, docs, generality and secret scanning passed. Adding portable `scripts/test_s2_http_source_writer_audit.py` initially made the tracked generated classification stale; refreshing via the documented `pnpm hygiene:write` then `pnpm hygiene:validate` resolved the stale inventory. A green local Node24 run is **not** a remote exact-SHA PR CI result; the draft PR still points to its older remote SHA. Semantic release is still blocked by missing independent blind reviews and the full 120+120 HTTP Writer run.

### Original-bound recall eligibility diagnostic

The remaining owner-proposed negative case selected four projected bodies of only two or three characters. Such units cannot satisfy the existing original locator's minimum of twelve UTF-16 code units. This attributes the observed custody hold to candidate eligibility before the Writer; it does not establish a missing-source or semantic-admission defect.

`AKP_S2_SOURCE_ORIGINAL_BOUND_RECALL_ENABLED=true` optionally excludes units that fail the locator's minimum-length and outer-whitespace prerequisites **before SQL LIMIT**, in both lexical and E5 SOURCE retrieval. The default remains disabled. PostgreSQL code-point length is adjusted for astral characters to match JavaScript UTF-16 length, and the explicit trim-character set matches JavaScript `trim()`. Passing this filter proves neither unique original mapping nor semantic relevance; all existing original SHA, span, authorization and post-inference checks remain required.

The generated SQL eligibility predicate passed nine synthetic cases on the isolated PostgreSQL laboratory, including astral characters, tabs, NBSP, BOM and short ASCII text. The query used only a VALUES CTE and changed no stored data. Four focused SOURCE/Reader/Writer suites passed 52 tests under Node 24.20.0, and the API typecheck passed. These results are predicate and regression evidence, **not a successful real-case HTTP replay**. The attempted laboratory MinIO-start and experiment-freeze operation was rejected by the execution policy, so the paired HTTP comparison remains pending. No answer-quality improvement or promotion is claimed.

The pre-existing private HTTP receipts were subsequently located and reconciled by exact question-key sets against the HTML-enabled baseline (including the two explicitly recorded negative retries). They record four references, twelve families and six cases per language in each arm, HTTP 200 throughout, and no production admission: positive structural statuses remain **11/12 review-required affirmatives + 1/12 withheld output**; negative outcomes improve from **11 abstentions + 1 custody hold** to **12 actual Writer abstentions**, with zero affirmative outputs. The previously held negative case reaches the Writer and abstains. These are historical results for the initial eligibility filter, not a new replay of the subsequent Unicode-compatibility correction, nor independent answer/abstention correctness.

Private receipts remain ignored: `reports/local/s2-http-pos-original-bound-recall-12-20261031.json` (SHA-256 `4b6dc688b2450c81dc14e50985f24d7cc928839733fb62b3c50c4345a65b1c9c`) and `reports/local/s2-http-neg-original-bound-recall-12-20261031.json` (`0e343dce67a795bb21a0072dd6c5884f691ffba37d72bc72bbbcafcaf91dbb6c`). Their evaluator output does not itself contain a complete model/config/tree freeze, so it cannot certify exact-current-tree promotion. The full 120+120 replay and independent semantic adjudication remain pending.

Node 24 follow-up validation of this eligibility change: lint, typecheck and module/import boundaries passed. The full `pnpm check` invocation failed at API `health.test.ts` after its unchanged 30-second timeout; the other 240 API tests passed. The same health test then passed alone in 10 seconds without increasing its timeout. The isolated pass does not turn the failed full invocation into a green gate. Contract, documentation, hygiene, formatting, generality and secret validators passed; infrastructure-dependent skipped suites are not evidence of integration success.

A read-only SQL comparison over all **4,502 existing projected units** found **4,218 eligible units under each predicate and zero eligibility differences** between the initial filter and the UTF-16/trim-compatible correction. Thus the compatibility fix changes synthetic Unicode edge cases without changing eligibility on this particular stored corpus. The remaining 284 units fail the eligibility prerequisites. This comparison does not replace model/config provenance, a current-tree HTTP replay or independent semantic evaluation.

The workspace build completed successfully under Node 24.20.0. A subsequent full test-graph attempt with `--concurrency=2` also failed: API health exceeded 30 seconds and one existing Writer-custody test exceeded 5 seconds; 239 other API tests and all 733 retrieval tests passed in that attempt. No timeouts, assertions or production concurrency settings were changed. These failures remain part of the validation record rather than being hidden by the successful focused suites.

### Follow-up owner-provided Pandas and Go review annotations

The two previously blank follow-up reviewer pairs are now populated. Regenerating their protected CSV fields from the original private captures confirmed unchanged questions, Writer outputs, citations and originals; all eight supplied passages passed SHA-256/UTF-16 custody, and all original hashes match bytes in the frozen source archive. Both source-only quotes are literal substrings, both reported source-review timestamps precede the claim-review timestamps, and both pairs identify a reviewer. Each source is labelled `ANSWERABLE_EXPLICIT`, each claim `SUPPORTED`, and each answer as addressing its question.

These are **two owner-provided annotated follow-up cases**, selected after inspecting the earlier failures. Reviewer identity, actual blinding and procedural independence are not independently certified. They are not a fresh family-disjoint holdout, a full-corpus accuracy estimate or permission to admit SOURCE claims. The earlier fourteen-case annotations remain separate and unchanged. Private validation receipt: `reports/local/review-validation-1e1afcde/annotation-validation.json`; private originals, answers, quotes and reviewer identity remain uncommitted. S2 stays open and production admission stays disabled.

The subsequent complete API unit suite passed **241/241** with `--fileParallelism=false` and unchanged timeouts. This records a successful serial diagnostic run alongside, rather than replacing, the failed concurrent gate attempts. No repository concurrency configuration was changed.

### Full-cohort evaluator integrity

The existing HTTP Writer evaluator now rejects unknown families, languages, dispositions and duplicate case identities before sending requests. It refuses to overwrite inputs or existing reports. Reports identify the exact archive and evaluator bytes by SHA-256, hash the ordered batch identities, and explicitly distinguish planned/completed observations, a complete batch and a complete ALL-selection disposition. Interrupted or stratified/family-filtered runs cannot masquerade as a completed 120-case disposition. Eight synthetic tests pass, including interrupted output and protected-input preservation. These report fields do not certify the running server/model/index configuration: `runtimeProvenanceVerified` remains false and requires separately verified runtime evidence. No retrieval, Writer prompt or admission behavior changes.

The earlier compound-command policy rejection did not establish a general Docker restriction: a later explicit, isolated `docker start akp-s2-eval-minio-1` was accepted by the same executor. No security control was disabled or bypassed. This removes that startup obstacle; the full measured replay is still pending.

### Writer atomic claim whitespace delimiter hardening

The full 120+120 SOURCE Writer run produced 25 structurally withheld positive outputs. Twenty had reason `CLAIM_GAP_OR_UNAUTHORIZED_CITATION`, which conflates missing answer coverage, invalid cited IDs and formatting disagreement. The frozen HTTP receipts deliberately do not contain every rejected raw provider response, so the relative contribution of these causes is **unknown**. Do not relabel those 20 as recoverable or semantically correct.

The existing strict native Writer observer now tolerates **only Unicode whitespace between two otherwise exact, complete, cited atomic claims**, and optionally trailing whitespace after the final complete claim. It does not strip, normalize or rewrite the generated answer. `AtomicWriterStatement.startUtf16/endUtf16` remain the exact offsets into the unmodified answer; any uncited non-whitespace text, uncited leading text, invented citation ID, nonmatching claim, malformed schema, hidden abstention claims or incomplete coverage still fails closed. The change lives in the existing evaluation package, not a new RAG mode. Native evidence/citation authority, private review, production flags and admission semantics are unchanged.

Regression proof: 19/19 Writer tests, including multi-claim whitespace and adversarial missing-content checks; all 530/530 evaluation-package tests, Node 24.20.0 evaluation typecheck, repository docs and hygiene validators pass. **No post-change 240-case inference replay has been performed**, so this slice makes no new claim about accuracy, recall, negative FAR or the number of recoverable positives. A paired fixed-source/model/context benchmark with access to the actual rejected model bytes is needed before attribution. The full-cohort baseline remains 77 structurally reviewable positives, 25 held, 14 abstentions, 4 unavailable; 120/120 owner-proposed negatives abstained. No answer correctness certified.

### 2026-11-01 original-neighbor window padding experiment — NOT promoted

A custody-only evaluation of **91 captured positive** questions with privately proposed original quotes found **89** cases with their first proposed quote somewhere in the already authorized original objects, **63** with that quote in a Writer-presented 320 UTF-16 unit-per-side window, and **69** in a simulated 512-per-side extension (6 gains, 0 losses for exact proposed-quote inclusion). This is owner-proposed quote coverage of existing private captures, not source-independent gold, model correctness or a new 120-case retrieval measurement. The balanced lexical shift experiment lost one previously covered Redis quote and gained none; it was also rejected. Private, ignored diagnostics: `reports/local/question_window_gap_diagnostic.py`, `reports/local/window_shift_proxy.py`.

The 512 extension was implemented **temporarily as an opt-in only**, with two Fastify tests proving original-byte/Reader/Writer frame equality and fail-closed behavior when the core original-window flag was disabled. Its **actual** authenticated, frozen-corpus Qwen 2.5 7B HTTP A/B (12 positive + 12 owner-proposed negative in each arm, E5 four SOURCE references, same code/seed/model/flags except padding, no concurrent test workload) produced:

- **320 existing default:** 11/12 positive `SOURCE_WRITER_CLAIM_REVIEW_REQUIRED`, 1/12 `WITHHELD_SOURCE_WRITER_OUTPUT`; **12/12 negatives actual Writer abstentions**.
- **512 experimental:** 9/12 positive candidates, 3/12 output holds; **12/12 negatives actual Writer abstentions**.
- **Regressions:** Pandas ES and NumPy EN changed from candidate output to withheld `CLAIM_GAP_OR_UNAUTHORIZED_CITATION`. No structurally positive gain. Mean reported provider time increased from ~3,659 ms to ~4,283 ms for positive cases and ~1,585 ms to ~1,834 ms for negative cases. These are conditional provider times, not total request latency. Zero 503 in both arms.
- All 48 requests were HTTP 200 with no production admission; owner-negative labels and positive candidate status remain NOT independently adjudicated.

**Decision: REJECT 512** because increased literal quote coverage did not improve the end-to-end answer candidate outcome and caused two positive regressions. The temporary Writer route/test changes were restored; **320 remains the sole window behavior**, with no new production or shadow feature flag. Two-arm private receipts remain under git-ignored `reports/local/s2-window{320,512}-{positive,negative}12-20261101.json`, checked by `reports/local/compare_source_window_paired_20261101.py`. No original/answer texts belong in Git.

### Distinguishable native Writer structural reject causes

The 120-positive baseline had 20 cases with a previous combined `CLAIM_GAP_OR_UNAUTHORIZED_CITATION` reason; those cases are not recoverable or even classifiable by replaying only the public JSON report. The **existing** `observeS2AtomicNativeWriter` now rejects the same unsafe payloads but exposes only stable, text-free reason codes:

- `CLAIM_SHAPE_INVALID` — wrong keys/types or empty atomic claim;
- `CLAIM_CITATION_UNAUTHORIZED` — citation not in the frozen SECTION IDs;
- `CLAIM_TEXT_GAP_OR_MISMATCH` — claim does not start at the current UTF-16 position of the original answer.

No model-generated content is echoed. All validators, exact UTF-16 offsets, frozen original checks, abstention semantics and `releaseGateAccepted=false` remain unchanged. The provider and Writer request are unaffected. This is **diagnostic attribution**, not a factual/structural acceptance gain. Existing integration regression expectations and focused Writer tests were updated. Historical results retain their original combined reason string; do not silently redistribute their 20 cases into the new categories. Rerun the full same-corpus 120+120 after future retrieval/Writer evidence changes to measure cause-specific failure rates and independently adjudicated correctness. The unrelated local `apps/api/package.json` change remains unstaged and untouched.

### Paired HTTP cohort replay and annotation identity, November 2026

The existing `scripts/s2-http-source-writer-audit.py` can replay the frozen 240 owner-proposed questions through **one** authenticated SOURCE search → ContextPacket → source-original custody → Reader/Writer audit path. Use `--selection ALL --offset N --max-cases 24 --candidate-limit 4` for each `N = 0, 24, 48, 72, 96`, separately for dispositions `EXPLICITLY_DECIDABLE` and `NOT_SUPPORTED`. Keep data, tokens and outputs under ignored `reports/local/`; never stage private answer/citation text.

`scripts/s2_writer_cohort_compare.py` checks the source ZIP's SHA-256 and all **240** case identities before reporting any paired old/new classification. It rejects missing and duplicated rows, changed corpus/evaluator within one arm, altered candidate limit, spoofed semantic-adjudication flags and unexpected family/language/disposition identities. The historical positive arm consists of the **five** completed rows from the interrupted first run plus the complete offset-five continuation; the negative arm contains 120 complete rows. This interrupted-then-resumed baseline is valid only after key-set verification. The comparison reports status transitions and current rejection reasons for the cases whose historical status was the combined `CLAIM_GAP_OR_UNAUTHORIZED_CITATION`; **replayed model responses may differ even at identical temperature/seed**, so a changed reason is not a forensic reclassification of the exact historical rejected output. The report is a **structural diagnostic only**, with semantic correctness, independent label adjudication and production release all explicitly false.

A separate private original/claim identity check found the previous 14 owner-reviewed cases among the full-cohort 211 captured rows. All 14 generated answers matched, but only **13/14** matched the complete tuple (answer, statement, citation ID, original SHA-256, verified excerpt and abstention). The separately owner-reviewed Go sample matched the full tuple for **1/1** cases. Differences in citation ID prohibit automatic transfer of verdicts even when the text is the same. Neither the previous reviewer identity nor the source-first blinding procedure has been independently attested; these are **owner-provided review annotations**, not certified gold. The 211-case full-cohort review files remain unadjudicated. Do not fill any reviewer-verdict fields by script, and do not import previous judgments into newly generated answers unless exact evidence identity and independent review are established.

Baseline previous frozen 120-positive statuses: 77 reviewable candidate responses, 25 withheld outputs, 14 abstentions and four model-unavailable attempts. The 120 owner-proposed negatives all abstained. Neither arm measured independent answer correctness. Later replays are evaluated in separate reports with their own code SHA, model digest, corpus and index provenance checks; no statuses from different revisions may be silently pooled.

### Complete 240-case native Writer replay after structural error separation — 2026-11-01

A local authenticated Qwen 2.5 7B audit at `1c87420c` ran **all 240 frozen owner-proposed questions** through the same E5 SOURCE retrieval → ContextPacket → verified raw originals → native atomic Writer → query/claim Reader audit. Each disposition was processed in five deterministic 24-case batches. Inputs: the unchanged frozen evaluation ZIP digest `70360773514b9ec08cb3ea73de438d2ee88a65d6f9d7146c30cda734ccae9fc3`, **four** source references per query, and installed local Writer digest `845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e`. PostgreSQL still exposed **4,502** SOURCE units and **4,502** embeddings after the run; a full byte-for-byte index snapshot attestation equivalent to the original full-cohort preflight **was not repeated**. Experimental source-custody, original-window, anchor bridge, HTML original and original-bound recall flags remained locally enabled; no production flags changed.

The private cohort parser independently verified **240 distinct immutable question IDs**, 60 EN and 60 ES in each disposition, unchanged ZIP SHA-256, consistent evaluator version within each arm, valid per-case family/language/disposition identity and zero production-admitted/release-approved rows. All **240 HTTP requests were 200 and actually invoked the model**.

| Frozen owner-proposed positive status | Prior run `b89f024b` | New `1c87420c` |
| ------------------------------------- | -------------------: | -------------: |
| Structurally reviewable candidates    |                   77 |         **85** |
| Withheld Writer outputs               |                   25 |         **21** |
| Model abstentions                     |                   14 |         **14** |
| Model-unavailable attempts            |                    4 |          **0** |

Positive candidate counts by language: **EN 43→49**, **ES 34→36** out of 60 each. Four historical unavailable attempts became three candidate answers and one held answer. Five historical holds became candidate answers. No other positive status transitions were observed. The entire 120-negative owner-proposed cohort stayed at **120/120 actual Writer abstentions**, 60 per language, zero provisional affirmative and zero HTTP-unavailable. These counts measure _structural reviewability_ on proposed cases, not factual accuracy or independently confirmed negative specificity. Repeated local Qwen inference may differ even with temperature 0 and a fixed seed; the new code did not intentionally change the model prompt, source ranking or structural acceptance decision, so the eight-candidate net improvement cannot be causally attributed to the reason-code refactor.

**Cause-specific new 21 output holds:** `CLAIM_TEXT_GAP_OR_MISMATCH` **16**, `INCOMPLETE_ANSWER_COVERAGE` **3**, `ABSTENTION_WITH_HIDDEN_CLAIMS` **2**. No `CLAIM_CITATION_UNAUTHORIZED` or `CLAIM_SHAPE_INVALID` occurred in this sample. For the 20 historical cases previously given the combined `CLAIM_GAP_OR_UNAUTHORIZED_CITATION`, 15 new generations now report `CLAIM_TEXT_GAP_OR_MISMATCH` and five produce structurally reviewable candidates. **Do not rewrite historical categories**: the raw rejected bytes were not retained, so these are per-question replays, not reassessments of the identical output.

Private inspectable evidence remains in ignored `reports/local/cohort-reason-split-20261101/`: ten offset-specific HTTP JSON reports and `paired-240.json`, containing their SHA-256 input hashes, per-question transitions and all failure causes. The comparator and its synthetic fail-closed tests are tracked under `scripts/s2_writer_cohort_compare.py` and `scripts/test_s2_writer_cohort_compare.py`. They never mark model answers correct or transfer reviewer verdicts. The **previous** 211-case source/claim reviewer queue remains unadjudicated and the prior small owner-reviewed annotations are not independently certified; moreover the present replay uses the plain privacy-preserving Writer HTTP endpoint **without a fresh private text/citation capture**. Accordingly the new 85 candidate answers cannot be semantically scored from this run alone.

**Next targeted investigation:** reproduce the 16 `CLAIM_TEXT_GAP_OR_MISMATCH` cases with authorized, private frozen-provider-byte diagnostics before any change to acceptance; distinguish punctuation/segmentation defects from genuinely omitted assertion content and preserve the exact per-claim offsets. Do not force statements to match by rewriting answer text, weakening citation checks or using owner-proposed quotes as inference inputs. Independently adjudicate blinded claim/abstention evidence before any production accuracy, source promotion or PR merge claim.

### SOURCE retrieval vs Writer quality scorecard — November 2026

A new tracked, source-backed offline evaluator `scripts/s2_retrieval_writer_quality_scorecard.py` joins the **same 120 owner-proposed positives and 120 negatives by immutable case SHA**, validates the source ZIP and the complete Writer cohort, and retains the report solely under ignored `reports/local/cohort-reason-split-20261101/`. The private output `retrieval-writer-quality-scorecard-context-ready.json` contains Wilson 95% intervals, HTTP p50/p95 latency and a 35-case hash-only triage. Its numbers are historical observations from **different HTTP retrieval and Writer runs**, not same-request controlled causal comparisons or independent truth judgments.

| Measure on the 120 proposed positive questions                         | Earlier lexical-only SOURCE run | Later SOURCE retrieval report |
| ---------------------------------------------------------------------- | ------------------------------: | ----------------------------: |
| Owner-proposed original family found at rank 5                         |                104/120 (86.67%) |              118/120 (98.33%) |
| Original raw-span coverage of >=90% of owner-proposed quote at rank 5  |                 43/120 (35.83%) |               59/120 (49.17%) |
| Original raw-span coverage of >=90% of owner-proposed quote at rank 10 |                 47/120 (39.17%) |               65/120 (54.17%) |
| Original raw-span coverage of >=90% of owner-proposed quote at rank 20 |                 54/120 (45.00%) |               66/120 (55.00%) |

The historical retrieval evaluator hardcodes `embeddingMode: NOT_ACTIVE_SOURCE_LEXICAL_ONLY`, including in the later report. Hence these receipts **cannot independently attest runtime E5 activation**; the deltas are descriptive and MUST NOT be attributed causally to E5 without same-environment runtime provenance. The later run's total retrieval p50/p95 was 1,623.12/3,649.24 ms; the independent Writer run's HTTP end-to-end p50/p95 over the 240-case cohort was 5,476.96/11,561.81 ms. These are separate runs, not additive latency stages.

At `1c87420c`, the Writer was structurally reviewable for 85/120 positive proposals (70.83%, Wilson 95% 62.16–78.22%), held 21/120 (17.50%) and abstained 14/120 (11.67%). All 120 owner-proposed negative cases abstained; **negative truth labels have no independent gold**. Of the 35 unresolved positive questions, a _separate retrieval run_ covered the proposed quote at rank 5 in 12/16 text-mismatch cases, 2/3 incomplete-answer cases, 1/2 hidden-claim cases and 0/14 abstentions. This suggests where to investigate but DOES NOT demonstrate that the identical evidence reached the Writer on those requests. The rejected Writer report's `sourcePassageCount=0` is a schema fallback rather than proof that no passages were verified; the scorecard now marks rejected passage counts unknown.

For a future **same-HTTP-request** measurement, the existing `scripts/s2-http-source-writer-audit.py` now checks the immutable SHA-256 of each selected ContextPacket SOURCE original against its frozen owner-proposed family; its per-case metrics `proposedOriginalFamilyHitAt1`, `proposedOriginalFamilyHitAt4` and `proposedOriginalFamilyRankInContext` describe the **up-to-four references delivered to the Writer route in ContextPacket, before raw-original custody may exclude any individual reference**. They do not measure which verified passages were ultimately presented to the model, and remain distinct from the 20-candidate retrieval probe. A digest of exact ordered source-artifact/unit/body identities enables stable private comparison without writing any document, query, response or token. Missing/malformed source identities and duplicates fail closed. The scorecard consumes these fields only if present for **all** positive questions; historical Writer reports have no such field and retain `directWriterContextFamilyHitAt4Rate=null`, not 0% or 100%.

This instrumentation changes **only private evaluation scripts and tests**, not ranking, prompt, SOURCE custody, Reader/Writers, ACL, feature defaults or admission. Literal quote coverage is still an owner-proposed **locator proxy**, not semantic entailment or relevance precision. Source-first independent human gold, valid Reviewer procedures, frozen provider-byte attribution for the 16 rejected claims, reverified model/index/config provenance and a new full fixed-input 120+120 replay remain OPEN. Do not merge or grant production authority based on these percentages.

### Frozen S2 replay readiness, November 2026

The read-only tool `scripts/s2_frozen_writer_replay_preflight.py` now validates the frozen 240-case archive against a previous immutable preflight receipt, verifies all 12 raw-original SHA-256 hashes and all 60 EN/60 ES proposed positive and negative case identities, checks that the private authentication state is present without printing it, and probes the existing local isolated PostgreSQL/MinIO, Ollama and API services. It **never starts services, mutates a database, invokes the Writer, reads out credentials, or accepts missing runtime infrastructure as a successful replay**. It writes only aggregate booleans/counts to an ignored local JSON receipt. The historical `embedding_generations` table does **not** represent this SOURCE E5 index; the correct table is `source_projection_embeddings`. The preflight tests explicitly protect this separation.

At the local S2 code base `07beca35`, the frozen evaluation ZIP SHA remains `70360773514b9ec08cb3ea73de438d2ee88a65d6f9d7146c30cda734ccae9fc3`. Read-only PostgreSQL checks found **4,502 SOURCE projection units and 4,502 matching 384-dimensional SOURCE vectors**, 12 ready embedding states with expected-unit sum 4,502, zero orphaned vector identities, zero vector/unit body-SHA mismatches and zero unready or profile-mismatched vector rows. This is a **structural index-integrity check**, not a byte-for-byte reconstruction of the older `indexContentsSha256` attestation.

The API on loopback port `18080` and Ollama on `11434` were **not listening**. Hence `transportReady=false`, the pinned model digest could not be live-verified, `currentFullIndexSnapshotAttested=false`, `exactComparableReplayCertified=false` and **zero new post-`544eac12` model responses were produced**. The original 240-case results are retained unchanged. The output is private under `reports/local/cohort-reason-split-20261101/replay-readiness-index-validated.json`; it records failure codes and index counters but no source text or private tokens.

To rerun after the approved local Ollama and isolated API services are manually available, invoke:

```powershell
python scripts/s2_frozen_writer_replay_preflight.py --dataset <frozen-approved-archive.zip> --previous-preflight reports/local/full-cohort-45130bfb/preflight.json --state reports/local/s2-http-run-state.json --output reports/local/<new-unique-run>/readiness.json
```

A nonzero preflight exit requires investigation before any comparison. Even a successful transport preflight does not attest API commit/flags or a full index snapshot: verify those separately, then run the **same authenticated** four-reference route with five nonoverlapping 24-case batches per disposition and the current evaluator SHA, and use `scripts/s2_writer_cohort_compare.py` to enforce exact 240-case identity. Never recycle the previous private review capture output, transfer semantic labels to newly generated claims, or imply a production release.

### Complete authenticated 240-case SOURCE Writer replay, 2026-11-01 — local 7dd30477

Completed one **preflight-passing, sequential, authenticated 120-positive + 120-negative** evaluation at local `7dd30477518552ece66d1a4fc695e29122779925`, using Node 24.20.0, local pinned `qwen2.5:7b-instruct` digest `845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e`, the same original SOURCE E5/ContextPacket/native Writer opt-ins, and frozen dataset SHA-256 `70360773514b9ec08cb3ea73de438d2ee88a65d6f9d7146c30cda734ccae9fc3`. Every case used `candidateLimit=4`. A separate **aborted diagnostic startup** recorded three model-load 503s before a harmless synthetic Qwen warm-up; those startup records remain private and are NOT included in this complete preflight-passing cohort. The warm-up was not an evaluation question. One later genuine model-unavailable positive response remains included without selective retry.

| Metric on current frozen owner-proposed cohort                              |                                                                  Result |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------: |
| Total frozen questions / distinct IDs / model invocations                   |                                                         240 / 240 / 240 |
| Context HTTP 200 / Writer HTTP 200                                          |                                                       240/240 / 239/240 |
| Proposed positive: structurally reviewable candidate                        |                            **82/120 (68.33%)**; Wilson 95% 59.55–75.98% |
| Proposed positive: structurally withheld                                    |                                                     **24/120 (20.00%)** |
| Proposed positive: actual abstention                                        |                                                     **13/120 (10.83%)** |
| Proposed positive: model unavailable (HTTP 503)                             |                                                       **1/120 (0.83%)** |
| Proposed negative: actual abstention                                        | **120/120 (100.00%)**; owner-negative labels not independently verified |
| Proposed original family ranked #1 among Writer ContextPacket refs          |                                                     **95/120 (79.17%)** |
| Proposed original family present among up to four Writer ContextPacket refs |                           **118/120 (98.33%)**; Wilson 95% 94.13–99.54% |
| Writer HTTP end-to-end latency (all 240, observed p50/p95)                  |                                             **5,432.25 / 11,497.94 ms** |

All 24 positive Writer output holds remained fail-closed: **17** `CLAIM_TEXT_GAP_OR_MISMATCH`, **4** `INCOMPLETE_ANSWER_COVERAGE`, **3** `ABSTENTION_WITH_HIDDEN_CLAIMS`. Positive candidates by language: **EN 49/60 (81.67%)** and **ES 33/60 (55.00%)**. Against the preceding same-route 240-case reason-split replay at `1c87420c` (85 candidates), EN candidates were unchanged (49), ES candidates fell from 36 to 33; the original 120 negatives abstained in both. The paired comparator verified all 240 immutable case identities and complete same-evaluator batches. This **does not demonstrate a causal improvement or regression** from the whitespace fix, because generations can differ across otherwise similar runs and one HTTP 503 occurred.

The new `proposedOriginalFamilyHitAt1/4` metric measures raw-original identity in the up-to-four ContextPacket references **before raw-original custody excludes any unverified reference**. It is not a verified passage-relevance or semantic-answer accuracy rate. The historical separate 20-candidate retrieval probe remains a different execution and must not be pooled to claim direct passage recall or E5 causal superiority.

The authorized private in-process sink captured **215 distinct cases**, exactly matching the new cohort's 82 positive candidate answers, 13 positive abstentions and 120 negative abstentions. `scripts/s2-source-private-review-audit.py` verified **690** original-byte/UTF-16 cited passages, inventoried **92** atomic claims (39 merely literal-string matches), and generated **215 source-only reviewer rows** plus **225 claim-review rows**, with all reviewer/verdict fields empty. Ten synthetic custody auditor tests passed. The reviewer must assess the 215 source-only rows **before** any claim/abstention review; no independent reviewer identity, gold, correctness or abstention justification is implied. Raw originals, answers, questions, bearer tokens and reviewer CSVs remain in Git-ignored `reports/local/`, never Git.

The local postflight checked **4,502** SOURCE units, **4,502** matching embeddings, 12 ready generations, zero orphaned vectors and zero vector/unit body SHA mismatches. The full historical byte-for-byte index snapshot digest was **not reconstructed or certified**; likewise, the generic evaluator sets `runtimeProvenanceVerified=false` despite the separately controlled startup commit/flags/digest. This prevents an independently certified exact-runtime causal comparison. `productionAdmission=false`, `releaseGateAccepted=false`, independent semantic accuracy=null and issue/PR promotion remain OPEN.

Private reproducible receipts: `reports/local/cohort-replay-7dd30477-warm-run/readiness.json`, ten offset-24 HTTP JSON files, `paired-240.json`, `scorecard.json`, `custody-audit.json`, `postflight.json`. Source-first reviewer queue: `reports/local/cohort-replay-7dd30477-source-only-review.csv`, then `reports/local/cohort-replay-7dd30477-claim-review.csv`. **Next gates:** independently adjudicate the fresh evidence before answer precision/recall/no-answer specificity claims, investigate 17 rejected model responses with a future securely authorized exact-provider-byte diagnostic, and establish full content/index/config SHA attestation before any production decision. No push, merge, runtime policy or production admission change accompanied this run.

### Completed local source-first and claim reviews: validation — 2026-11-01

The supplied local CSVs `reports/local/cohort-replay-7dd30477-source-only-review.csv` and `reports/local/cohort-replay-7dd30477-claim-review.csv` are filled. The native private SOURCE audit was rerun from the original **215-case in-process capture**, regenerating protected-only source/claim CSV baselines without altering either supplied review. A private local validator verified **exact immutable columns** (question, generated answer, statement, citation, raw-original source SHA-256, UTF-16 offsets, source excerpt and source-passage list), row multiplicity, shared case IDs, original-byte custody, strict literal substring matching for all **215 reviewer-entered source evidence quotes**, valid review codes and syntactic coherence. The **215 source-only cases** map exactly to **225 claim/abstention rows** and a single provided reviewer pseudonym. All claim timestamps occur 264 seconds after the corresponding source-only timestamp; however, **all 215 source rows share one timestamp and all 225 claim rows share another**. These are batch-level timestamps and cannot independently establish blinded, per-case source-first human review or reviewer identity.

The supplied source-only judgments classify **93/215** presented-original cases as `ANSWERABLE_EXPLICIT` (51 EN, 42 ES) and **122/215** as `NOT_ANSWERABLE` (60 EN, 62 ES). In the fresh Writer capture, the 122 latter cases comprise the 120 owner-proposed negatives and two positive-question abstentions. The review scope is explicitly `PRESENTED_ORIGINALS_NOT_ENTIRE_CORPUS`; a literal evidence quote on an unanswerable verdict is not evidence that the entire corpus has been searched.

Among the **92 captured atomic claims**, the supplied labels are **87 `SUPPORTED`**, **4 `PARTIALLY_SUPPORTED`**, and **1 `UNSUPPORTED`**. Being faithful to a cited source and actually addressing the question are separate conditions: only 71 of those 92 claims are simultaneously labelled `SUPPORTED` and `YES` for question relevance. Using the conservative **whole-answer** rule of all claims `SUPPORTED` **and** all claims `YES` for addressing the question, **64/82 (78.05%)** structurally reviewable affirmative answers meet the reviewer-labelled standard. Per language this is **38/49 EN (77.55%)** and **26/33 ES (78.79%)**. These are **conditional reviewer-labelled precision proxies**, not certified factual accuracy: withheld (24), unavailable (1) and abstained (13) positive cases are not silently counted as correct affirmatives.

For the **133** captured abstentions, the supplied reviewer labels call **122/133 (91.73%) justified** and **11/133 unjustified**. All **120/120** owner-proposed negatives are labelled justified abstentions. Of the **13** proposed-positive abstentions, **11** are labelled unjustified (2 EN, 9 ES) and **2** justified; both justified positives were relabelled `NOT_ANSWERABLE` against the presented originals. The validator found no internal logical label inconsistency, changed protected fields, reversed recorded review order or missing review rows.

**Authority limitation:** All these judgments are provided annotations with one reviewer pseudonym and batch-level timestamps. No identity, independence, genuine blinding, full-corpus negative proof or independent semantic accuracy certification has been established. The code verified record integrity and consistency, **not the truth or adequacy of individual semantic judgments**. Thus the independent semantic gold, production admission and release gate remain **false**; never relabel the project as 78.05% independently accurate on this basis.

Private receipts remain ignored: `reports/local/cohort-replay-7dd30477-warm-run/owner-review-validation.json` (SHA-256 `5c57371ee98b9225d172e4747892e75aac03eaffef7bac07f7167bb0b4971e9a`), the regenerated expected CSV baselines and the untouched original submitted CSVs. Next quality gate: an attested independent, source-first reviewer with genuine per-case provenance should adjudicate a representative blinded holdout, including the 11 unjustified abstentions, the 18 affirmative cases failing the whole-answer rule, and the uncaptured held/unavailable cases where available; do not automatically import this review into a new model run.
