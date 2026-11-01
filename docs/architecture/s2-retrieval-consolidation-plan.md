# AKP S2 — Retrieval consolidation and end-to-end repair plan

**Status:** ACTIVE ENGINEERING PLAN / NOT RELEASE ACCEPTANCE  
**Created:** 2026-10-30  
**Base:** `fb54ad15b0e40f76fd8201eec390e168793296d3`, PR #38 `chore/retrieval-generality-policy`  
**Isolated local worktree:** `<local-consolidation-worktree>`

**Local branch:** `fix/s2-retrieval-consolidation`  
**Safety:** PR #38 remains draft/unmerged; no production promotion; `releaseGateAccepted=false`.

## 0. Read this first in every new session

This document is the **implementation coordination plan**. The normative S2 requirements remain in `docs/architecture/core-redesign-execution-spec.md`; historical experiment evidence remains in `docs/architecture/s2-semantic-experiments-and-integration-ledger.md` (sections 1–127); technique status is machine-readable in `policies/s2-technique-disposition.json`. The previous consolidation decision is `docs/architecture/s2-configurable-engine-consolidation-audit.md` (2026-10-28). This plan **supersedes fragmented chat to-do lists, not the underlying specifications or recorded evidence**.

On continuation: (1) check the local branch/HEAD and remote PR head; (2) read this plan, the last completed checkpoint and relevant code; (3) do not re-run known negative experiments without a new falsifiable reason; (4) implement one coherent runtime boundary at a time; (5) run focused safety checks then a final complete real HTTP path; (6) update this document with observed results, changed paths and commit. Do not silently switch branches, change defaults, merge, delete other experiments, or treat a green CI as semantic acceptance. Do not claim independent review of AI-authored cases.

## 1. Executive engineering finding

AKP does **not** need another RAG framework. Its core building blocks exist: immutable SOURCE custody; PostgreSQL indexed knowledge units; exact, lexical, vector (E5 optional), graph/community channels; query planner and reciprocal-rank/unit-aware fusion; source-bound ContextPacket; conditional evidence Reader and deterministic/LAYERED support; reviewed SOURCE propositions; native governed Writer and claim/citation auditing. The failure is incomplete **vertical cutover and integration** of those blocks, with multiple shadow alternatives, hidden feature flags, and no single end-to-end quality contract.

Repository inventory from current base: 1,144 tracked paths; `apps/api/src/routes/search.ts` ~5,816 lines; the S2 ledger has 127 numbered sections; `policies/s2-technique-disposition.json` classifies 39 techniques (3 RUNTIME_DEFAULT, 10 RUNTIME_OPT_IN, 3 SHADOW_ONLY, 16 EVALUATION_ONLY, 2 REQUIRES_CUTOVER, 2 REJECTED, 3 UNIMPLEMENTED_GATE) and 79 supplementary modules (77 evaluation-only, 1 shadow, 1 opt-in). These classifications describe declared disposition, **not independently proven reachability or correctness**. Inventory numbers are base-SHA-specific.

### Crucial benchmark qualification

The V3 HTTP benchmark **did not execute the normal ingestion-to-indexing path over twelve full originals**. Its fixture stored 12 original SOURCE objects, then manufactured **60 knowledge documents containing the first exact proposed quote for each English positive**. The fixture inserts no embeddings/generations. Search therefore exercises authentic HTTP authorization and deterministic search/context, but a limited artificial index, with no operational E5. It must not be presented as a representative end-to-end result of the complete deployed AKP pipeline. The 240-case dataset has 120 positives (=60 underlying facts translated EN/ES) and 120 AI-authored negative proposals; those are DEV labels, not independent certification.

Recomputed from `AKP_S2_V3_EVALUACION_REAL_HTTP_RAG_20261030.zip`:

- positive Search returned a result: **28/120** (EN 24/60; ES 4/60).
- positive ContextPacket SUPPORTED: **23/120** (EN 21; ES 2).
- model-generated response accepted by automated judge: **15/120** (EN 14; ES 1).
- **92/120 positives have zero Search hits**, therefore priority must be retrieval/index coverage before changing Writer.
- conditional judge-accepted precision **15/17 = 88.2%**, N=17 and no human certification; report alongside 15/120, never in isolation.
- Other earlier DEV datasets show markedly different values. Do not mix them as one metric.

This is a severe DEV result, **not causal proof that production thresholds alone explain it**. The missing vector index, artificial quote-only projection, SQL lexical matching, source unit coverage and routing are independent candidate causes.

## 2. Previous review vs this review

Previous 2026-10-28 audit is right to demand: one configurable engine; one authority for source truth; typed retrieval boundary; Reader → structural guard → ContextPacket → Writer with per-claim verification; reject speculative fallback and unsupported semantics. Keep those commitments.

**Additional or sharpened obligations discovered here:**

1. Verify **index construction parity** first (full SOURCE → structured extraction → authorized review/publication → knowledge units → searchable lexical projection → ACTIVE vector generation). V3 bypassed that and cannot establish true product recall.
2. Move **planning, capability resolution and scoped retrieval orchestration** out of two large HTTP handler paths with one shared typed operation; preserve both endpoints' ACL and revision semantics. Current `executeScopedKnowledgeRetrieval` is only an authority wrapper over a very large `queryKnowledge` function; this is _partial_ S2.1, not completed S2.1.
3. Current `planQuery` already adds vector as an optional channel to intents when available (do **not** reimplement the earlier 'vector for all' fix). Whether the channel executes depends on `AKP_VECTOR_ENABLED=true`, matching active generation/revision, and available provider; check run-time rather than guessing.
4. Lexical SQL still uses `plainto_tsquery('simple',query)` conjunction and optional `boundedUnitLexicalRecallQuery`; the latter is runtime-opt-in because earlier sibling-depth tests produced distractors. Correcting candidate coverage is not permission to assert evidence or flip flags blindly.
5. Make no model-generated translation the source of authorized answer truth; its only legitimate role is an optional retrieval variant, while original query, retrieved SOURCE and qualifiers remain final authorities.
6. Stop comparing a known-document or known-answer oracle with blind search. BM25/TF-IDF whole-file and PREFIX_2600/QUERY_LINES_2600 are proxy baselines, not product RAG nor manual Obsidian.
7. Treat source-level Recall, passage-level Recall, admitted evidence, fully supported generated answers, invalid citations and abstention as **separate** stages, recorded for identical cases.
8. Resolve scattered decision owners and experimental `S2` imports by classifying _actual callers_ and removing code only after a proven safe cutover; the disposition registry is not a call graph.

## 3. Target architecture — one source authority, one configurable pipeline

```text
Immutable SOURCE + structured extraction + human review / publication
   → versioned, provenance-bound knowledge units / lexical + ACTIVE E5 indexes
   → user HTTP/MCP authentication and effective ACL/vault/path/revision scope
   → shared query plan + retrieval profile and provider/index availability
   → bounded parallel exact / lexical (BM25-like) / vector / optional graph
   → dedupe and unit-aware RRF, keep leaf evidence + parent metadata
   → optional bounded reranker (ordering only)
   → source-specific original passage windows; ACL and hash recheck
   → one Reader / structural-answer-slot verifier / conflict guard
   → ContextPacket with cited SOURCE spans, revision and token budget
   → native Writer from those SAME admitted packet sections
   → atomic-claim audit / citation provenance + final revocation recheck
   → answer OR explainable abstention, with safe telemetry per stage
```

The selected index/embedding revision, retrieval profile version/hash, query/intent, allowed vault/path scopes, SOURCE identity and original question must be pinned consistently across the request. No intermediate component may widen ACL, turn exploratory hits into supported facts, promote machine-generated knowledge to HUMAN_REVIEWED, borrow another claim's citation, or treat a literal quote as entailment.

**Responsibilities:** API authenticates/resolves authorization, error/redaction/HTTP/MCP. Retrieval owns query planning, channel availability, candidate generation, dedup/fusion, source windows and ContextPacket assembly. Evidence Reader/structural guard owns support decisions, returning typed answer-slot/value+source binding (or UNKNOWN). Writer only generates from supported packets; claim auditor checks every asserted statement. Evaluator consumes trace outputs without becoming product admission authority.

**Config:** introduce one small, versioned effective `RetrievalExecutionProfile` derived from governed config, with explicit vector readiness / profile hash / budgets / feature capability checks, rather than scattered environmental toggles interpreted differently by Search and Context. Keep existing environment names during migration; no new conflicting flags. Reject incompatible combinations at start, not silently during a query. Add real evidence of model/provider revisions and indexing generation.

## 4. Ordered implementation — prioritize runtime changes over partial benchmarks

### Baseline freeze — freeze and classify before editing defaults (STARTED)

- [x] Preserve old checkout and create clean local worktree at PR head.
- [x] Compare normative spec, 2026-10-28 cutover audit, ledger §§48/74/77–95/111–127 and real code.
- [x] Establish V3 92/120 search misses and fixture-index caveat.
- [ ] Produce a _consumer-aware_ reachability matrix for all 39 techniques / 79 supplementary modules: definition, imported by, invoked by, runtime flag, default, source-authority effect, test owner. Classify no-consumer only after scanning dynamic registrations and scripts; preserve security/forensic evidence.
- [ ] Pin full current feature/env/profile/index generation configuration for each reference deployment (do not copy secrets to reports).

### Shared planning — one query-plan and authorized retrieval owner (IN PROGRESS)

- [x] Deduplicate identical Search and Context `planQuery + reconcilePlanWithSearchMode` expression into a single pure typed helper. Preserve exact inputs, output and omitted-channel semantics; no default changes. This is the _first runtime code slice_.
- [ ] Extract `queryKnowledge` orchestration from `apps/api/src/routes/search.ts` into a maintained application/retrieval module gradually, **not** wholesale copy/paste and not a second search engine. Separate authorization-scoped input, channel queries, fusion, source selection and admission.
- [ ] Verify source scopes and revision pinning in every path (HTTP Search/Context, MCP, continuation, graph, raw and federated), including revocation mid-read.
- [ ] Bind Search and Context to same effective plan and one typed stage record; prevent plan/provider drift.
- [ ] Keep first slice behavior-preserving; minimal targeted regressions before broad tests.

### SOURCE discovery — actual index coverage and multilingually capable candidate generation

- [ ] Run _real standard ingestion/indexing_ on the twelve originals into fresh disposable scope; verify the full source-to-unit transformation, active lexical index and ACTIVE E5 generation, with durable provenance. No synthetic HUMAN_REVIEWED rows as substitutes for real governance outside a clearly labeled fixture.
- [ ] Trace each of 120 answerable questions: source exists → gold unit indexed → gold candidate by channel → fused rank before truncation → selected excerpt. Distinguish indexing failure, ranking displacement, missing appropriate window and channel unavailable.
- [ ] Consolidate bounded lexical recall over non-claim Markdown units, preserving per-vault scope and preventing OR-noise pool starvation; use existing implementation and measured counterexamples, not new token heuristics.
- [ ] Make vector readiness and degradation legible (requested/available/executed); preserve exact and lexical behavior when vector provider is unavailable.
- [ ] Compare contextual title/heading input strategies with actual revision-correct re-embedding. Parent helps ranking; only source-bound leaf content can prove factual answers.
- [ ] Use RRF / hybrid fusion with independently bounded channels and explicit source-unit diversity; do not lower evidence thresholds to recover recall.
- [ ] Do not promote sibling-depth=4 or BGE purely on ranking metrics; existing runs observed distractors and hard-negative false relevance.

### Evidence and context — one evidence-selection and Reader/structural decision owner

- [ ] Carry typed query role, qualifiers, source exact answer span/value, temporal scope, condition, negation and citation across Reader → structural guard → ContextPacket, never silently drop fields.
- [ ] Select compact original SOURCE leaf windows containing answer-bearing phrases. Confirm exact SOURCE hash + locator and eligibility, not only semantic similarity or title matching.
- [ ] Normalize cross-language query variants only for discovery, not for SOURCE claims or reviewer decisions.
- [ ] One decisive support result `SUPPORTS | CONTRADICTS | UNKNOWN`; no affirmative voting from QA/NLI/BGE agreement. On incompatible or missing proof abstain with reason.
- [ ] Preserve freshness, review and revocation before and after long-running provider calls.

### Writer fidelity — native Writer integration, full-answer fidelity, latency

- [ ] Feed the exact same authorized ContextPacket to the real native Writer route; no separate manually called Gemma sidecar in 'end-to-end' measurement.
- [ ] Require bounded per-claim source/citation checks (including compound answers), no borrowed or model-invented source identifiers. Verbatim quotes prove attribution, not entailment.
- [ ] Fail closed on timeout, conflict, stale proof, provider malformed response and permission revocation; record distinct abstention categories.
- [ ] Implement actual total request p50/p95 (cold/warm), model/provider time, index time, tokens, and audit time. Never add unrelated stage p95s as E2E p95.

### Product evaluation — one product-level evaluation contract, then cleanup and release decision

- [ ] Fix same 240-case internal evaluation under ordinary index and native Writer, including per-language/per-family counts. Reuse case IDs and identical SOURCE hashes, but do **not** rebrand exposed DEV labels as a blind holdout.
- [ ] Measure separately: indexed gold coverage; source-unit Recall@1/5/10; answer-bearing excerpt Recall@k; Search nonempty; ContextPacket admitted; complete answer and citation correctness; precision among emitted; task success over 120 answerable; negative false admission / unsupported answers with suitable independent labels; latency/resource/token use.
- [ ] Compare one production-pipeline candidate against deterministic, hybrid candidate and a genuinely fair blind human baseline if organized; previous source-known oracle remains diagnostic only.
- [ ] Only then remove truly dead, rejected alternative imports/flags/scripts, backed by consumer inventory, negative regression and a migration note. Archive historical evidence in Git rather than accumulating new duplicate architecture docs.
- [ ] Full clean checkout same-SHA CI, security, provider degradation and actual HTTP E2E. Keep S2 OPEN until explicit release requirements are fulfilled; do not invent acceptance.

## 5. Runtime and measurement contracts

A single per-request, redacted stage record should expose (without raw private question or source text): `requestHash`, `authorizedScopeHash`, `profileHash`, `corpusRevision`, `indexGeneration`, `providerRevisions`, `plannedChannels`, `executedChannels`, `skippedReason`, `candidateCountByChannel`, `fusedCount`, `sourceWindowCount`, `admissionStatus`, `readerReason`, `writerStatus`, `citationAuditStatus`, `finalDisposition`, timings, token counts and `diagnosticOnly`. Keep privileged granular trace private. Distinguish `NOT_RUN`, `NOT_AVAILABLE`, `ZERO_OBSERVED`, and `NOT_ADJUDICATED`. Consent/ACL still control access to trace.

Do not report one unqualified 'RAG precision'. Report at least:

- Search hit coverage among **all answerable** cases.
- Unit-level Recall@k and answer-bearing passage Recall@k separately, with actual gold/denominator.
- Evidence admission fraction.
- Generated/accepted fraction conditional on generation, and **end-to-end answered correctly / all answerable**.
- Correct abstention and false admission rate on independently verified unanswerable cases; otherwise label DEV proposed.
- Metrics split EN/ES, source family and clustered 60 unique facts; show uncertainty.
- Actual end-to-end HTTP p95 and effective profile/model/index SHA.

## 6. Reference implementations informing choices (NOT AKP scores)

- Microsoft Azure AI Search Hybrid Search / RRF: https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking — fuse parallel lexical and vector ranked sets using RRF, optionally rerank the fused results; keep per-channel subscores for diagnostics.
- Anthropic Contextual Retrieval: https://www.anthropic.com/research/contextual-retrieval — contextualize chunks with parent document context for BM25 and embeddings, then rerank candidates; published gains are **their own benchmark**, not AKP targets.
- Microsoft GraphRAG Local Search: https://microsoft.github.io/graphrag/query/local_search/ — maintain explicit mapping from graph entities to source text units and prioritize actual text evidence; graph relationship alone is not a citation.
- LlamaIndex evaluation: https://docs.llamaindex.ai/en/stable/module_guides/evaluating/ — distinct retrieval hit/precision/MRR and response correctness/faithfulness; use definitions, not a synthetic universal 'accuracy'.

## 7. Non-negotiable decisions and rejected shortcuts

- Do not write a second semantic decision pipeline or duplicate HTTP versus MCP engines.
- Do not turn on E5/BGE/LAYERED / bounded recall by fiat based on this exposed DEV set.
- Do not loosen ACL, trust, SOURCE, review, freshness, claimed-evidence or default Writer policy to improve coverage.
- Do not use the label 'manual 100%' for known-source/known-answer oracle or 'RAG precision 88%' as a product score.
- Do not regenerate the current 240 cases or their answers simply to increase apparent success.
- Do not spend multiple full runs on failed known experiments before implementing the documented cutover.
- Do not conflate a 200 response with a correct answer, or a source-family hit with an answer-bearing leaf.
- No background work claims: each session must leave actual files, diff, observed checks and explicit pending gates.

## 8. Local checkpoint / continuation log

**2026-10-30 initial:** created isolated worktree at `fb54ad15`; confirmed clean base. Reviewed existing 2026-10-28 architecture audit, normative S2.1, evidence-admission ledger §§48/74/95/112/127, route, planner, SQL lexical and vector paths, V3 fixture and original raw per-case scores. Important correction to earlier casual narrative: the planner already adds vector for any applicable intent when enabled; V3 did **not** create vector generations. No deployment/merge/default flag changed. First code change is Shared planning shared pure query planner extraction; mark complete only after a diff and typecheck.

**Future session must append:** exact local HEAD, paths modified, completed P# checklist, tests and their scope, benchmark numerator/denominator if any, blockers and first next change. Keep this file concise as the main development plan; historical details belong to the existing 127-section ledger.

**2026-10-30 Shared planning code checkpoint:** Both authenticated HTTP routes now use the same pure planAuthorizedKnowledgeQuery helper; no runtime flags or admission changes. Offline frozen-lockfile install succeeded. Prettier, full workspace lint and typecheck, 691-module dependency boundary audit, 11 boundary/import-surface tests, and 18/18 focused API tests passed. The broad pnpm check test phase could not start cleanly because Turbo failed to create .turbo log directories in this new Windows worktree (environment failure; not a claim that the full unit suite passed). Node v25.2.0 is outside the declared supported >=24 <25 range; rerun final CI on Node 24. No complete Search/Context/Writer quality gain is claimed. Next first change: split channel/index readiness diagnostics from the HTTP handler and start a normal full-SOURCE indexing run before any semantic threshold or default changes.

**2026-10-30 SOURCE discovery SOURCE discovery checkpoint:** Confirmed a distinct architectural gap: S1.6 units live in `source_projection_units` (migration 092), while the main `queryKnowledge` and its `raw` channel search only `knowledge_documents` / `knowledge_units`. Storing and extracting SOURCE does not make its passages globally discoverable by RAG.
Implemented bounded 2-of-N lexical candidate selection in the existing authorized `GET /v1/sources/:id/artifacts/:artifactId/units?query=...`, preserving independent `source:read`, current source/artifact, both source/Markdown SHA pins, UTF-16 locator integrity, and legacy unfiltered response semantics. Added `db/migrations/094_source_projection_unit_lexical_index.sql` (GIN). A disposable PostgreSQL 17 SQL/index probe returned 1 English match, 1 Spanish match and 0 absent matches; local API typecheck passed. This remains **candidate-only**: not globally searchable, not approved/citable automatically, no measured product Recall improvement.
**Next code cutover:** connect revision-locked source passage discovery to the same typed Search/Context retrieval operation, resolving `source:read` authorization separately from `knowledge:read` and never inventing a `knowledge_documents` UUID. Then test with the real 12-source ingest/index and native Writer. Until integrated, count this as SOURCE discovery partial, not a completed source RAG. Explicitly preserve the machine-extracted trust marker and do not promote experimental modes/thresholds.
**2026-10-30 verification:** Local API TypeScript typecheck passed after malformed-query type hardening, source-bound integrity/rebind focused tests 9/9 passed, `docs:validate` passed (71 Markdown files, 16 product guides), `retrieval:generality:validate` passed, and `git diff --check` passed. PostgreSQL 17 tested the actual GIN/search SQL expression on three sample records. No normal full-source HTTP proof and no native Writer accuracy comparison occurred; no production thresholds or search defaults were modified. Node 25 locally is outside the declared Node 24 range, so same-SHA clean CI remains outstanding.

### Static implementation reachability checkpoint (2026-10-30)

Dependency-cruiser was run against the same local code SHA and analyzed **691 modules, 2,099 declared module dependencies**. Transitive static reachability from `apps/api/src/server.ts` included 240 modules; from `apps/worker/src/worker.ts`, 152; from `apps/mcp/src/server.ts`, 26. This is an import/dependency census, **not a call-path execution certificate**: package barrel exports make many nominally reachable files that the runtime never invokes; dynamically registered providers/configuration remain outside pure static proof.

Against the existing 39-technique registry: all 3 RUNTIME_DEFAULT entries had static reachability and a non-barrel inbound import. Among 10 RUNTIME_OPT_IN entries, 7 had a non-barrel inbound import and 3 did not. Among 3 SHADOW_ONLY, 2 did and 1 did not. Among 16 EVALUATION_ONLY, 8 had direct non-barrel inbound imports, 5 only transitive/barrel reachability, and 3 were absent from the analyzed production graph. Both REJECTED entries and all 3 UNIMPLEMENTED_GATE entries were absent from the production graph. Among 2 REQUIRES_CUTOVER entries, one had a direct inbound import and one was only transitively reachable.

**Interpretation:** the declared technique registry is coherent at a coarse level, but cannot be used as proof that 39 techniques are operational. A declared EVALUATION_ONLY module with a package export should not be counted as an active admission engine. Before cleanup, inspect actual feature-gated invocations and contract consumers; ensure rejected techniques stay non-authoritative. Particularly important gaps are `source-section-independent-selection` and `complete-atomic-answer-coverage`, which are still marked REQUIRES_CUTOVER. Source projection lexical discovery (migration 094) is explicitly **not** the missing global/source-verified acceptance path.

**Next change decision:** build a governed SOURCE candidate port in the existing retrieval layer that accepts independently resolved `source:read` scopes, current source/artifact SHA pins, and an explicit noncanonical candidate type. Then wire the same candidate port through Search and Context rather than fabricate approved `knowledge_documents` or silently inherit `knowledge:read`. Keep normal retrieval and source passage custody separate until the single typed flow enforces both. The current `SearchHit`/`ContextSection` contracts assume a GUID `documentId` and can be misused if source UUIDs are cast as knowledge document IDs; address that type boundary in the cutover.

### 2026-10-30 global SOURCE discovery cutover (implementation checkpoint)

- Introduced a shared SOURCE artifact integrity module and a single DB-backed SOURCE passage candidate service; it searches `source_projection_units` across explicitly resolved source-readable vaults, restricted to the current active artifact and verified original SHA, Markdown SHA, source/unit hashes and UTF-16 span. No new knowledge document rows are fabricated.
- Added typed `SourcePassageCandidate` contract with `canonicalKnowledge=false`, `candidateOnly=true`, `trustTier=MACHINE_EXTRACTED`, and immutable source/artifact revision identity. Runtime parses this contract before returning results; it remains intentionally disjoint from `SearchHit`/`ContextSection`.
- Added `POST /v1/source-passages/search` with `source:read` and whole-vault scope authorization; and Search-only opt-in `includeSourceCandidates=true` on `SOURCE_BACKED` / `RAW_ONLY`. Search reports separate `sourceCandidateStatus`, count and candidate array; default responses and admission remain unchanged. No claim of improved Writer success follows from candidate discovery alone.
- This work establishes a globally searchable SOURCE candidate path, but **does not yet merge SOURCE candidates into ContextPacket or Writer**. Such a cutover requires a distinct source-backed evidence section, current-revision/permission revalidation on stored packet reads and per-claim proof; do not solve it by casting source IDs as document IDs.
- Evaluation gate: real HTTP with standard ingested originals and active indexes, a gold SOURCE-passage qrel matrix, source candidate Recall@k and final Writer correctness. Neither generic 2-of-N lexical overlap nor source candidate count equals evidence recall. Preserve EN/ES splits and no-permission negative controls.

**2026-10-30 execution checkpoint:** Shared noncanonical SOURCE candidate discovery has been implemented for the independent source-read endpoint and opt-in Search responses. Both source and agent vault restrictions are checked, original artifacts and source-unit spans are verified, and returned candidates remain outside canonical ContextPacket and Writer. API typecheck, 30 focused tests and one additional principal-vault regression passed. Full real HTTP + standard ingestion + native Writer benchmark remains OPEN. Next: source-aware ContextPacket admission, revocation-safe persisted reads, then 12-source E2E retrieval assessment.

### 2026-10-30 Evidence and context noncanonical ContextPacket cutover — local checkpoint

ContextRequest now has explicit `includeSourceCandidates` (default false). Search and Context execute one shared SOURCE candidate discovery operation and retain the independently resolved `source:read` permission and AGENT_PROCESS vault lock. Context creates a strictly typed `SourceDiscovery` containing at most six **byte-free SOURCE references**, with source/artifact revision hashes, unit/body/span hashes and offsets, plus an execution status. These references are included in ContextPacket packet hashing, metadata-token accounting and budget checks. They are not included in `sections`, `citations`, semantic admission or native Writer input. No source body is persisted in the ContextPacket as discovery metadata.

Persisted packet GET and continuation reads use `readableContextSnapshot` to reject absent original opt-in, revoked source rights, stale/mismatched SOURCE revisions, or changed original-span integrity: references are re-checked against the current active source and the same query, and source permission is revalidated again after retrieval. `COMPACT_AGENT_PACKET` with source candidate opt-in is rejected until the compact protocol has a safe first-class SOURCE-reference contract. The independent SOURCE search route now also requires `requirePrincipalAction('source:read')`.

Validated by API typecheck and focused `context-packet`/SOURCE boundary tests. This is Evidence and context **partial**, not an evidence-admission or Writer promotion: full SOURCE passage evidence Reader decision, SOURCE-backed ContextSection type and stored-section reauthorization, standard 12-original ingestion with ACTIVE E5, native Writer atomic claim audit and Recall@k remain outstanding. Do not add a parallel Writer sidecar or label this cutover as improved answer accuracy.

**2026-10-30 Evidence and context validation checkpoint:** The new typed SOURCE discovery references are hashed and token-budgeted in FULL ContextPacket, and verified on persisted packet/continuation reads. Before persistence, SOURCE authorization and original revision integrity are rechecked. COMPACT_AGENT_PACKET explicitly rejects SOURCE opt-in until a safe compact contract exists. API typecheck, workspace lint, 74/74 targeted tests, docs validation, retrieval generality, dependency boundaries (694 modules / 2116 dependencies) and 11 module/import tests passed. These tests do not demonstrate end-to-end Writer success or 12-original benchmark precision. Next: SOURCE evidence admission and governed atomic citation bindings, followed by ordinary ingested-corpus real HTTP evaluation and model/latency measurements. Node25 remains outside the declared Node24 support band.

### 2026-10-31 Evidence and context SOURCE Reader observation cutover

Implemented a bounded, opt-in SOURCE passage Reader step on the _already source:read-authorized and source-hash-verified_ discovery candidates. It reuses the existing QueryConditionedSemanticEvidenceReader and existing query answer-cue classification, validates exact in-passage spans, and requires source-bound typed quantity/year values for corresponding question types. Three source candidates at most enter the Reader, with per-candidate 5-second timeout and fail-closed malformed outputs. Reader output is converted to a stable, byte-free SourceReaderObservation in ContextPacket.sourceDiscovery, attached to the immutable source/artifact identity and included in packet hashing/budget. No raw model reasons, guessed answer values, quoted text, or external source bytes enter the packet through this observation. Reader invocation is enabled only when Context requests SOURCE candidates and the configured verifier is in ENFORCE mode; otherwise every retrieved candidate is explicitly NOT_CONFIGURED. This observation is deliberately NOT evidence admission: admitted=false for every state, no ContextSection/citation or Writer change, and no relaxation of canonical truth/trust/permissions. Next cutover must add governed per-atomic-claim evidence/citation bindings for SOURCE with original revision locking and read-time reauthorization; then normal 12-source ingestion/indexing and E2E native Writer evaluation. No new RAG precision was measured in this slice.

### 2026-10-31 SOURCE custody verification improvement

Prior code re-ran a lexical query and required a previously cited SOURCE unit to remain in the top 24. That coupling meant unrelated reranking could invalidate unchanged original evidence. Replaced it with current-artifact exact lookup by space/vault/source SHA, artifact/Markdown SHA, unit/body/span SHA and UTF16 offsets. SOURCE markdown and unit-span bytes are rehashed; independent source:read access is checked both before and after. Revoked or changed origins fail closed, but ranking changes cannot revoke a still-valid original reference. Writer reviewed-custody explicitly rejects packets containing unadmitted SOURCE discovery references. SOURCE Reader observations may run in ENFORCE or LAYERED mode, but they never set admitted=true or change canonical citations. This is not a measured end-to-end Recall improvement.

### 2026-10-31 SOURCE discovery/Evidence and context source discovery and Reader integration improvements

Search and Context now pass the already validated, permission-scoped and persisted query-assistance variants from the existing canonical retrieval into the _same_ authorized SOURCE candidate service; no second query-transform provider call or unaudited translation prompt. SOURCE lexical pair matching now excludes common EN/ES question words before building bounded 2-of-N terms. If it produces fewer than the authorized candidate budget, a GIN-backed, bounded distinctive-token OR fallback adds candidate-only original passages, permitting partial cross-language overlap such as product names and identifiers without claiming factual entailment. Query variants are limited to the same retrieval execution, candidate pool to 24, source:read and SHA/original span guards unchanged. The independent SOURCE search endpoint supports the same safe single-anchor fallback. All discovery remains explicitly opt-in and does not change canonical hits, ContextPacket support status or Writer citations.

Reader calls across the first three SOURCE candidates now use the existing Reader batch/timeout implementation rather than up to three serial 5-second deadlines. The existing batch contract validates source spans per candidate, fails closed, and preserves only completed source-validated reads on timeout. It never grants admission. These are actual product code changes, NOT an end-to-end score. A development-only, no-database lexical proxy on the twelve original raw files (950-character sliding windows, top 20 chunks, source-family labels, and no model/ACL/Reader/Writer) suggested that sparse-token fallback merits this controlled cutover; that proxy MUST NOT be reported as AKP production passage Recall or compared to previous 15/120 Writer success. Full ordinary ingestion/active E5 and HTTP native Writer remain open and are required to determine actual recall, precision, and resolution.

**2026-10-31 integration outcome:** The independent POST /v1/source-passages/search endpoint now calls the identical
unAuthorizedSourceDiscovery service as Search/Context, while its preflight still rejects partially unauthorized explicit vault scopes. Original-query and previously persisted assisted variants are deduplicated, bounded to four and run under independent source:read. A content-token 2-of-N query is attempted first; bounded distinctive-token fallback is candidate-only when it does not fill the pool. SOURCE state is now revalidated by exact live identity rather than top-24 rank; Writer reviewed-custody rejects packets containing unadmitted SOURCE refs. The SOURCE Reader batches at most three calls under one deadline. This implements retrieval consolidation and correctness but **does not** establish a new production recall, cited-answer accuracy, or 120-case resolution score. Normal 12-original ingestion, ACTIVE E5 source indexing, audited source-claim admission and native Writer E2E remain incomplete. Source-vector indexing is not implemented by this change; query assistance helps only when an existing query transformer is configured.

### 2026-10-31 SOURCE-to-native-Writer shadow integration

Implemented separate explicit opt-in AKP_S2_SOURCE_DISCOVERY_SHADOW_ENABLED=true with POST /v1/s2/source-discovery/generate-audit, registered only when the existing evaluation-only atomic Writer and raw ObjectStore are available. It shares the same pinned Writer provider as reviewed custody; no new model transport. Requires original HUMAN ContextPacket owner, independently resolved eval:run and source:read, an unexpired packet with opt-in SOURCE references, and current source artifact/unit integrity. Each of up to four selected source units is read from actual immutable original object bytes with verified SHA and exact unique literal UTF-16 text span. Non-literal transformed projections, ambiguous duplicate text, revoked identities and missing raw objects abstain. The existing atomic frozen Writer request and observer enforce original citations and exhaustive per-statement coverage. After inference, full packet identity, source authorization, and original object bytes are rechecked. The existing query-conditioned SOURCE Reader evaluates each generated statement separately; all are candidate observations with admitted=false and no independent truth authority. HTTP exposes only stable hashes, counters, latency and claim observation codes, not source bytes, model text or generated answer. This is a safe _candidate Writer round trip_ for literal text SOURCE, never production answer authority.

Remaining: raw-span adapters for transformed HTML/PDF/RST where extracted bodies do not literally match the source, independently verified claim gold, a governed production admission gate, standard 12-original ingestion with ACTIVE E5, and real HTTP Writer benchmark. Existing 15/120 and 88% results are not superseded. Local Node25 remains outside supported Node24.

### 2026-10-31 S2 offline handoff integration and paired retrieval diagnostic

Integrated strict whitespace-only original-span verification into the existing evaluation-only SOURCE native Writer. The locator accepts a unique exact span or a unique whitespace-run-equivalent span, verifies UTF-16 and Unicode boundaries, and uses the **raw original's exact bytes and offsets** for the frozen Writer request. Punctuation, case, lexical substitutions, duplicate ambiguous passages and converted HTML/PDF/RST contents still fail closed. The existing SHA, vault permissions, packet-revocation and post-inference source checks remain authoritative. All Reader/Writer observations remain not admitted and cannot become production citations by this change.

The offline original-file proxy now has a paired EN/ES analysis tool: scripts/s2_paired_recall_report.py. On the frozen 120 owner-proposed answerable questions, 90%-quote-coverage at top 20 changed EN 57/60 to 58/60 (+1; 0 paired losses), ES 21/60 to 46/60 (+25; 0 paired losses), global 78/120 to 104/120 (+26; 0 paired losses). This is **NOT** AKP HTTP Recall@20 and **NOT** independently verified answer precision. The proxy deliberately excludes source projection units, PostgreSQL ranking, E5, authorization, Reader, native Writer and normal ingestion; the source fragments are owner-proposed locators. Read the per-case comparison at reports/local/s2-paired-recall-comparison-20261031.json (ignored local output). Do not substitute those percentages for the previous real Writer resolution 15/120.

Remaining critical work: E5-enabled original-source indexing in a disposable environment; canonical candidate and original passage retrieval measurement at k=1/5/10/20 by English/Spanish; independent atomic claim/citation gold; governed, revocation-safe source claim admission; finally complete HTTP/native Writer resolution benchmark.

### 2026-10-31 first authenticated 12-original HTTP and native Writer evaluation

The complete, source-backed first run is recorded in [s2-http-originals-evaluation.md](./s2-http-originals-evaluation.md). It used an isolated Docker Compose PostgreSQL/MinIO/extractor environment, all 94 migrations, the actual normal ingest API and Worker, and 12 SHA-verified originals yielding 4,502 verified SOURCE units; all jobs reached REVIEW_REQUIRED after correcting a disposable managed Git repository path. The real SOURCE HTTP retrieval of 120 owner-proposed positive questions produced 113/120 family@20 and **54/120 ≥90%-coverage of proposed original quotes@20** (EN 31/60, ES 23/60). The integrated Search opt-in produced 112/120 family@20 and 53/120 original quote coverage@20, with 119/120 HTTP requests completing and one English Pandas timeout counted as a failure. Neither figure is semantic answer precision; no E5 generations were active.

A local Qwen 2.5 7B native Writer sample across 12 source families (6 EN, 6 ES) produced three structurally valid affirmative outputs awaiting independent evaluation, six abstentions, one structural citation/statement rejection, and two original custody rejections. All final admissions remain false, and **zero outputs have independently certified factual correctness**. This exposed and resolved a startup-flag conflict in the evaluation-only SOURCE Writer without enabling production source admission. SOURCE passages remain noncanonical. Owner-proposed quoted spans are not independently adjudicated gold. The 15/120 prior resolution baseline remains unchanged pending a full source-indexed E5 plus independent Writer gold evaluation.

Reproducibility scripts: `scripts/s2-http-source-recall.py`, `scripts/s2-http-source-writer-audit.py`, `scripts/test_s2_http_source_recall.py`. All data and bearer credentials are deliberately excluded from Git under `reports/local/`. The following implementation priorities are active: cross-unit and RST/HTML original provenance, E5 SOURCE indexing in authorized retrieval, atomic claim-level independent verification, full EN/ES repeat of native Writer. Avoid new alternate heuristics without comparing against this report.

### 2026-10-31 SOURCE discovery: one integrated, revision-bound SOURCE E5 retrieval channel

Implemented the actual optional E5 pipeline over the **same** full-source projection written by normal ingest: migration 095 persists model-profile-bound vectors for `source_projection_units`; the existing Worker `NORMALIZING` stage invokes `indexSourceProjectionE5` under `AKP_SOURCE_VECTOR_ENABLED=true` and the existing local E5 adapter. A local-only operator backfill invokes **that same indexing function** for sources already at REVIEW_REQUIRED. No new documents, sidecar answer engine, canonical citations, trust defaults, or Writer are created. Query embeddings use the same exact profile hash as persisted passages. The single authorized `runAuthorizedSourceDiscovery` combines lexical ranking with semantic rank through `mergeSourcePassageVariantPools`, keeping the original lexical order when E5 is off/unavailable. E5 runs only if ALL active sources in the authorized vault scope have complete, hash-matching E5 generations; partial corpus vectors never dominate unrelated queries. All candidate revalidation, source:read, immutable revision and original-custody gates are unchanged. Local disposable test completed 12/12 source artifacts and 4,502/4,502 embeddings; Rust reindex was idempotent. Dedicated notes and configuration: [s2-source-e5-integrated-flow.md](./s2-source-e5-integrated-flow.md). A paired 120-case HTTP comparison remains necessary before asserting improved candidate coverage, plus independent Writer-claim gold before new answer-quality claims. Node 25 is unsupported by project CI and Node24 verification remains.

### 2026-10-31 integrated SOURCE E5 → ContextPacket → native Writer evaluation

**Actual paired HTTP SOURCE improvement:** frozen 12 originals / 4,502 verified units / 120 answerable owner-proposed cases: lexical 54/120 mapped ≥90% proposed-quote coverage@20 to E5 hybrid 66/120 (EN 31→36, ES 23→30; 13 per-case gains, 1 loss). Top-5 43→59 (18 gains, 2 losses), family@20 113→119. E5 p50/p95 cost rose from 527/1769 ms to 1623/3649 ms. This measures only SOURCE candidate quotation-location coverage, **not** final answer correctness. Model is shared, code SHA and source trust unchanged. See [s2-source-e5-integrated-flow.md](./s2-source-e5-integrated-flow.md) for all numbers and current source-to-Writer flow.

**Native Writer follow-through:** Same 12 case sample and native Qwen 2.5 7B. The one-reference ContextPacket delivered 3 structurally valid affirmative candidates, 6 abstentions, 1 malformed citation/coverage output and 2 source custody holds. Integrating up to 4 authorized references and skipping _only individually unlocatable transformed RST/HTML original spans_ while still rejecting missing/corrupted/revoked sources led to 6 structurally valid affirmative candidates, 2 abstentions, 3 structural output rejections and 1 origin hold. All remained unadmitted. This gain combines expanded ContextPacket refs and origin mapping repair, and **cannot be credited to E5**. The lexical+4 controlled run remains incomplete due blocked local restart; avoid causal claims until paired rerun. Unit tests include valid+unmappable same packet, missing original fails all, expired packet fails closed, no private source text returned.

**Next combined implementation priorities:** finish paired lexical4/E5-4 Writer run with the same code and model; add original-bound multi-unit evidence windows and safe provenance for RST/HTML; independent reviewer adjudication of atomic claims and answer support; only then repeat end-to-end positive/negative resolution and move any governed SOURCE claim into release admission. Do NOT create alternate RAG or Writer engines; re-use existing Worker SOURCE projection, authorized SourceDiscovery, ContextPacket, native atomic Writer and Reader validation.

### 2026-10-31 completed paired Writer controls and guarded original windows

**Completed previously blocked control:** lexical+four references yielded 3/12 structurally valid affirmative, 5 abstentions, 4 output-withheld, 0 raw-custody withheld; E5+four yielded 6/12 structurally valid, 2 abstentions, 3 output-withheld, 1 raw-custody withheld. This is a fixed-corpus authenticated ContextPacket→native Writer diagnostic, not correctness adjudication. All claims remain nonadmitted. E5+four plus evaluation-only bounded ORIGINAL windows yielded 9/12 structurally valid affirmative, 0 abstentions, 2 output-withheld, 1 raw-custody withheld. One Pandas case **regressed** versus E5+four. Window merely copies up to 320 UTF-16 units on each side of an already _uniquely verified_ original span; it never repairs an unlocatable RST/HTML transformation by guessing, and it never changes production defaults. 13 focal original span/Writer tests pass, including UTF-16 boundary, forged-anchor rejection, private-response nonleak and post-inference raw revalidation. The existing cached local multilingual QA Reader returned INSUFFICIENT on a simple English/Spanish Rust tool query; it is not an adjudicated semantic release gate. See [s2-source-e5-integrated-flow.md](./s2-source-e5-integrated-flow.md) for all paired statuses and local ignored JSONL artifacts.

**Priority after this slice:** capture candidate claim text securely through an _already established authorized private review channel_ for independent evaluator adjudication. Do not expose originals or raw answer text over HTTP; do not count structural status as accuracy. Then test answerability on the full frozen positive and negative sets using the same integrated retrieval→ContextPacket→Writer→claim audit path. Profile Node 24 support, E5 latency, ranking regressions and original RST/HTML provenance without new shadow engines.

### 2026-10-31 source Writer private-review handoff

Reused the existing governed native Writer `S2PrivateShadowReviewSample` and `S2PrivateShadowReviewSink` for SOURCE-backed native Writer; injectable, opt-in only under `AKP_S2_SOURCE_PRIVATE_REVIEW_CAPTURE_ENABLED=true`, and capture happens **only after** current human actor permissions, packet provenance, raw-object checksum and post-inference revalidation. No new engine, HTTP answer-text response or production admission. The sink receives exact original/answer/citation data with all reviewer verdict fields explicitly empty; on sink failure the request withholds its diagnostic. Missing required sink fails at boot. Review sink tests pass using synthetic originals. Next: use the approved local-only sink to build inspectable blind-review cases, then independently adjudicate support/abstention and report real answer precision, including negative cases.

### 2026-10-31 integrated private blind review plus first negative cases

The same original-bound SourceDiscovery→ContextPacket→native Writer route now has an opt-in, in-process PRIVATE review sink reusing the existing governed Writer sample schema. Live authenticated local capture of the positive twelve generated nine reviewable affirmative samples, 34 original cited passages and nine claims; only six are literal substrings, which is **not** correctness. Nonblind spot checks found unrelated Kubernetes and Django answers and an overclaimed Redis answer, despite structural validity. Reusable private auditor checks SHA/UTF-16 and constructs a blinded CSV **without expected owner answer or prefilled verdict**. The very same evaluator processed 12 owner-proposed negative questions: five actual Writer abstentions, seven raw-original custody holds and zero affirmative responses. Mixed local queue has fourteen rows (nine claims, five abstentions), all 45 original passages reverified; no human gold or production admission. Seven Python tests pass. Read [s2-source-e5-integrated-flow.md](./s2-source-e5-integrated-flow.md). All originals, bearer tokens, raw generations and reviewer workbooks remain only in ignored `reports/local/`.

**Active next work:** independent reviewer assessment of the 14 blind rows, original-anchored RST/HTML mapping for seven negative custody holds (never omit hash/ACL), verified requested-answer-slot coverage to reject off-topic but structurally valid outputs, and re-run full 120 positive + 120 negative with the SAME integrated pipeline. Reader QA calibration and Node24 CI still pending. Do not report 9 correct answers or 12 correct negative abstentions.

### SOURCE Reader/Writer original-window parity and post-Reader authorization revalidation

Completed the previously failing SOURCE Reader/Writer parity and Reader-time freshness regression tests. SOURCE Reader proposals can now consume a verified raw-original window exactly equal to what the native Writer used, with distinct SHA/UTF-16 `evidenceFrame` metadata separate from immutable SOURCE unit IDs. The existing `observeSourcePassageEvidence` and current `QueryConditionedSemanticEvidenceReader` are reused, not replaced. Invalid original bytes, changed unit identity, forged offsets or mismatched raw digest are rejected _before_ model inference. The SOURCE native Writer's shared post-inference revalidation is invoked again after Reader evaluation, before private review capture; a revocation or raw corruption during Reader inference produces HTTP 409 and no private answer capture. Positive Reader proposals remain `admitted=false`, `independentClaimAuthority=false` and `productionAdmission=false`; no automatic approval or semantic gold is introduced. Contracts and portable packet schema updated and formatted. Additional tests verify exact same original frame, supported original offsets without admission, permission revocation and original corruption during Reader. Specific evidence: [s2-source-e5-integrated-flow.md](./s2-source-e5-integrated-flow.md). S2 remains OPEN; full 120 positive + 120 negative independent question/claim correctness, holdout, RST/HTML provenance, Node 24 exact-SHA CI and promotion decision are still pending.

### Original-anchor recovery gate and matched positive/negative HTTP runs

Added `locateOriginalSourceSpanFromAnchors` to the existing raw-original verification boundary and reused it in the SOURCE Reader's raw-window validation. It is invoked by the native Writer **only with** `AKP_S2_SOURCE_ANCHOR_BRIDGE_ENABLED=true`; production and normal evaluation default remains fail-closed. The fallback needs two unique, ordered, long literal raw-original anchors and returns ONLY a bounded exact raw-original span. Three synthetic provenance tests (plus a real Fastify route test with opt-in and one with opt-out) cover safe use and rejection of reversed, repeated, singleton or distant anchors. No SOURCE trust elevation or alternate writer/search pipeline.

Replayed **24 authenticated** frozen original-family cases with E5, four ContextPacket refs and the same Qwen Writer: positive structurally valid 9→10 (Pandas ES recovered by one original-anchored passage; Celery ES also uses one), positive output rejection 2→1, one positive original custody hold unchanged. Negative: five Writer abstentions, seven custody holds and zero affirmative outputs **in both arms**. This supports one additional structurally reviewable positive case, **not** independent answer correctness; negatives remain mostly blocked before model inference. The comparative JSON stays exclusively under ignored `reports/local/`. See [s2-source-e5-integrated-flow.md](./s2-source-e5-integrated-flow.md).

**Next gate:** secure independent answer/citation adjudication of the new Pandas case plus the earlier blinded fourteen, then full same-route 120/120 replay, source-window mapping/ranking analysis for unrecoverable originals, and Node 24 CI. Do not count structural validity as correct answers, do not enable default bridge/Reader/Writer admission, and do not publish raw originals, API tokens, or the blind review queue.

### Additional single-case private reviewer handoff

The Pandas ES case newly made structurally affirmative by the two-anchor raw-original bridge has been captured independently of the previous 14-case review queue. Four raw-original SOURCE excerpts and one generated claim passed SHA/UTF-16 custody audit, but independent gold remains empty. Review `reports/local/s2-source-pandas-anchor-source-only-review.csv` **before** `reports/local/s2-source-pandas-anchor-claim-review.csv`. Preliminary source inspection observes the requested `RangeIndex` in an RST-wrapped citation, but that is not verified independent correctness. The private source/claim files remain ignored; production trust and feature defaults remain unchanged.

### Verified raw HTML support and replay discipline

The SOURCE original custody boundary now recognizes `text/html` raw source **only under** `AKP_S2_SOURCE_HTML_ORIGINAL_ENABLED=true` in the existing evaluation-only native Writer. Raw bytes remain hash verified, UTF-8 decoded to inert text, provenance anchored, ACL rechecked and never admitted to canonical knowledge. This fixes one proven media eligibility defect: the Go spec original (1,535 projected units) could not pass the previous Markdown/plain-only check. The same 12-positive E5/four-reference run improved from 10 to **11 structurally affirmative candidate responses**, with the Go ES hold resolved; no newly confirmed correct answer. Earlier 12-negative run contained five Writer abstentions and seven custody holds. HTML-enabled negative trial yielded nine actual abstentions, one custody hold and two transient 503 responses under concurrent Node24 validation; retry these two with no concurrent build before any full negative comparison. None of these counts represents independent semantic correctness.

Discarded a tested six-reference/keep-four proposal because it did not improve the frozen 12+12 outcomes; its runtime Writer changes were restored to the existing four-ref limit. Updated the existing HTTP evaluator with deterministic `--selection ALL --offset N --max-cases 24` and `--family` to enable single-route **120 positive + 120 negative** replay without new engines or sample-selection bias. Synthetic selection tests and the real frozen manifest confirm 120 unique questions in each cohort, 60 EN/60 ES, all 12 families, and balanced first24. Results stay private under ignored `reports/local/`. See [s2-source-e5-integrated-flow.md](./s2-source-e5-integrated-flow.md). Keep Node24 exact-SHA tests, independent Go claim review and full-corpus runs open until actually verified.

### Full local Node24 closure, negative clean-load retries and private Go review

Node v24.20.0 (existing locally cached executable, not installed systemwide) successfully ran `pnpm check` (37/37 jobs, API 240 tests, retrieval 733) and `pnpm build` including web. Format, OpenAPI, docs, generality and secrets passed. Repository hygiene initially reported a stale generated classification after new Python tests; `pnpm hygiene:write` followed by `pnpm hygiene:validate` passed; the updated tracked `reports/repository-file-classification.json` is part of this increment. CI for draft PR #38 remains the remote base SHA and has NOT validated local commits.

Two negative HTTP 503s (Pandas ES and scikit-learn EN under concurrent Node24 build) were successfully rerun without compilation: **both actual Writer abstentions**. Thus the HTML-opt-in 12-negative sample has 11 actual abstentions + 1 immutable SOURCE custody hold (Celery ES), 0 affirmative; no 503 remains after explicitly documented retry, but these owner-proposed negative labels are not independently reviewed. Go ES HTML positive has one atomic answer and four original citations now in independent private blind-review files, SHA/UTF16-custody verified and with zero completed reviewer verdicts: `reports/local/s2-source-go-html-source-only-review.csv` then `reports/local/s2-source-go-html-claim-review.csv`. Never check in these sources or answer text.

Still open: independent blind faithfulness and abstention adjudication (including Go), full `--selection ALL` 120-positive/120-negative actual HTTP Writer runs, unresolved Celery negative original-custody failure, and full authenticated integration gates requiring isolated infrastructure. Do not enable experimental HTML/anchor/E5/Writer flags in production, do not claim structural acceptance means correctness, do not merge PR #38.

### Native Writer exact-citation diagnostics and rejected 512-source-padding experiment

Controlled same-24-question local model replay under the **existing** E5/ContextPacket/Reader/Writer chain showed that 512 UTF-16 neighboring original units/side caused **2 positive structural regressions** (Pandas ES and NumPy EN) vs unchanged 320, while all 12 owner-proposed negatives abstained under both arms. Positive reviewable outcomes 11/12 → 9/12; increased original proposed-quote inclusion in a separate 91-capture offline proxy (63→69) did **not** correspond to better answer outputs. **Rejected 512**, reverted all temporary runtime changes and avoided a second RAG selector. Frozen private A/B JSON and compare script remain ignored in `reports/local/`.

The existing native atomic Writer observer now distinguishes `CLAIM_SHAPE_INVALID`, `CLAIM_CITATION_UNAUTHORIZED` and `CLAIM_TEXT_GAP_OR_MISMATCH` rather than the old conflated `CLAIM_GAP_OR_UNAUTHORIZED_CITATION` (historical 120-case count was 20). The same unsafe outputs are still rejected and no raw answer/citation text is returned by HTTP. This increment improves failure attribution for future same-pipeline full-corpus evaluations; it is not a semantic accuracy measurement. See [s2-source-e5-integrated-flow.md](./s2-source-e5-integrated-flow.md). Independent blind review and new measured 120+120 verdicts remain open.

### Complete same-route 240-case reason-split replay, 2026-11-01

At local `1c87420c` the existing authenticated E5 SOURCE/ContextPacket/native Writer pipeline completed 120 owner-proposed positive and 120 owner-proposed negative questions, **240 HTTP 200/model-invoked**. The new `scripts/s2_writer_cohort_compare.py` validates exact frozen ZIP SHA-256 and case identity across all ten 24-case private reports. Against the earlier frozen full cohort: positive structural candidates **77→85** (EN 43→49, ES 34→36), holds **25→21**, abstentions **14→14**, unavailable **4→0**; all **120 negative** questions still abstained. Transitions: three previously unavailable became candidates, one unavailable became held, and five previously held became candidates. These are independently verifiable _structural_ metrics, not independent answer correctness. The 21 present holds divide into **16 claim-text mismatch, 3 incomplete answer coverage, 2 hidden-claim abstentions**. Historical 20 combined-reason cases now show 15 claim-text mismatches and five candidates, but they were regenerated, **not raw-response byte replays**. No semantic gold or newly reviewed claim text was produced. See [s2-source-e5-integrated-flow.md](./s2-source-e5-integrated-flow.md) for private artifact paths, provenance limitations and next diagnostic gate. Keep S2, issue #125 and PR #38 open; no default flags, Writer authority or production admission changed.
