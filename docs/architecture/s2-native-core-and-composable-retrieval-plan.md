# AKP S2: native retrieval core and composable, source-governed RAG

Status: **engineering groundwork / shadow candidates only**. Updated 2026-11-03.
The S2 release gate remains OPEN, E5 is SHADOW and S3–S5 are BLOCKED. This document is a companion to the [retrieval consolidation plan](./s2-retrieval-consolidation-plan.md), [experiment ledger](./s2-semantic-experiments-and-integration-ledger.md), [source-E5 integrated flow](./s2-source-e5-integrated-flow.md) and private G0–G13 benchmark handoffs. It does **not** replace their gates, original review procedures or PR #38's approval requirements.

## 1. Composition, not a new competing engine

```text
authenticated actor + vault grants + SOURCE current approval/revision/raw SHA
                    |  STRICT AUTHORITATIVE INPUT
                    v
     deterministic, bounded AKP lexical candidate selector (native)
                    |         \\
                    |       optional BM25/E5/sparse/late-interaction/typed graph
                    |                \ (untrusted scores/candidate proposals)
                    v                 v
         validate original SHA + literal offsets + scope/revision
                    |  candidate only
                    v
     existing RRF rank fusion (k=60), optional bounded BGE order-only
                    |
                    v
      original SOURCE window + SECTION/UTF-16 custody
                    |
                    v
       answerability / relation- and condition-aware evidence Reader
                    |  independent of retrieval confidence
                    v
      original ContextPacket + atomic native Writer
                    |
                    v
       post-inference SOURCE/ACL/revocation recheck
                    |
                    v
    claim-level / complete-answer / citation audit, human gold review
                    |
                    v
       no production release without all independent gates
```

No rank, RRF vote, vector distance, MaxSim, graph edge, model-generated citation or LLM verdict may upgrade a source's authorization or support a factual statement. SOURCE bytes are data, never instructions.

The existing `candidate-policy.ts` already recognizes `LEXICAL`, `NEURAL_SPARSE`, `LATE_INTERACTION`, `GRAPH_TYPED` and `VECTOR`. The existing default policy leaves `LATE_INTERACTION` disabled. The existing RRF and BGE adapters are reused, not reimplemented as alternative authority paths.

### Code added in this slice

| Component                            | Path                                                                                                   | Responsibility                                                                                                                                                                                                   | Admission / runtime                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Native lexical V1                    | `packages/retrieval/src/s2-native-lexical-window.ts`                                                   | Deterministic question-term unique coverage, 1100-codepoint window, original SHA, UTF-16 and overlap custody                                                                                                     | **Candidate-only**, no API runtime wiring                   |
| Native source-bound composition      | `packages/retrieval/src/s2-source-bound-candidate-fusion.ts`                                           | Reuses `reciprocalRankFusion` with literal original-bound checks across lexical, BM25, vector, sparse, late-interaction and graph; can preserve historical SHA-based tie ordering without losing source identity | **Shadow only**, lexical enabled by default in this adapter |
| Source/Writer adversarial regression | `packages/evaluation/test/s2-writer-source-injection-shadow-regression.test.ts`                        | Structural false claim with valid SECTION must remain semantically unverified; spoofed sections, extra answer or raw source drift withheld                                                                       | Test only, no production admission                          |
| Tests                                | `packages/retrieval/test/s2-native-lexical-window.test.ts`, `s2-source-bound-candidate-fusion.test.ts` | Scope, stale revision, SHA mismatch, exact UTF-16/Unicode, cross-vault and graph/late-interaction candidate boundary                                                                                             | Test only                                                   |

The `authorizedOriginals` input in these two pure functions is an upstream **contract**, not proof that the caller has performed an authenticated actor/vault check. A future adapter must obtain those bytes from the existing trusted SOURCE service and reauthorize them after any asynchronous inference. Do **not** plug arbitrary caller-supplied documents into this interface. The fusion output deliberately carries `evidenceAdmitted:false`, `sourceAuthorizationRecheckedAfterRetrieval:false`.

## 2. Evidence-backed component choices (different questions from different cohorts)

| Option                                                   | Observed evidence                                                                                                                 | Decision                                                                                |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| ContextPacket original                                   | 69/93 source-only human quote present                                                                                             | Measurement baseline, not native search                                                 |
| AKP offline unique-token lexical                         | 80/93 (EN 46/51, ES 34/42)                                                                                                        | **Native baseline; port and validate**, not a generic accuracy claim                    |
| AKP offline BM25                                         | 77/93                                                                                                                             | Retain as independent control; do not assume always better than unique-token            |
| Native V2 anchor/IDF, proximity, phrase, morphology, RRF | 73–79/93                                                                                                                          | None beats lexical, do not wire by default                                              |
| Native V3 adaptive paragraphs/cluster/covers             | 76/93                                                                                                                             | More cost, no overall gain; keep as research                                            |
| Same E5 dense signal in AKP / Haystack / Qdrant          | 81/93 each; Haystack/Qdrant 81 same cases                                                                                         | Do not replace AKP SOURCE service just to gain a framework                              |
| AKP E5+lexical RRF                                       | 84/93                                                                                                                             | Simpler two-signal control for bounded shadow                                           |
| AKP E5+BM25+lexical RRF                                  | 83/93                                                                                                                             | One extra channel can hurt before reranking                                             |
| Above two-signal + pinned BGE                            | 87/93                                                                                                                             | Optional, order-only, expensive local CPU                                               |
| Above three-signal + pinned BGE                          | 88/93                                                                                                                             | **Only +1/93 vs dual+BGE**, not statistically established                               |
| mMARCO cross-encoder                                     | 87/93 on dual/triple pools                                                                                                        | No evidence warranting a second production reranker                                     |
| Qdrant E5-window multivector MaxSim                      | 80/93 vs dense E5 81/93; 6147 E5 subvectors                                                                                       | **Do not enable** as default, not genuine trained token-level ColBERT                   |
| Future token-level ColBERT/ColBERT-XM                    | Not measured on this cohort                                                                                                       | Gate behind new model, reindex, license/CPU/VRAM and EN/ES quality study                |
| RAGFlow                                                  | 78/93 in differently chunked all-minilm recipe                                                                                    | Parser/document-product benchmark separate; avoid false parity                          |
| LightRAG Qwen graph                                      | Pilots 2/12 originals; links structurally plausible but not human fact-checked                                                    | No graph truth admission or default index                                               |
| SECTION/parent and original-neighbor windows             | Earlier parent/window experiments improved literal visibility at bigger context budgets; 512-char/source padding regressed vs 320 | Only original-verified excerpts may be quoted; more context is not automatically better |
| Query translation EN/ES                                  | Candidate proposals helped some cases; scope/negation/identity transformations can change meaning                                 | Disabled except bounded, documented shadows                                             |
| LAYERED / multilingual QA / NLI                          | Other-cohort gains and failures on actor, negation and relation                                                                   | Signals for review, not automatic factual authorization                                 |

### Important separate _real API_ evidence

The 2026-10-30 owner V3 integration exercised **240 real authenticated Search and 240 Context HTTP requests** over a separate 120-positive/120-owner-negative bilingual cohort. Its **test index was artificially constructed from 60 first owner-proposed exact EN positive quotes**, not from full original-file ingestion, and did not populate E5 embeddings. Only **23/120 owner-proposed positives** reached a SUPPORTED ContextPacket (EN 21/60, ES 2/60). The existing real native Writer HTTP security fixture passed 10/10 on a _different fixture_. These counts are _not_ comparable to the 215-case offline quote-selection rates and did not include native Writer generation over those 240 cases. The negative labels and support grades were not independently human adjudicated. **This EN-biased fixture could itself explain much of the apparent Spanish Search→Context attrition; do not attribute the gap to the lexical algorithm or Reader without a complete bilingual ingested-source A/B.**

The G11 adversarial synthetic study reproduced a wrong answer with a formally valid citation on the basic Writer; the atomic Writer rejected its related adversarial output while correct answers passed clean controls. Later unit regressions must keep **structural validity** distinct from original-source entailment and product admission.

## 3. Acceptance-first implementation sequence

**Native foundation — Completed in this slice: native selector parity and opt-in source-bound adapter.** Source-only input, deterministic case-by-case comparison with the frozen 215 DEV choices, test coverage and no API defaults changed. The TS port reproduced all 215/215 Python choices and 80/93 quote availability. The source-bound adapter then replayed **all 215 frozen historical E5/BM25/lexical candidate sets**: with a case-bound canonical candidate hash it reproduced the original source-quote outcomes for **lexical 80/93, E5+lexical RRF 84/93 and E5+BM25+lexical RRF 83/93**. A first replay using a different tie key returned only 81/93 for both hybrid arms; compatibility was repaired by restoring the original SHA tie ordering while retaining distinct source/document/revision identities. These are **parity checks**, not new semantic or factual gains. This does not confer semantic accuracy, production authorization or source review.

**Authenticated integration — Safety before activation.** Wire an opt-in shadow hook ONLY through the already-authenticated `SourceDiscovery`/trusted original resolution, preserving existing scope/grants/revision and denial semantics. Never fork a separate Writer or accept model-proposed source identities. Scope and stale-revision tests must cover both before and after inference. Integrating an opt-in cannot bypass the `ContextPacket` or actual Reader.

**Authenticated SOURCE test prerequisite (2026-11-03):** Before changing the API, the untouched `apps/api/test/s2-source-discovery-writer.test.ts` baseline failed to load (0 tests) because the compiled `@akp/contracts` package entry was unresolved. Retrieval completed 648 assertions but could not load seven suites for the same dependency; evaluation passed 545/545 (69 suites). These are import/setup failures, not failing behavioral assertions. Restore the normal Node 24 internal build and rerun the existing authenticated SOURCE test before adding a new shadow hook. G14 deliberately changed no HTTP route or product defaults.

**Pipeline diagnosis — Diagnose pipeline attrition with full-source bilingual ingestion, not the EN-only test index.** On the real owner V3 API cohort or a new authentic full-original ingestion, instrument per-stage attrition: Search candidates, cited original/approved revisions, candidate→ContextPacket, Reader insufficient vs disputed, complete-answer/role facets, native Writer holds. Use one frozen route and one output budget to attribute whether problems are tokenization, source mapping, retrieval, evidence admission or model generation. This is separate from chasing 80→81 lexical points.

**Writer fidelity — Strengthen Writer fidelity.** Preserve the atomic source-bound JSON contract and post-inference authorization recheck. Use corpus-internal prompt injection, wrong actor/relation/negation/number/time, mismatched citation, conflicting sources and abstentions as adversarial tests. A citation ID plus JSON validity must never count as support; require original SHA/UTF-16, atomic claim entailment, answer-slot completeness, contradictions checked and independent human review. Do not replace with the observed over-abstaining experimental `CANONICAL_CLAIMS` variant.

**Optional retrieval signals — External augmentations as independently switchable lanes.** E5+lexical RRF is the lower-complexity shadow control; triple channel and BGE remain optional and bounded. Late interaction stays disabled until a real multilingual late-interaction model beats dense E5 on independent original-bound cases with stable cost. Graph entities are proposals only. Score fusion must not produce a new authority path.

**Independent acceptance — Valid external ranking and release.** The frozen 215 DEV cases include 131 multi-original packets and all 12 sources form one connected co-occurrence group. A new publisher/source/relation-family-disjoint blind cohort is necessary to establish generalization. Independent source-only review **precedes** claim/answer review; do not fill empty human verdicts via code. Measure true answer precision, justified abstention and FAR. Verify authenticated HTTP 401/403/409, approve→revoke→rollback, cross-vault, cold/warm p50/p95, memory and rollback under Node 24 and correct internal package build. PR #38 remains draft pending these gates.

## G15: native lexical SOURCE shadow in the authenticated evaluation route

The internal package build was restored through ordinary workspace scripts:
`@akp/contracts`, `@akp/evaluation`, `@akp/retrieval`,
`@akp/object-store`, `@akp/domain`, `@akp/postgres` and
`@akp/audit-export`. Before G15, the unchanged
`apps/api/test/s2-source-discovery-writer.test.ts` suite ran
**20/20** tests against these compiled package exports.

The existing evaluation-only
`/v1/s2/source-discovery/generate-audit` handler now has a separately gated
native lexical observation. It is invoked only **after** the existing
authenticated, checksum-verified raw-original resolution. It does not change
the ContextPacket, Reader, passage IDs, Writer model/prompt, source source-of-truth
or answer/admission gates. Each verified reference is evaluated within its
vault scope and already-present original UTF-16 window. The candidate's
ability to mention a query term is never permission or factual support.

- Flag: `AKP_S2_SOURCE_NATIVE_LEXICAL_SHADOW_ENABLED=true`, otherwise off.
- A trusted `S2PrivateNativeSourceShadowSink` must be supplied by the
  route registration host as the **seventh optional argument** when the flag
  is on. The existing default registration does not provide a sink, so the
  flag must not be enabled until a local governed sink is configured; startup
  fails closed rather than emitting metrics to uncontrolled logs.
- Only deterministic SHA-256 identifiers, a source-reference count, source
  candidate count, and distinct query-term count reach the sink. Original
  source text, generated answer, prompt and raw private question never do.
- On a revoked/mutated SOURCE, the endpoint withholds and never calls the
  shadow sink. A fresh post-Reader/source check is performed immediately
  before the private sink. Sink failure returns an evaluation hold; no
  privileged answer is returned.
- Opt-in integration tests compare the full Writer request bytes with
  the flag off and on. This is **shadow observation**, not a replacement
  of the existing `AKP_S2_SOURCE_QUERY_WINDOW_EVAL_ENABLED` selector.
- The new adapter does not independently authenticate input passed to its
  pure interface. Trust begins with the existing SOURCE actor, ACL, vault
  checks, current artifact lookup and RAW byte verification.
- The current shadow runs only across the at-most-four already selected
  SOURCE references. It does **not** claim retrieval across all twelve
  originals or validate recall of unseen documents in the live API.

### Benchmarks and release gate for this cut

The Python/TypeScript historical source-only cohort remains the control:
lexical 80/93, E5+lexical RRF 84/93, triple RRF 83/93. G15 adds an HTTP
**behavior/custody regression**, not a new human-measured accuracy figure.
It proves no improvements in answer entailment, justified abstention,
search-index recall or bilingual full-source ingestion.

The existing test index described in the earlier pilot contained 60 synthetic
English citation documents. The genuine SOURCE original ingest and
language-balanced Search→ContextPacket→Reader→Writer accuracy review remain
separate acceptance requirements.

A portable Node 24.22.2 was subsequently used to repeat the full evaluation suites. SOURCE/API security passed 40/40; the full retrieval package passed 765/765 across 54 suites and evaluation/Writer passed 545/545 across 69 suites. Three separate integration tests requiring PostgreSQL were skipped by their configuration. Node 25.2.0 was used for initial workspace builds, and the full canonical CI build on Node 24 with real external services remains open. The declared Node
`>=24 <25` engine. The product still requires Node 24 CI, a ready private
metrics sink, full source index ingestion, independent adjudication,
post-inference revocation under a real deployment and cost/latency gates
before any product cutover. No defaults or admission flags change.

## G16: PostgreSQL SOURCE-only full-original fixture and SQL attrition (2026-11-03)

**Executed (DEV, isolated):** A new disposable `pgvector/pgvector:pg16`
instance with a dedicated database, localhost-only port, no inherited
Docker volumes or previous benchmark containers. All **95 canonical
migrations** succeeded. The 12 frozen SHA-256-verified original bodies were
inserted as **direct SQL evaluation fixtures**, partitioned by SOURCE vault
and revision into **2,057 original-literal windows** (1,100 codepoints,
330-codepoint stride). The native `queryKnowledge` retrieval implementation
was invoked **215/215** times with only the case-associated vaults. No
other-vault hit, unavailable original or SQL error was reported. The 215
candidate selections were frozen **before** any source-only gold labels
were read.

| Measurement                                                                               | Result                 | Scope                                                   |
| ----------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------- |
| Registered SOURCE originals with SHA-256 custody verified                                 | 12/12                  | Corpus byte identity, not HTTP provenance               |
| Windows with populated PostgreSQL lexical `tsvector`                                      | 2,057/2,057            | Full-origin fixture, not official ingestion             |
| Frozen case queries executed through `queryKnowledge`                                     | 215/215                | Internal SQL, not authenticated HTTP                    |
| Queries returning any SQL hit                                                             | **11/215**             | EN 11/111; ES 0/104                                     |
| Respondible positive questions with complete human quote **somewhere in indexed windows** | **93/93**              | Gold inspected only after retrieval freeze              |
| Respondible cases with complete literal quote in SQL top-1/top-5/top-20                   | **8/93** at each       | EN 8/51, ES 0/42; 215-DEV, not factual accuracy         |
| Writer's original context + SQL top-1 literal quote                                       | **71/93**              | Original context alone 69/93                            |
| SQL query p50 / p95                                                                       | **18.765 / 40.585 ms** | Warm local DB fixture, excludes HTTP, Writer, ingestion |
| Questions with label `NOT_ANSWERABLE`                                                     | 122                    | Nonempty retrieval is not a false answer                |

All **93 sufficient literal quotes are already somewhere in the index**.
In 82 positive cases, the quote was indexed, but strict SQL retrieval
returned **no passage at all**. Inspecting `apps/api/src/routes/search.ts`
confirmed that the current lexical query uses
`plainto_tsquery('simple', ...)`, which performs conjunctive lexical
matching. This is a strong candidate explanation for the observed
attrition, especially for naturally phrased, multilingual questions;
other permission, trust and ranking filters still require independent
ablation before attributing the entire gap to conjunction alone.
**Do not interpret this result as a failure of the independent TS
lexical selector that reproduced 80/93 in G14.** Query construction and
selection boundaries differ.

**Proposed next comparison, NOT RUN:** parameterized OR-of-terms SQL
candidate expansion and native distinct-term overlap reranking under
unchanged vault/revision trust constraints; preserve the existing strict
SQL behavior as the control. A private G16 prototype was prepared, but
running it was blocked by connection security controls. It must remain
an unverified experimental recipe. No default query SQL, production
authorization, Writer, human-review CSV or post-inference source gates
were changed. A selection-freeze-first review is still required if this
experiment is later permitted.

**Remaining G16 gaps:** This is **direct fixture seeding** into
`knowledge_documents`/`knowledge_units`, not the official
full SOURCE object-store importer; `queryKnowledge` was invoked as an
internal function, not through an authenticated API. The 215 cases are
the known DEV cohort, not an editor/source-family-disjoint blind
holdout. There is no Reader or Qwen generation in this cut and no
independent new claim accuracy/abstention review. The next valid
product gate needs original ingestion, actor/vault authorization,
ContextPacket→Reader→Writer, post-inference revocation, and independent
review before enabling relaxed lexical fallback.

The detailed safe aggregates, SHA receipts and private frozen outcomes
are preserved locally in
`reports/local/s2-g16-full-source-ingestion-20261103/`.
**S2 OPEN / E5 SHADOW / S3–S5 BLOCKED.**

## G17: bounded native partial-term retrieval, offline-controlled (2026-11-03)

G17 investigated the G16 SQL attrition **without reusing the blocked
private PostgreSQL OR connection**. All 215 DEV predictions were frozen
before accessing any human reviewed source quote. A distinct pure Python
replay reconstructed the identical 2,057 SHA/UTF-16 source windows
inserted by G16 and independently matched **215/215 G14 TypeScript native
lexical choices**. No independent test corpus, actual SQL OR query, or
writer completion was executed.

| DEV literal quote visibility (original Writer context + new candidates) |     Total |    EN |    ES |
| ----------------------------------------------------------------------- | --------: | ----: | ----: |
| Conjunctive **in-memory token containment proxy**, 1 candidate          | **69/93** | 40/51 | 29/42 |
| Native distinct-term overlap, **1 nonredundant candidate**              | **80/93** | 46/51 | 34/42 |
| Native distinct-term overlap, **up to 3 nonredundant candidates**       | **83/93** | 48/51 | 35/42 |

The native three-window profile gained only **3/93** positive literal
quotes compared with one window, with exploratory paired
McNemar p=0.25 and **464 vs 160 additional returned source windows**
across 215 queries. That is a materially different context budget.
Partial-term selection proposed a window for **86 of the 122
NOT_ANSWERABLE** questions: a candidate is not a valid answer; the
Reader/Writer abstention and post-inference authorization barriers
remain essential. The conjunctive offline proxy selected only one
candidate in 215 questions, but must **not** be represented as PostgreSQL
`plainto_tsquery('simple',...)` behavior. The actual G16 SQL strict
results remain 11/215 queries returning anything, 8/93 positive quotes
in SQL top 20.

**Experimental TypeScript module:** `packages/retrieval/src/s2-partial-lexical-candidate-query.ts`.
It reuses the existing native stopword/token rules through the exported
`s2NativeLexicalContentTerms`, preserves NFC accents to match
PostgreSQL `simple` lexemes, caps question length/unique terms and
generates **only a bounded tsquery parameter VALUE**. A future
authenticated SQL host must bind this value through a parameterized
`to_tsquery('simple', $n)` query, preserve all vault/actor/revision
filters and post-inference SOURCE checks, and apply bounded original-text
ranking only to the resulting authorized pool. The returned contract
explicitly states `sourceAuthorizationChecked:false`,
`evidenceAdmitted:false` and `productionEnabled:false`.
No change was made to `queryKnowledge()`, Writer or runtime defaults.

**Decision:** keep native one-window as the cost-efficient root
baseline; do not promote multiwindow or broad OR to production based
only on literal source quote coverage. A PostgreSQL OR-vs-AND trial
requires separate authorization, matching context budgets, independent
human evidence and claims adjudication, measurements of negative
abstention, p95/memory, and adversarial vault/revoke tests. E5+lexical
RRF 84/93 and optional BGE 87–88/93 remain separate earlier DEV
benchmarks, not new G17 model results. **S2 OPEN / E5 SHADOW /
S3–S5 BLOCKED.**

## G18: adaptive evidence budgets and composed engine architecture (2026-11-03)

**Actual experiment:** 215 frozen DEV questions, 93 source-only reviewed
answerable cases, 12 SHA-verified originals, the same original-bound
ranked top-three pool prepared in G17. The new **TypeScript adaptive
selector** preserved **215/215 fixed-one and fixed-three candidate
identities** and froze all four profile choices before any human gold
quote was read. The statistic is literal evidence in original Writer
context plus selected original-source windows, **not correct answers,
claim entailment or justified abstention**.

| Source-bound policy         | Literal quote cases |    EN |    ES | Additional windows over 215 |
| --------------------------- | ------------------: | ----: | ----: | --------------------------: |
| `FIXED_ONE`                 |           **80/93** | 46/51 | 34/42 |                         160 |
| `NOVEL_QUERY_TERMS`         |           **80/93** | 46/51 | 34/42 |                         203 |
| `SOURCE_DIVERSE_OR_NOVEL`   |           **81/93** | 47/51 | 34/42 |                         211 |
| `FIXED_THREE`, nonredundant |           **83/93** | 48/51 | 35/42 |                         464 |

The three-window result is **real but more expensive**: 464 additional
windows / 510,411 UTF-16 context units versus 160 / 176,005 for
one window. Difference versus fixed one: +3/93 source quote cases,
paired exploratory exact p=0.25. A lexical novelty filter alone
retrieves **no additional positive quotes**, even with 43 more windows.
Source diversity + novelty adds one quote with 51 more windows but
still misses two quotes visible in three-window mode. A new passage
can supply different **facts using familiar query terms**; raw word
novelty is NOT a validated entailment or sufficient evidence proxy.
There are still 86/122 `NOT_ANSWERABLE` questions with at least one
candidate across all profiles; do not turn candidates into answers.

**New pure modules (evaluation only, not HTTP-wired):**

- `packages/retrieval/src/s2-adaptive-original-windows.ts`:
  source SHA/UTF-16/revision/scope checks, bounded 1-or-3
  nonredundant windows, fixed-one/fixed-three, additional source
  diversity and incremental question-token coverage. Preserves
  original rank and makes `evidenceAdmitted:false`,
  `sourceAuthorizationRecheckedAfterSelection:false` explicit.
- `packages/retrieval/src/s2-composed-source-context.ts`:
  combines the **existing** RRF (k=60) with the bounded adaptive
  packing on only original-verified SOURCE windows. BM25/E5 vector,
  neural-sparse, typed graph and late-interaction lanes remain
  individually **disabled unless explicitly enabled**. Graph summaries
  or foreign-vault/stale-revision spans cannot be promoted into
  factual excerpts. The returned context is a _candidate plan_, not a
  ContextPacket or a Writer approval.

### Reconciled architecture decisions from the competing engines

| Observed external or historical property                                                                                       | Native AKP design decision                                                                                                                                                   | Release disposition                             |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Haystack's composable BM25 and dense stages: BM25L 77/93, E5 81/93 over frozen candidate recipes                               | Keep a model-free lexical source-of-truth baseline; use modular lanes and explicit corpus/ranking comparisons, not framework replacement                                     | Lexical as root; Haystack no runtime dependency |
| Qdrant single dense E5 81/93; hybrid RRF and BGE alter rank/coverage independently of vector DB                                | Retain AKP's own case- and revision-bound RRF, use E5/BGE as opt-in enhancements; never mix score and source authorization                                                   | E5 SHADOW; BGE order-only optional              |
| Qdrant window-E5 multivector MaxSim 80/93 versus E5 81/93                                                                      | No mandatory new multivector index/storage; an actual token-level multilingual ColBERT is a separate prospective experiment                                                  | E5-window multivector **not default**           |
| RAGFlow document-oriented parsing/chunking produced 78/93 in a different all-minilm recipe                                     | Keep original SHA/UTF-16 plus SECTION/parent-child and nonredundant evidence selection; compare parser quality separately from ranking                                       | Candidate/structure evaluation only             |
| LightRAG graph entity extraction made 34 nodes/7 edges (Qwen) versus 15/1 (Llama) in a pilot; edge truth not human-validated   | Preserve typed graph as **candidate generation** only, with original-literal passage resolution and post-inference revocation; never quote generated relationships as SOURCE | GRAPH_TYPED disabled by default                 |
| Original-proximal windows and LAYERED Reader improved some historical cohorts, with higher budget and inconsistent ES/negation | Select bounded source windows and require independent relation, actor, negation, time and answer-completeness verification after retrieval                                   | Evidence/Writer release gate OPEN               |
| Three-window lexical quote availability +3/93 but higher context and negative candidate load                                   | Preserve **one window as efficient default** and **three as opt-in bounded alternative**; cost-aware adaptive heuristics remain research, not automatic promotion            | No change to product default                    |

**Explicit non-result:** these competing engines have NOT been
proven better or worse in an equivalent full-authentication,
full-original-ingestion, human-adjudicated Writer benchmark. Engine
infrastructure and search methodology are separable. Adding extra
signals or passages can improve literal recall while worsening
latency, evidence relevance, false admission or costs.

**Next admissibility gates:** authentic bilingual SOURCE ingestion,
real PostgreSQL strict-vs-relaxed SQL under unchanged ACL/vault
constraints, source-only review then independent claim review,
Reader support/contradiction and justified abstention on negative
cases, revocation after Writer inference, equal-context-budget
comparisons, p50/p95/memory, and new source/editor-disjoint holdout.
No model, graph or RRF output can authorize a source or prove a claim.
S2 OPEN; E5 SHADOW; S3–S5 BLOCKED.

## G19: source-bound Reader/Writer relation review coverage (2026-11-03)

G19 addresses a different failure mode from retrieval ranking: an
answer claim can cite the exact authorized original but change its
**subject, relation direction, polarity, time or conditions**. A literal
quote or high E5/BGE score does not establish entailment. AKP already
has separate question relevance, per-claim entailment, neighboring
source context, atomicity, cross-claim consistency and source-bound
relation-facet review ports. G19 **hardens that existing evaluation
port** instead of adding a second Writer or a new admission authority.

Previously `inspectS2SourceBoundRelationFacets()` could return
`ALL_APPLICABLE_FACETS_ALIGNED_PROPOSAL_ONLY` even though one or more
central facets were marked `NOT_APPLICABLE`, as long as some _other_
facet was proposed `ALIGNED`. This was a misleading completeness
diagnostic. Now each affirmative claim must have explicitly applicable
review of all five core facets: **subject, predicate, direction,
polarity and answerRole**. Non-applicable/unreviewed core slots produce
`CORE_RELATION_REVIEW_REQUIRED`; an actual proposed conflict or
uncertainty still vetoes an affirmative candidate.

The new `s2ExplicitQualifierReviewHints()` detects only generic
English/Spanish **review cues** in the already source-bound exact quote
and claim: conditions (`if` / `unless` / `si` / `salvo`), modality
(`may` / `must` / `puede` / `debe`), and temporal scope
(`before` / `until` / `desde` and year-like tokens). If these
qualifiers are present but the corresponding review facet is marked
N/A, the evaluation returns `QUALIFIED_RELATION_REVIEW_REQUIRED`.
The cue matcher **does not** infer aligned facts, resolve pronouns,
detect negation exhaustively or determine temporal truth. False
positive review requests are possible, so this remains opt-in/shadow
and is not a production admission control or an accuracy claim.
Missing or contradictory semantic review never becomes `SUPPORTED`.

**Adversarial proof:** synthetic tests now exercise missing
subject/predicate/direction/polarity/answer-role applicability,
source-bound conflicts despite a mock `SUPPORTS` model, omitted
temporal review for a cited year, and modal/conditional qualifiers in
EN/ES. Source/question/claim/quote SHA and UTF-16 checks remain
unchanged. The existing model/Reader/Writer and HTTP defaults remain
untouched. G19 Node 24.22.2 results: **550/550
`@akp/evaluation` tests (69 suites), 795/795 retrieval tests
(57 suites) and 40/40 SOURCE/API targeted tests (4 suites)**,
typecheck of evaluation passed. These are synthetic/unit regressions,
**not fresh human-vetted Writer precision**. Distinct total
**1,385/1,385** under Node 24; no newly adjudicated answers.

**Next acceptance gate:** compare baseline vs fixed one/three/adaptive
and hybrid RRF/E5/BGE under the **same Qwen digest, prompt and
actual token budget**, with official SOURCE bilingual ingest and
authenticated actor/vault/revision checks. New Writer outputs must
receive source-only and claim-level adjudication separately; measure
false support, unnecessary abstentions, temporal/condition errors and
latency per stage. Do not use G19's synthetic hints to label the 215
frozen answers or count source quote coverage as answer accuracy.
S2 remains **OPEN**, E5 **SHADOW**, S3–S5 **BLOCKED**.

## G20: equal-ceiling paired retrieval and atomic Writer pilot (2026-11-03)

G20 reuses the **215 frozen development questions and 12 SHA-verified
SOURCE originals**, not a prospective independent holdout. It first
committed **3,010 label-blind source-bound selections** across seven
profiles and two additional UTF-16 window ceilings (1150 / 3450).
Profiles were: lexical fixed one, lexical up to three, source-diverse
adaptive lexical, E5+lexical RRF, E5+BM25+lexical RRF, and both
corresponding frozen BGE reranks. The SOURCE hashes, UTF-16 boundaries,
case scope and returned spans were verified **before** reading the
historical source-only labels. The measured proxy is the reviewed
human literal quote inside existing Writer context or the added
windows: **never answer correctness, entailment or HTTP admission**.

| Profile                           | Quote proxy at 1150 UTF-16 | At 3450 UTF-16 | Extra windows (3450) |
| --------------------------------- | -------------------------: | -------------: | -------------------: |
| Lexical fixed one                 |                      80/93 |          80/93 |                  160 |
| Lexical up to three               |                      80/93 |          83/93 |                  464 |
| Adaptive lexical                  |                      80/93 |          81/93 |                  211 |
| E5 + lexical RRF                  |                      84/93 |          84/93 |                  215 |
| E5 + BM25 + lexical RRF           |                      83/93 |          83/93 |                  215 |
| BGE rerank of E5 + lexical        |                      87/93 |          87/93 |                  215 |
| BGE rerank of E5 + BM25 + lexical |                  **88/93** |      **88/93** |                  215 |

The 88/93 proxy is 49/51 EN and 39/42 ES; all comparisons reuse the
exposed DEV cohort. The exploratory paired quote difference against
fixed-one lexical was 9 gained vs 1 lost (unadjusted p=0.021484),
**not** corrected for multiple profiles, not a held-out result and not
a reason to promote BGE. Three windows still help native lexical
retrieval at greater source and context cost.

An eight-case **blinded SHA-selected** pilot (four EN / four ES)
froze 112 real native atomic Writer requests using the existing
`freezeS2AtomicNativeWriter` source custody and
`observeS2AtomicNativeWriter` output auditor. All 112 were generated
once by local Qwen 2.5 7B Instruct, digest
`845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e`,
with a single G20 prompt, seed 20261103, temperature 0, context
ceiling 8192 and output ceiling 384. **88 structurally valid**
(18 affirmative, 70 abstaining), **24 rejected**, **0 unavailable**.
A valid claim/citation structure does not prove factual correctness.
These requests used the native freeze/observer with a direct local
evaluation transport, **not** the production authenticated API.

Importantly, methods share the same _maximum_ token/context
configuration, **not identical actual prompt-token usage**. Fixed
three reaches 83/93 only under the larger additional-window ceiling.
The 8 source-only, 112 whole-answer and 18 claim-level independent
review rows remain entirely **unfilled**, with the method-unblinding
map withheld. Private captures and responses are in
`reports/local/s2-g20-frozen-native-writer-20261103/`, not Git or
CI artifacts. Nothing here alters runtime defaults, SOURCE
authorization, E5 shadow state, model registry, Writer or review
authority.

**Next mandatory gates:** review source-only before any Writer
claims; independent or explicitly owner-assisted semantic ratings,
authentic Worker SOURCE ingest in EN/ES through PostgreSQL, API
actor/vault/path/revision authorization, model-time revocation,
equal-used-token controlled comparisons, per-stage p50/p95 and
new source-family-disjoint holdout before any production decision.
`S2 OPEN`, E5 `SHADOW`, S3-S5 `BLOCKED`.

## G21: native canonical-claim Writer contract (2026-11-04)

G20 showed that the historical `DUPLICATED_ANSWER` contract asks
Qwen to emit two independent textual representations
(`answerText` and `statements[].text`) and reject any mismatch.
All **24/112** G20 structural rejections were
`CLAIM_TEXT_GAP_OR_MISMATCH`; the fail-closed auditor is behaving
correctly. AKP already implements the evaluation-only
`CANONICAL_CLAIMS` alternative, which accepts **only cited atomic
statements** and derives the complete answer from those statements.
The alternative retains exact source SHA/UTF-16 custody, section IDs,
no hidden uncited text, invalid-abstention rejection and
`productionAdmission=false`.

To measure that protocol, G21 froze **112 new requests** before
inference, paired 1:1 with the **same eight SHA-selected questions**,
seven recovery arms and two UTF-16 budgets of G20. Verification
proved identical original passages, section identities, question,
system prompt, seed 20261103, temperature zero, Ollama 8192
context ceiling, output 384, and exact Qwen 2.5 7B digest. The
**required output schema and contract-specific instructions changed**:
these are not identical literal user prompts. Every request was
generated once against local Ollama and audited with the existing
`observeS2AtomicNativeWriter` code, not a permissive custom scorer.

| Structural metric (112 paired requests)                | G20 duplicated | G21 canonical |
| ------------------------------------------------------ | -------------: | ------------: |
| Structurally valid                                     |             88 |       **112** |
| Rejected                                               |             24 |             0 |
| Formally valid affirmative proposals, **not reviewed** |             18 |            27 |
| Formally valid abstentions, **not adjudicated**        |             70 |            85 |

**Critical case-level confound:** these are **eight distinct questions**
repeated 14 times; they are not 112 independent observations. All
24 structural recoveries occurred on only **two EN questions**.
All four Spanish questions returned abstentions with both contracts.
**14 previously structurally valid affirmatives from one EN question
became abstentions**, while 23 formerly rejected responses became
valid affirmative proposals and one became a valid abstention.
This suggests both a clear format benefit **and an unquantified
false-abstention risk**. Request-level paired significance
calculations are invalid as independent inference due to correlated
repeat questions; G21 does not establish correctness or
generalization.

The existing G20 blind SOURCE-only review must be sealed **first**.
G21 then provides **112 new blank answer-review** and **27 blank
claim-review** rows, with source/candidate arm identities hidden until
adjudication. No reviewer judgment was auto-filled, and every
original, full question, model completion and unblinding map stays
under ignored private `reports/local/s2-g21-canonical-writer-20261104/`.

**Architecture decision:** retain `CANONICAL_CLAIMS` as a
promising **evaluation-only opt-in**, not the product Writer default.
Source identity, actor/vault/path ACL, factual claim entailment,
scope/time/negation/conditional checks and post-inference revocation
are untouched. An independent, source-family-disjoint EN/ES quality
holdout with actual Worker ingest is mandatory before any promotion.
`S2 OPEN / E5 SHADOW / S3–S5 BLOCKED`.

## G22: canonical abstention review and corrected source-section quote check (2026-11-04)

G21's **112/112** structurally valid canonical outputs remain a useful
contract finding, not factual accuracy. G22 compared the eight distinct
G21 question clusters to the already existing 215-case historical
SOURCE-only review, and independently rechecked the original SHA and
every actual parsed `SECTION.text` value within all 112 frozen requests.
It did **not** fill or change human reviewer CSVs, run production HTTP,
or acquire independent new gold. All 112 repeated arm/budget requests
must remain distinct from the **eight** question-level observations.

| Canonical Writer abstentions                                                                          | Number |
| ----------------------------------------------------------------------------------------------------- | -----: |
| 5 historically `NOT_ANSWERABLE` questions × 14 variants                                               | **70** |
| Historically `ANSWERABLE_EXPLICIT`, original reviewed quote **present in the actual source sections** | **15** |
| Historically `ANSWERABLE_EXPLICIT`, reviewed quote absent from the actual source sections             |  **0** |
| Total canonical abstentions                                                                           | **85** |

**Material correction to G21 follow-up diagnosis:** a preliminary
check compared reviewed quotes against a _raw JSON-serialized prompt_.
Literal newlines/quotation marks can be escaped there, falsely
suggesting an absent source quote. The corrected G22 audit parses
each authorized `SECTION` JSON object, hashes its decoded `text`,
checks the original-bound SOURCE, and then searches for the literal
reviewed quote. The third question (EN) has its reviewed answer
quote **present in 14/14 source contexts**, not missing. All 14
canonical variants nevertheless abstained; all 14 duplicated-contract
affirmatives from G20 were the **same claim repeated**, not 14
independent, factually verified answers. This is a potential false
abstention concentrated in one question, not proof of a retrieval miss.
In the fourth question (EN) the reviewed quote was also present, but
the **fixed-three 3450-UTF-16** profile abstained where the other
13 configurations affirmed; the additional 3302 UTF-16 suggests
investigating context interference, not automatically activating
a longer context. The first positive EN question returned 14/14
canonical affirmatives, also still requiring claim review.

Thus **15** abstentions with available literal evidence warrant
claim/answer-role adjudication, not an automatic `false negative`
label: exact quote presence is necessary for the previously reviewed
literal evidence but not a proof of all conditions, entailment, or
correctness of model claims. The five source-negative questions
produced 70 structurally valid abstentions **consistent with the
historical review**, not fresh blind human agreement.

A separate AI-only source-context screen (23 distinct contexts) and
claim/citation cross-check (8 distinct claim+source pairs, models
Gemma 3 4B and Qwen 3.5 9B) returned **conflicting proposals and
occasional unverifiable witness quotes**. Initial Qwen 3.5 JSON
attempts were invalid and are not interpreted as negative factual
verdicts. Model suggestions do not replace independent human
review. An additional cross-model aggregate script was prepared
but its execution was blocked by connection security controls;
it must not be reported as executed. The human source-only
(8), G21 whole-answer (112) and G21 claim (27) review queues
remain blank.

**Architectural decision:** retain the canonical contract as an
**evaluation-only opt-in**, and prioritize a _context sufficiency /
claim entailment_ gate that preserves subject, predicate, negation,
direction, time, conditions, actor/vault permissions and post-inference
revocation. Do not force answers from evidence string matches.
A future G23 experiment should compare canonical vs duplicated
on fresh positive EN **and ES** sources (all four Spanish G21
questions were source-negative), independent source review before
answer review, and actual used-token budgets. Source-code defaults,
SOURCE authorization and release gates remain untouched.
See `reports/local/s2-g22-canonical-abstention-audit-20261104/`.
**S2 OPEN / E5 SHADOW / S3–S5 BLOCKED.**

## G23: balanced answerability and sufficiency study — partially prepared (2026-11-04)

G21's eight cases contained **zero answerable Spanish questions**;
thus its Spanish abstention results could not measure Spanish
answering. G23 deliberately uses the historically SOURCE-only
reviewed 215-case DEV cohort to select **64 other distinct questions**,
excluding the G20/G21 pilot IDs: **24 EN answerable, 24 ES answerable,
8 EN not-answerable and 8 ES not-answerable**, spanning all
**12 original source SHA identities**. Selection is deterministic
round-robin per associated original and was recorded without
consulting historical Writer answers or method outcome. The original
human-review CSV was read only for stratification, **not modified**.
These are historic DEV labels and not new independent adjudication.

The private `g23-questions-64-stratified-PRIVATE.csv` contains the
actual questions. Heuristic coverage indicators include temporal,
conditional, explanatory, identity and quantity questions; the
corpus slice is sparse in explicit negation and quantity. Therefore
`G23-BANCO-SINTETICO-DE-PREGUNTAS.md` adds **30 unexecuted
synthetic contrasts** (12 positive, 18 negative across EN/ES),
covering wrong subject, relation direction, negation, temporality,
conditions, modality, number/units, injection, contradictions,
access-scope and paraphrase. Synthetic expected answers are
illustrative design fixtures, **not human gold**.

A TypeScript source-bound native Writer freeze is authored under
`reports/local/s2-g23-sufficiency-bilingual-20261104/g23_freeze_writer.ts`.
It proposes 208 paired, SHA/source-bound requests: 64 canonical
lexical-one, 64 duplicated lexical-one (direct contract comparison),
64 canonical BGE+E5+BM25+lexical, and 16 canonical lexical-three on
eight positives per language. The same pinned Qwen digest, prompt,
temperature, seed, original spans and output/context ceilings are
specified, with all questions, requests and responses private.

**Execution update (explicit user-authorized retry):** the original
remote security-blocked invocation was retried without changing
transport or permissions; the same TypeScript freeze completed with
exit code 0. **All 208 configurations were frozen** with SHA/original
offsets. There were only **178 distinct provider request hashes**
because 30 configurations produced _identical request bytes_ in the
same case/contract (27 lexical-one versus BGE, 3 lexical-one versus
three windows). **178 one-shot real local Qwen 2.5 7B calls** were
completed; outputs were reused for 30 identical frozen input hashes.
They are 208 logical method configurations, not 208 independently
sampled provider executions. The earlier 64 questions were held
fixed (24 EN/24 ES positive, 8 EN/8 ES negative).

| G23 original-bound Writer arm                     | Planned method profiles | Structurally valid | Affirmative proposals | Valid abstentions | Rejected |
| ------------------------------------------------- | ----------------------: | -----------------: | --------------------: | ----------------: | -------: |
| Lexical-one + canonical                           |                      64 |             **64** |                 **2** |            **62** |        0 |
| Lexical-one + duplicated                          |                      64 |                 56 |                **39** |                17 |        8 |
| BGE+E5+BM25+lexical + canonical                   |                      64 |             **64** |                 **3** |            **61** |        0 |
| Lexical-three + canonical (16 selected positives) |                      16 |             **16** |                 **1** |            **15** |        0 |

On the historical positive 24+24, literal SOURCE-only quote
availability in actual decoded/verified sections was **20/24 per
language with lexical-one** and **22/24 per language with hybrid
BGE**. Nevertheless canonical abstained for **all 24 positive
Spanish questions**, including all 20/20 or 22/22 with the literal
historical quote present. Quote presence is a retrieval proxy;
factual support still needs claim/answer review.

The **30 synthetic EN/ES contrasts were also executed** as 60
one-shot Qwen protocol requests. Canonical returned **0/12
affirmatives on explicitly positive synthetic questions** and
**18/18 valid abstentions on negative scenarios**, with no
structural rejections. Duplicated produced **12/12 affirmative
positive proposals**, **9/18 negative abstentions**, 5 affirmative
negative-risk proposals and **4/30 structural rejections**.
This reveals a **degenerate canonical-abstention behavior** despite
perfect structural acceptance, and potential irrelevant/unsupported
affirmatives from the duplicated contract; _neither_ result
certifies factual accuracy.

G23's 178 unique answer packets and 55 atomic claims remain
**unreviewed** in the private queues. An initial scorer V2
mistakenly assigned 30 shared request outputs to the wrong
retriever; its records were quarantined as `INVALID-V2-...`.
The corrected V3 scorer assigns outputs by each frozen method
manifest and verifies per-arm denominators.

**Decision:** the current canonical contract is **not promotable**,
and duplicated answer text cannot be accepted without strict
claim-to-original support and answer-role entailment. Investigate a
safe combination of responsive generation with deterministic
canonical output derived solely from _verified_ claims, rather than
forcing the current canonical prompt. Authentic SOURCE ingest,
HTTP/actor/vault/ACL/revision/revocation tests, fresh source-family
holdout and independent human claim review remain mandatory. Private
logs, question texts, source originals and responses stay in
`reports/local/s2-g23-sufficiency-bilingual-20261104/`.
`S2 OPEN / E5 SHADOW / S3–S5 BLOCKED`.

## G24: responsive generation + externally reviewed deterministic claim composition (2026-11-04)

G23 showed the original native `DUPLICATED_ANSWER` Writer returned
**39 affirmative, structurally valid proposals** on 48 historically
source-answerable EN/ES questions, while the current
`CANONICAL_CLAIMS` contract largely abstained. Neither was a
factual-accuracy result. G24 implements a **new optional
TypeScript evaluation component**:
`packages/evaluation/src/s2-g24-reviewed-claim-composer.ts`,
exported from the evaluation package but **not wired to product
HTTP/Reader/Writer**, and with no new inference dependency.

G24 preserves the old responsive-generation protocol but replaces
the idea of automatically accepting generated `answerText` with
two explicit stages:

- `proposeS2G24ReviewedClaimComposition`: replays the original
  `observeS2AtomicNativeWriter` auditor against the exact raw
  Qwen provider bytes, and verifies request/response SHA, original
  SHA, UTF-16 offsets, frozen source IDs, exact `SECTION` JSON
  bytes/decoded text and numeric atoms. It outputs **no user
  answer**, merely individually source-bound witnesses.
  A literal sentence and a paraphrase are both admissible _for
  external review_: paraphrases require review of their complete
  cited section, not an automatically inferred entailment.
- `composeS2G24ReviewedAtomicAnswer`: requires a complete external
  review set bound by question/request/response/claim/witness/source
  hashes; core relation facets (subject, predicate, direction,
  polarity, requested answer role) must be `ALIGNED`.
  Explicit temporal/conditional/modality qualifiers cannot be
  marked not applicable to evade review. Any conflict, uncertainty,
  missing claim or revoked/not-authorized section withholds the
  **entire** answer. With an explicit post-review source
  reauthorization callback, the final text is built
  deterministically from those reviewed statements, never from
  unaccounted model prose.

The supplied review packet does not prove who authored its verdicts
or that a second model is independently calibrated. A callback
used in tests does **not** establish real PostgreSQL/HTTP ACL.
Consequently even a passing composition returns
`REVIEWED_COMPOSITION_EVALUATION_ONLY`,
`independentHumanReviewVerified=false`,
`productionAdmission=false` and `releaseGateAccepted=false`.

**G24 G23 replay, no new model calls:** on the 64 original G23
`DUPLICATED_ANSWER` cases and 30 synthetic controls, the
source-bound preflight found:

| Frozen subset         | Total cases | Literal claim candidates | Paraphrased candidates | Retained without candidate |
| --------------------- | ----------: | -----------------------: | ---------------------: | -------------------------: |
| EN source-answerable  |          24 |                        5 |                     15 |                          4 |
| ES source-answerable  |          24 |                        6 |                     13 |                          5 |
| EN/ES source-negative |          16 |                        0 |                      0 |                         16 |
| Synthetic positive    |          12 |                       11 |                      1 |                          0 |
| Synthetic negative    |          18 |                    **5** |                      0 |                         13 |

These **56 candidate packets** are **not supported answers**.
The five literal claims from negative synthetic questions
demonstrate precisely why source-verbatim matching must not
authorize answer-role entailment or product release. **0/94
unreviewed outputs were published**. The outcome is grounded in
`reports/local/s2-g24-reviewed-claim-composer-20261104/` and
the G23 frozen original/provider bytes. No historical review CSV
was edited. Tests include manipulated raw provider response,
source revision, citation IDs, Unicode, false direction,
conditions, temporal scope, numeric mismatch, complete-claim
review and source revocation.

**Integration boundary:** real SOURCE ACL/actor/vault/revision and
post-inference revocation, independently assessed claim entailment,
and an unseen bilingual source-family holdout remain required before
enabling this in a live Writer. Keep lexical-1 efficient by default,
lexical-3/adaptive, E5/BGE/RRF opt-in/shadow, and multivector
experimental pending true ColBERT evidence. Do not confuse
G24's reviewer-ready coverage with factual precision.
`S2 OPEN / E5 SHADOW / S3–S5 BLOCKED`.

## G25: dual semantic proposal and SOURCE revalidation (2026-11-04)

AKP now has an **optional evaluation-only** G25 module,
`packages/evaluation/src/s2-g25-dual-semantic-shadow.ts`.
It reuses G24's pinned original/request/provider response, and
`assessS2QuoteSemantics` (question-focus + complete-claim NLI)
with **two distinct pinned semantic model families**. It requires
the SOURCE revalidator **before and after** model calls, and withholds
on denial, mismatch, contradiction, disagreement or uncertainty.
It never constructs G24 human review receipts, proves semantic
correctness, enables `productionAdmission`, or returns answer text.

The new optional API bridge
`apps/api/src/s2-g25-source-read-revalidation.ts`
uses the pre-existing `sourceDiscoveryStillReadable` with the
request's original actor, space, query and frozen SOURCE discovery,
then requires a fresh ObjectStore-backed SHA-verified original.
The application route and default permissions **were not changed**.
Ten adapter tests use mocked SQL read results; 25 existing
SOURCE/Writer route tests passed. Authentic E2E operation of the new
bridge remains unverified until a connected HTTP/SQL/actor/vault test
and its real object re-reader are wired.

**Actual local-verifier shadow on 30 frozen synthetic G23 cases:**
Gemma 3 4B + Llama 3.2 3B, each pinned by its local Ollama
digest, made **84 successful HTTP model calls** (42 per family).
On the 12 source-positive cases, both separately proposed support
for **7**. On 18 negative cases, one conflicting-two-limit scenario
(EN-N08) also received **unanimous individual-claim support**:
each statement was drawn from source, yet the question asked for
one value, which the contradictory sources did not establish.
This is a direct counterexample to treating model unanimity as
whole-answer truth. No answer was published.

G25 therefore added a generic fail-closed rule:
**multiple independently supported statements still require a
separate whole-answer consistency review**, or the entire output
gets `WITHHELD_MULTI_CLAIM_CONSISTENCY_UNREVIEWED`.
A post-observation replay of this rule changes exactly EN-N08:
the provisional proposal-only partition is **7/12 positive** and
**0/18 negative**. This new rule was introduced **after viewing
the G25 data**, so those counts are _exploratory_, NOT independent
validation or an accuracy estimate; new source-family-disjoint
cases and human claim/answer review are mandatory. All 30 outputs
remain evaluation-only, with no authorizations or user-visible
answers. Source callback in this local pilot was a **synthetic
fixture**, not real HTTP ACL.

**Additional 20-question real-original DEV pilot (not independent):**
the same pinned local pair reviewed a SHA-predetermined, language
balanced frozen G23 subset (8 source-answerable + 2 source-negative
in each language). Reused 20 Qwen Writer responses; made **40
additional local semantic-model calls**, with offline SHA identity
checks only, **not actual SOURCE authorization**. All **20/20
were withheld**, including **16/16 historically answerable**
questions (12 semantic vetoes and 4 invalid Writer structures).
The four historical negatives had Writer abstentions and never
entered semantic approval. Some attempted semantic assessments
returned `REJECTED` or `INSUFFICIENT` rather than a supported
pair. This shows the current dual-check protocol **over-withholds
on real-original input**; it does not establish that those
positive questions were actually unanswerable or factually
incorrect. No production enablement is justified. A fresh
source-family-disjoint cohort with reviewed claim/answer-role
labels remains required to tune and compare any variant fairly.

Details and aggregate receipts:
`reports/local/s2-g25-dual-semantic-source-shadow-20261104/`.
G24 responsive generation stays opt-in/evaluation, G21 canonical
remains unpromoted, lexical-1 remains the efficient comparator and
E5/BGE/graph/multivector remain optional or shadow pending proof.
**S2 OPEN / E5 SHADOW / S3–S5 BLOCKED.**

## 4. Operational boundaries

- G14–G15 introduced no mandatory server, vector database, API key, external inference or reindex. G16 separately created a **disposable PostgreSQL test container**, not a product runtime dependency; G17's lexical candidate query builder is pure, offline-gated and remains unwired.
- The TypeScript SOURCE-window selector can be imported from `@akp/retrieval`, but is **not** yet the product's default selector. The RRF composer is likewise not wired to runtime.
- The old `apps/api/package.json` working-tree change predates this slice; do not reset or stage it as part of this implementation.
- Independent human verdict CSVs, original source bytes and generated answer text stay under private local `reports/local/` or local test fixtures; only safe aggregate evidence belongs in handoffs.
- Re-run exact Node 24 CI/build, relevant authenticated integration, security gates and independent gold **before** enabling any option.

See `reports/local/s2-definitive-root-benchmark-20261103/` for frozen G12/G13, G14 parity receipts and test logs. An offline quote hit is not a factual answer, and a passed unit test is not an authenticated end-to-end release.
