# AKP core-product redesign — evidence-led reduction roadmap

- **Date:** 2026-10-08, last updated 2026-12-21
- **Status:** delivered. Workstreams W1–W7 and stages S0–S5 are closed; only the owner's walk-through of the Web console and the owner's approval (S5.10) remain before PR #38 merges.
- **Authority:** [ADR 0004](../adr/0004-core-product-scope-and-simplification.md) (proposed); [repository standards](repository-standards.md).
- **Goal:** a maintainable shared knowledge/context workspace for software development teams and coding agents, not a generic graph demo or a document chatbot.

## Current state

Every workstream of the [closure plan](#closure-plan-for-pr-38-2026-12-01) is closed, and every item of the [execution specification](core-redesign-execution-spec.md) except S5.10 is ticked with evidence. What remains is the owner's walk-through of the console ([recorrido guiado de la Web](../guides/web-walkthrough-es.md)) and the owner's approval to merge into `develop`. Runs against hosted providers with a real key are optional by owner decision; hosted-model evaluations were run by an agent subagent standing in for the hosted model, and the product status says so wherever such a result is cited.

The sections below keep the plan as it was written and refined during delivery. Checkboxes left open in the October slices were carried into the execution specification, where each is ticked with its evidence.

## Product outcome and comparison baseline

**Primary workflow:** A developer or agent starts from an authorized ticket/goal, bootstraps current shared knowledge and relevant repository/PR context, claims a bounded work scope, retrieves cited context without loading the whole vault, makes/verifies changes, hands off resumable state, and promotes durable findings through reviewed Git publication. Other agents then see current approved context without copying chat histories.

**Simple baseline:** an Obsidian/Markdown vault and repository docs with manual search, plus an issue tracker and a fresh agent prompt. AKP earns complexity only by demonstrating a faster, more accurate, fresher and safer end-to-end workflow over that baseline.

Core acceptance measures **must not collapse into one “RAG accuracy” number**:

| Outcome                  | Measurement                                                                                                                 | Evidence required                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Correct task context     | Evidence answer precision, recall of answer-bearing spans, abstention/FAR, citations to current authorized revision         | frozen independent queries, negative cases, source-stratified grading |
| Agent cooperation        | Successfully resume another agent's handoff, overlapping-claim rejection, persisted blockers/findings, permission isolation | API/MCP integration tests and multi-agent workflow exercise           |
| Current documentation    | Approval-to-retrievable-revision time, orphan/expired knowledge, invalidation on source changes                             | publication/outbox + source revision tests                            |
| Reduced repeated context | Actual input tokens, exact model tokenizer, cost/latency, answer/citation coverage compared with raw vault and full packets | paired same-agent same-task A/B                                       |
| External work references | Correct ticket/PR identity, freshness/permission fidelity, deletion/revocation behavior                                     | provider sandbox/account evidence or explicit simulated-only label    |
| Source fidelity          | Page/table/row/heading preservation, locator replay, incomplete extraction rate                                             | format-diverse real/synthetic fixtures, OCR where required            |
| Cost and operations      | Total CPU/GPU/RAM, p95 end-to-end, deployment/recovery steps, model/provider licenses                                       | reproducible operator profile and SBOM/license audit                  |

Previously measured F3 evidence precision **AI 51/72 = 70.83%** (Wilson simple lower 59.49%, not a design-correct interval). Technical 52/90 gold-unit admission is a different endpoint; neither satisfies an end-to-end user-workflow KPI. These figures describe **frozen baseline a4dbdfff**, not the newly added optional PR improvements.

## Supported core / optional / unproven inventory

| Slice                                                                              | Status based on repository/source inspection                                                                              | Target                                                                  |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Managed Git knowledge, human review, publication/rollback                          | Implemented; tests and documented causal outbox path                                                                      | **KEEP CORE**, verify deployment and doc freshness                      |
| Team Context session, scoped agent principals, claims/fencing, structured handoffs | Implemented and exercised by tests; live multi-team benefit not measured                                                  | **KEEP CORE**, make first-party journey the main UX                     |
| API/Web/MCP and compact ContextPacket                                              | Implemented; token estimate fallback is approximate `char/4`                                                              | **KEEP CORE**, measure actual token savings with stable answer coverage |
| Permission-scoped exact/lexical/vector retrieval                                   | Implemented; vector is optional, default off in example                                                                   | **KEEP CORE**, validate active deployment profile                       |
| Document Artifact -> faithful Markdown, OCR provider routing                       | Implemented, optional heavyweight providers; historical incomplete Docling page detected                                  | **KEEP CORE**, verify same faithful source path with compiler ON/OFF    |
| Generative knowledge compiler                                                      | Implemented and review-gated, config may disable                                                                          | **OPTIONAL** proposal enrichment, never substitute immutable extraction |
| Graphify CODE graph                                                                | Integrated and version-pinned, separate from document RAG                                                                 | **KEEP CONDITIONAL** for code-impact flow                               |
| Community/PPR/GLOBAL/DRIFT, temporal/federation/many specialized graph paths       | Interfaces, tests, and some benchmarks exist; everyday task lift not demonstrated                                         | **NOT DEFAULT**; preserve only where demonstrated, retire independently |
| Marker/Chunkr adapters                                                             | Retired 2026-12-12 (owner decision): adapters, extras, registry options, Chunkr webhook and provider-task journal removed | **RETIRED**; Docling stays the structured provider                      |
| Alternative QA/NLI, translation, LAYERED new policies                              | Experimental/shadow/opt-in; translation F6 rejected                                                                       | **NOT DEFAULT**, isolate from core until independent evidence           |
| Jira/Linear adapters                                                               | Read-only simulated CI; real provider account/sandbox validation pending                                                  | **CONDITIONAL** read-only, show status, no implied write-back           |
| GraphRAG, Graphiti, LlamaIndex, Haystack comparator references                     | Not direct active dependencies                                                                                            | **DO NOT INSTALL** simply to increase dependency count                  |

## Non-negotiable invariants

1. A source's immutable SHA and locators survive extraction, source Markdown, retrieval and citation.
2. Derived summaries/graph edges and work notes do not become approved knowledge without deliberate review.
3. Team sessions pin source/profile/policy/index revisions; agents cannot bypass scope by traversing graphs or external integrations.
4. Concurrent agent work uses database-backed lease/fencing, not prompt agreements.
5. External tickets/PRs/builds remain provider-owned; AKP caches scoped references and records freshness.
6. Failures must be visible; an unavailable OCR or LLM never fabricates success.
7. No unbounded data, token or provider fan-out; speed savings cannot be purchased by silent answer omission.
8. Replacement removes old implementations/config/test paths after a documented migration, rather than supporting them indefinitely.

## Implementation slices (one behavior change at a time)

### S0 — Architecture boundaries and product scope (FIRST COMMIT)

- [x] Reconstruct primary user journeys from first-party project docs; ADR 0004 and this roadmap.
- [x] Define module ownership/naming/cutover guidance.
- [x] Make package manifest dependency graph and pure-module dependency boundaries executable; enforce in `pnpm boundaries` with failure tests.
- [x] Confirm CI on exact pushed SHA `6b54e2b38d6e117c4a7751d3fdde193ce52d5309`.
- [x] Inventory source-level deep imports, large cross-domain files and exported symbols with no visible consumers; classify without automatic deletion. See [S0 architecture inventory](s0-architecture-inventory.md) and the reproducible report script.
- [x] Publish [the multi-agent execution specification](core-redesign-execution-spec.md), with stage-level acceptance, migrations, tests and handoffs.
- **Verified CI evidence (2026-10-08):** On exact SHA `6b54e2b38d6e117c4a7751d3fdde193ce52d5309`, GitHub Actions `ci` run `37869858647` concluded `success`; its `typescript` job passed `pnpm check`, formatting, docs validation, hygiene, build and integration. All triggered required workflows concluded `success`; opt-in skipped workflows do not count as executed validations. This records S0 implementation evidence, not S1 source fidelity or retrieval precision. Any later SHA needs fresh same-SHA validation.
- **Done when:** the boundary and import-surface gates pass on the exact final CI SHA, the source inventory is repeatable and no production defaults changed.

### S1 — One reliable source-to-context path

- [x] Verify source import and generated compiler paths persist/retrieve the same intact source projection; source Markdown **cannot** depend on LLM availability.
- [x] Define single typed SourceArtifact → SourceMarkdown → KnowledgeUnit mapping with source hash, page/table/row/span locators. Audit publication/approval transitions and avoid writing machine extracts as approved claims.
- [x] Fix proven omissions and delete superseded duplicate paths in the same commit. Use append-only schema migration and one-time backfill if persisted source contract changes.
- [x] Integrate real PDF/MD/DOCX/scanned fixture tests: page/table preservation, corrupt PDF, unconfigured OCR, source revision changes.
- **Done when:** no source facts lost silently, no duplicate source authority and both compiler modes have equivalent source completeness.

### S1.1–S1.10 implementation audit (2026-10-11)

This implementation and coverage audit is now supported by a **bounded S1 acceptance baseline**, not a claim of universal document fidelity. On exact code SHA `12749df7a0708dbb278fbc6cc6b24efcd2dbc322`, all five CI jobs and all 14 required workflows concluded `success`, including the real Docling/Tesseract OCR end-to-end job, PostgreSQL/MinIO/API source-revision and compiler-mode tests, and same-SHA release assurance. The previous SHA `6756b9c99bb7428c9330376ff7eb40189ebc34c9` remains historical evidence only. A documentation-only sign-off SHA needs its own required workflow completion before the final PR checkpoint is marked accepted.

- **S1.1 (trace):** source ID, raw digest, MinIO key, structured artifact, human review and source read paths are recorded in the source-to-context trace and integration tests.
- **S1.2 (compiler independence):** the single verified faithful Markdown projection precedes the optional compiler. Two isolated real raw-file ingests prove OFF versus loopback-mocked ON equivalence; this does not measure semantic generation quality.
- **S1.3 (typed source):** source artifact identity, extractor/configuration and structural digest, persisted Markdown hash, locator replay and separate `source_projection_units` are implemented. Neither machine extracts nor these units are approved Git knowledge.
- **S1.4 (explicit failures):** OCR-required routing fails when unavailable; partially blank PDFs record page-specific warnings, while wholly empty Markdown/DOCX/PDF results now fail with `DOCUMENT_EXTRACTION_EMPTY` before persistence. Corrupt stored structured digests also fail closed. The active deterministic text path now labels invalid UTF-8 replacement as lossy machine extraction rather than `EXACT_TEXT`. General OCR accuracy and all degraded page layouts remain unmeasured.
- **S1.5 (tables and order):** deterministic DOCX now preserves interleaved paragraph/table order, respects only explicitly marked native headers, and keeps all data rows in headerless tables. Merged Word cells warn `DOCX_TABLE_1_MERGED_CELL_UNCERTAIN` and downgrade from `EXACT_TEXT`, rather than misrepresenting the reconstructed grid as exact; ragged Markdown rows retain all cells. The shared renderer preserves neutral headerless columns and keeps locator comments out of claim text. Representative tests are not a general-purpose document-quality guarantee.
- **S1.6 (passages):** revision-scoped source units preserve exact UTF-16 character spans and SHA, including content past the operator preview. `source:read`, wrong-source and stale-revision denials have PostgreSQL/API coverage.
- **S1.7 (revisions):** a new source is `STAGED` until its original SHA, structured artifact, complete Markdown, indexed passages and machine evidence persist in one lease-fenced transaction. A valid changed-byte revision at the same scoped URI makes the prior source `SUPERSEDED`; the source reads fence the latest artifact generation, and directly source-cited approved knowledge becomes `STALE_BLOCKED` (not eligible for retrieval) without rewriting Git; derived context packets are invalidated both for the changed vault and for federated scopes containing that vault. A URI-scoped advisory lock and submitted-job order protect against stale completion. A real API/worker/PostgreSQL/MinIO E2E checks changed hash, old read/unit denials, current indexed evidence and stale-review approval 409. Wider concurrent scheduling and all damaged-provider scenarios remain unmeasured.
- **S1.8 (migration/removal):** migrations 091/092 and guarded one-artifact backfill are tested, including corrupt/refused/idempotent cases. After full in-repository caller inventory, six unconsumed flattened parser modules, their initializer and lone obsolete test were removed; the actual adapter has replacement tests. API compatibility `Artifact` remains intentionally. The tracked hygiene classification was deterministically regenerated from 933 to 925 actual Git files without weakening its strict validator. Same-SHA release CI is required.
- **S1.9 (fixture diversity):** controlled fixtures include plain/ragged MD, DOCX with interleaved/headerless/merged tables, a real two-page digital PDF plus blank third page and corrupt PDF, a real raster OCR scan, wholly empty MD/DOCX/PDF, embedded code, long text beyond preview, a wrong supplied title, and intentional Docling `PARTIAL_SUCCESS` / local-model `NO_MATERIAL`. The deterministic extractor now emits semantic version `0.3.1` without changing provider defaults. General degraded-media accuracy is not inferred from representative fixtures.
- **S1.10 (ON/OFF):** persisted-stage and real ingest parity tests verify Markdown bytes/hash and locators with a mocked loopback model; no claim that the mock proves generation quality.

**S1 exit gate — accepted on code baseline `12749df7`, documentation SHA pending:** all S1.1–S1.10 items below have executable, bounded proof. Same-SHA CI run [38205611881](https://github.com/David-std/Architecture-Knowledge-Platform/actions/runs/38205611881) passed all five jobs; [release assurance 38205611875](https://github.com/David-std/Architecture-Knowledge-Platform/actions/runs/38205611875) passed and all 14 required workflow conclusions are successful. Python: 64 passed (4 deselected); API integration: 150 passed (2 skipped), with the actual changed-source, compiler OFF/ON and reviewed-publication regressions individually passing. OCR E2E emitted `{"status":"PASSED","extractor":"docling"}` and closed API/DB naturally. Controlled-format page, table and passage tests establish no _silent_ loss for tested fixtures: empty/partial/unsupported extraction fails or warns explicitly. Unmeasured arbitrary document layouts, OCR character error rate, model-generated answer quality, out-of-order stress and provider comparisons are **not** recast as proven. No model/embedding/provider default was promoted; approved Git still requires human review. Confirm full same-SHA workflows again after this documentation update, then sign off the stage in PR metadata. S2 implementation has not started.

### S2 — Evidence precision and compact context, not new heuristics

- [ ] Use exact answer-bearing source spans on new independent positive/negative multilingual holdouts (not F3 tuning).
- [ ] Compare **one** maintained reader/verifier to a published specialized alternative, while holding candidates/model budget constant. Keep failing question class taxonomy, not corpus-specific rules.
- [x] Measure full-vault vs compact packet with **real model tokens** and answer accuracy (raw-file development pack, Qwen2.5 tokenizer: compact 1,481 tokens and 46/54 correct, full vault 13,651 tokens and 53/54; `char/4` is about 8% low and stays labelled approximate). Manual search over the original files answered 54/54 on the same pack; a paired run on a larger vault is still needed.
- [x] Remove rejected shadow/translation alternatives and aliases after proof of zero consumers: every REJECTED and RETIRED technique in `policies/s2-technique-disposition.json` lists no remaining files, the evaluation-only NLI verifier left product code, and query translation is now a measured opt-in rather than a rejected path.
- **Done when:** evidence gate passes prespecified precision, FAR and latency plus measured token saving with no loss of answer coverage.

### S2 baseline infrastructure audit (2026-10-13)

**Status: IN PROGRESS; no S2 gate success claimed.** The prior S1 acceptance is unchanged and PR #38 remains draft/unmerged.

- **S2.1 (shared operation):** HTTP, MCP and the context facade already converge on the same `/v1/search` and `/v1/context` endpoints and `queryKnowledge` path, rather than a separate MCP ranking engine. The route module `apps/api/src/routes/search.ts` was reduced from 6,406 lines to an HTTP adapter (688 lines on 2026-12-13, commit `41cd76b3` records the split); ranking and evidence assembly now live in `apps/api/src/retrieval/` and `@akp/retrieval`. Each channel still builds its SQL in `apps/api/src/retrieval/query-knowledge.ts`; moving it to `@akp/postgres` is the open S5.2 slice.
- **S2.2 (new holdout foundation):** `evals/registered/s2-source-span-holdout.json` freezes 4 domain-disjoint synthetic sources with 24 original units and 48 balanced English/Spanish answerable/no-answer questions (24/24). A committed Git blob and explicit oracle substring/strata/threshold validation run as a real CI check. This is **author-constructed and not independently adjudicated**. Do not tune to these publicly visible labels; further independent review and realistic sample-size planning remain necessary.
- **S2.4 (measurement code, not performance):** `packages/evaluation/src/s2-source-span.ts` accepts independently recorded candidates, exact UTF-16 source offsets and decisions; it separately reports answer-bearing unit Recall@1/5/10, strict gold-span coverage, no-answer false admission, p95, reader degradation and optional actual pinned-tokenizer counts. Empty or partial executions cannot be passed as a release result. `scripts/s2-score-observations.ts` refuses empty, unpinned or forged-source run metadata.
- **S2.3, S2.5–S2.11 (still open):** a paired real manual/Obsidian baseline, independent human gold review, bounded candidate/reader comparison, production quote-sufficiency or fail-closed regression changes, actual model-token comparison, temporal (as-of) filtering of expanded candidates, and removal of measured-rejected alternatives require evidence. No retrieval policy, model or provider default has been changed to obtain an artificial metric.

**S2 remains blocked at the measurement gate** until candidate and answer correctness evidence, properly stratified uncertainty, exact token budgets and paired task-completion results are collected. A passing CI validates infrastructure and contracts, not the S2 user-outcome thresholds.

### S3 — Multi-agent working loop and shared docs freshness

- [ ] Walk a real task through ticket reference → bootstrap → claim → CODE/SEARCH → finding → structured handoff → resumed agent → review → Git publication → next bootstrap.
- [ ] Test two concurrent principals, expired fence, revocation, revision conflict, blocked handoff and recovery after worker restart.
- [ ] Simplify MCP action surface and duplicated API/Web business rules; keep a single application use-case owner.
- [ ] Measure multi-agent resume success and documentation staleness against manual Obsidian + issue tracker workflow.
- **Done when:** concrete end-to-end scenario is repeatable and measurable, not just independent endpoint checks.

### S4 — Connector and optional-provider reduction

- [ ] Instrument sanitized capability activation/selection counters by deployment profile, with no source contents or credentials; inventory deployed consumers.
- [ ] Compare deterministic/Tesseract/Docling (Marker/Chunkr retired 2026-12-12) by document class, page/table fidelity, latency, RAM, data residency and exact code/weight licenses.
- [ ] Retire unused providers **completely** (package extra, registry registration, schema option, runtime adapter, fixtures, docs), after a communicated breaking version if public API exposed.
- [ ] Jira/Linear remain read-only until sandbox validation; no speculative ticket automation or implied write-back.
- [ ] Keep graph/community/federation only where incremental benefits are measured on a real workflow.
- **Done when:** default installation exposes only proven providers and optional APIs are intentional, not dead promises.

### S5 — Contract consolidation, code health and release

- [ ] Map actual dependencies and source imports, remove unneeded adapters/barrels/dual code paths and name drift.
- [ ] Migrate the CLI persistence exception into a clear administrative use case, then enforce its new boundary; no future permanent exception.
- [ ] Remove redundant experimental scripts/options from supported product surface after coverage and data migration; retain historical results as separate archived evidence where needed.
- [ ] Verify build, typecheck, format, license/SBOM, security, API/MCP docs, CI, disposable-data migration, restore and live Team Node integration verification.
- **Done when:** architecture diagram reflects actual imports, docs reflect shipped/default behavior and users have explicit upgrade notes.

## Change sequencing and removal protocol

For every slice record a small PR/commit note with **current owners and callers → replacement API/state → migration/backfill → cutover → deletion → tests/measurements → rollback**. Avoid implementing parallel legacy and new pipelines as a safety blanket. A data schema can keep a temporary read-backfill interface only during a **named bounded upgrade**, never as a permanent silent fork.

The PR #38 remains a draft and cannot merge automatically. The original F3/F4 owner-acceptance gates stay reported explicitly; this redesign must not relabel failure as success. Broad destructive removals and default promotions need their own verified cutover even when planned here.

## Evidence and references

- Product: [README](../../README.md), [Architecture](../../ARCHITECTURE.md), [Workspace Operating Model](../guides/workspace-operating-model.md), [Team Context](../guides/team-context.md), [Coordination Plane](../guides/coordination-plane.md), [Agent Integration](../guides/agent-integration.md), [Connector Contract](../guides/connector-contract.md).
- Runtime: [runtime-flows.md](runtime-flows.md), [modules.md](modules.md), [retrieval-context-engineering.md](../guides/retrieval-context-engineering.md), [ingestion-chunking-audit.md](ingestion-chunking-audit.md).
- Local private F3 semantic review (not committed): `.work/retrieval-quality-closure/rqc-f3-ai-aggregate-local.json` in integration worktree.

### Architecture extensions parked before S2 promotion (2026-10-25, NOT implemented)

**Recorded decision:** [ADR 0005](../adr/0005-multilingual-retrieval-untrusted-sources-classification.md) was researched against existing AKP implementations and outside documentation. It does not replace S0–S5 or authorize default provider changes. Current code already contains `OpenAICompatibleQueryTranslator` + `QueryTransformerPort`, E5 multilingual vectors, active KnowledgeProfile revisions and original-backed ContextPackets. These are reuse points, not proof of complete user journeys.

- [ ] **S2 bilingual answerability:** preregister a new EN/ES mixed-source evaluation including EN→ES, ES→EN, same-language, code/IDs, negation, missing attribute, citations, real `LAYERED` reader and complete-answer quality. Compare existing original query, translated query variants and existing multilingual E5 **without hard language filtering**, using same ACL and original revision. Measure positive retention, negative false support and task completion, not only top-k rank.
- [ ] **CRITICAL cross-surface source-to-tool security:** inventory real tool executors and ContextPacket consumers; run harmless synthetic malicious-source and false-financial-fact adversarial tests with sandboxed tools, checking authorization, tool-argument taint, side effects, revocation and benign false refusals. The existing untrusted-text structural test **does not** close this item.
- [ ] **FOLLOW_UP classification proposal contract:** propose categories from the **active, revisioned KnowledgeProfile** using existing extractor/worker/compiler; separate detected document type, semantic kind, language, source authority, ACL/sensitivity and injection-risk signals. Add `UNKNOWN`/other, multi-label uncertainty and reversible non-destructive virtual organization. No classifier score may publish knowledge, grant ACL, set reviewer status or enable a payment.
- [ ] **FOLLOW_UP provider comparison, not default:** benchmark simple profile/deterministic, multilingual embedding shortlist + constrained model, and optional Llama 4 Scout if deployment/license fit. The anecdotal ~77% is unverified for AKP, and vendor benchmarks do not substitute for per-class confusion matrix, abstention/coverage, FP/negative risk and EN/ES accuracy.
- [ ] **Cutover/policy:** only after source-disjoint acceptance, build one versioned contract/migration under the current B5 rules; avoid a second durable taxonomy/retriever. Keep gates unchanged pending evidence.

**Outcome:** delivered during S2–S4: multilingual query translation and E5 vectors are measured options, source-to-tool security is closed under W2, and kind proposals from the active profile are closed under W3 ([ADR 0005](../adr/0005-multilingual-retrieval-untrusted-sources-classification.md)).

## Closure plan for PR #38 (2026-12-01)

Each workstream had to show its own evidence before PR #38 could merge, on top of same-SHA CI and the owner's approval. All seven are closed.

| #   | Workstream                                  | State  | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --- | ------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W1  | Retrieval and answer quality (S2 remainder) | Closed | Retrieval orchestration in `@akp/retrieval-engine`; manual-search baseline, real tokenizer counts, disposition of rejected techniques and as-of filtering of expanded candidates ([RAG capability review](rag-capability-review.md), [technique disposition](s2-technique-disposition.md)). Answer correctness measured on held-out questions with the hosted Writer emulated by an agent subagent; a real-key run is optional by owner decision. |
| W2  | Source-to-tool security                     | Closed | A person's token runs no governance action by default; agents act through their own principals; source screening with flags on hits, packets and answers; conflict disclosure; a live-model redirection exercise ([threat model](../security/threat-model.md), [source-to-tool evaluation](../security/source-to-tool-evaluation.md)).                                                                                                            |
| W3  | Ingestion and classification                | Closed | Browser upload into the governed pipeline, region highlighting on the original page for text-layer and OCR passages, kind proposals with verified passages and data-policy routing, decided kinds feeding the compiler and search. The repository profile 0.2.0 and its gold were approved by the owner on 2026-12-14 ([classification evidence](document-classification-evidence.md)).                                                           |
| W4  | Collaborative workspace                     | Closed | A real two-agent task from ticket to next bootstrap ([handoff evaluation](two-agent-handoff-evaluation.md)); per-member agents on a shared vault; Jira Cloud, Linear and GitHub read connectors and governed write-back verified live ([connector contract](../guides/connector-contract.md)); a Team Node run with two members and their agents (S5.7).                                                                                          |
| W5  | Web console                                 | Closed | Collaboration surfaces, Spanish operator wording, WCAG 2.2 AA scan, keyboard walk-through, multimodal preview, team policy pages, and browser steps for upload, OCR, a classification produced by the worker and revocation ([walk-through](web-operator-walkthrough.md)). The owner's own walk-through is S5.10.                                                                                                                                 |
| W6  | Provider and dependency reduction           | Closed | Activation counters, Marker and Chunkr retired, one provider per class, license audit and SBOM per installed version; document communities, document PageRank and GLOBAL and DRIFT measured and removed, the entity graph kept as a beta.                                                                                                                                                                                                         |
| W7  | Hygiene and architecture                    | Closed | Every experimental module and flag dispositioned, product code free of evaluation labels, unused exports and legacy paths removed with consumers migrated, `search.ts` decomposed, and README and diagrams classifying default, optional, beta, measured and unmeasured.                                                                                                                                                                          |

The detailed reconciliation tables that tracked these items during delivery are in the history of this file; the evidence they cite is listed in the [evidence index](../evidence.md).

### W5 checklist (2026-12-09)

Walk-through: [Web operator walk-through of J1–J4](web-operator-walkthrough.md). Owner's step-by-step walk-through in Spanish: [recorrido guiado de la Web](../guides/web-walkthrough-es.md).

- [x] Remove or relabel options only agents understand: sessions, work items, decisions, connectors, assurance and jobs read in Spanish operator wording; agent-only ids sit under collapsed technical sections.
- [x] One theme validated with screenshots and WCAG 2.2 AA: every browser E2E step saves a screenshot and an axe scan of thirteen operator pages fails on serious or critical violations (none remain after fixing titles, contrast, the brand name and link styling).
- [x] Model roles beyond the Writer (screening, classification, relation extraction) are configurable on Modelos.
- [x] Operator walk-through of J1–J4, with the evidence for each step and the gaps stated.
- [x] Browser steps for J1: the source page shows a PDF source with its classification proposal, the label's passage and its link to the original at that page; the upload panel's knowledge base, boundary checkboxes and file button are reachable and operable by keyboard (no upload is submitted: the E2E has no extraction worker or object store).
- [x] Browser steps for J3's promotion and the next session: an agent process records a finding and requests a promotion; the review page states that an agent proposed it, from which session and citing which findings; the operator approves it; the worker indexes the publication; a new session's search lists the published document.
- [x] Keyboard-only walk-through beyond the skip link and the focus order axe checks: the J3 approval is done with Tab from the top of the review page to the reason, typing, Tab to "Aprobar y publicar" and Enter; the J1 upload panel is reached and operated with Tab and Space.
- [x] Multimodal document preview: the source page shows the original beside its extracted fragments (PDFs open at a fragment's page, PNG/JPEG/WebP images inline, Markdown and plain text inline as unrendered text); other formats, such as DOCX, are offered as a download beside their fragments.
- [x] A scanned document in the browser: the browser test uploads an image-only PDF through the console, the extractor reads it with Tesseract OCR, and the source page names the extractor and highlights the recognised passage on its page.
- [x] A real classification in the browser: the browser test assigns the space's `DOCUMENT_CLASSIFIER` model, uploads a decision record, and the worker's own classification pass proposes its kind with a verbatim passage that the source page shows as pending review (a local Ollama model when one is named, else an Ollama-compatible stand-in).
- [x] Team policies in the browser: both self-approval rules are shown with their warnings, a decision is saved and reset, and the header and menu fit a 320 px screen.

### W3 checklist (2026-12-03)

Evidence for the second slice: [document classification evidence](document-classification-evidence.md).

- [x] Browser upload into the governed pipeline, original shown beside its extracted fragments (first slice).
- [x] Kind proposals from the vault's active profile, reviewer decision, compared on a 56-document set (first slice, ADR 0005 D3).
- [x] A source's own data policy binds the classifier: `LOCAL_ONLY`, `ORG_APPROVED` and `NO_PAID` sources, and profiles whose `DOCUMENT_CLASSIFIER` constraint requires local residency, are never sent to a hosted classifier; the pass records `WITHHELD` with the reason. `NO_PAID` is now a durable source field (migration 104).
- [x] Span-level evidence: every proposed kind carries a passage that the worker found verbatim in the classified text, with UTF-16 offsets; a passage that is not in the text is dropped.
- [x] Generic fixture set (`evals/generic/document-classification`, 34 documents with injection cases) and a harness comparing the deterministic, E5, local-model and hosted-model options.
- [x] Source screening applies the same rule: a document is bound by the strictest boundary of the sources its evidence comes from, and a forbidden screener records `WITHHELD` with the reason (migration 105); the document stays `NOT_SCREENED`.
- [x] Relation extraction and the knowledge compiler apply the source's `NO_PAID` policy too (residency was already per source): a `NO_PAID` source reaches only local models in every stage.
- [x] The browser upload sets `LOCAL_ONLY` and `NO_PAID` per upload ("Modelos que pueden leer estos archivos"); `POST /v1/ingest/upload` takes `modelResidency` and `costPolicy`, and both bind every later model stage of the source.
- [x] Local 7B on prompt `kind-proposal-v2`: 25/25 holdout, injection chat unlabelled, 19/20 passages verified, about 18 s per document.
- [x] Hosted-model arm, by the owner's decision (2026-12-12) run by an agent subagent standing in for a hosted model instead of a real key: 36/50 on the repository holdout (macro F1 0.71, 57/57 passages verified) against 30/50 for the local 7B ([evidence](document-classification-evidence.md#evaluation-on-a-profile-drafted-from-this-repository-2026-12-08)). A real provider's latency, cost and residency remain unmeasured. The Llama 4 Scout arm is not applicable by the owner's decision of 2026-12-14 (no access; local and hosted arms already compared on disjoint sets).
- [x] Decided kinds feed the compiler's allowed kinds: a decision narrows them, a machine proposal never does.
- [x] Decided kinds as a Search facet (`decidedKinds`); it filters after each channel's limit, so pushing it into the channel queries is the next step for recall.
- [x] Evaluation on a team-written profile: a six-kind profile drafted from the owner's repository documentation, scored on its 75 real documents with each document's folder as gold (local 7B 30/50 holdout, macro F1 0.56; deterministic 26/50; E5 19/50; [evidence](document-classification-evidence.md#evaluation-on-a-profile-drafted-from-this-repository-2026-12-08)). The owner approved the kinds and the folder gold (profile 0.2.0) on 2026-12-14; the gold is noisy where architecture notes are evaluation records.
- [x] A label's passage links to the original PDF at its page (`evidence.page`, from the extracted Markdown's page markers; no page when the offsets no longer select the quote).
- [x] Region highlighting inside the viewer (2026-12-14): the extractor records where a unit sits on its page as normalized top-left page boxes (`locator.page_boxes`): one per text line for PDFs with a text layer, one per OCR line for scans and images, one per Docling provenance box. Units without geometry keep page navigation; geometry is not rendered into the source Markdown, so citation identity is unchanged. The API adds a label passage's boxes when the stored Markdown is exactly the stored artifact's rendering; the viewer draws the region on the rendered page with a caption quoting the passage and a focusable list of highlighted passages. Tests: `apps/extractor/tests/test_page_geometry.py`, `apps/web/app/sources/[id]/page-region.test.ts`, browser step "J1 uploaded PDF is extracted and its passage highlighted on its page".

## Entity graph: next steps

Future work outside S0–S5, not started, with no promised result. Each step needs its own development and sealed measurement.

1. **Multi-hop precision.** No 4-hop question is fully answered within the first 10 results today. One candidate is iterative retrieval that follows the bridging entity.
2. **Answers to broad questions** ("what are the main themes"), from model-written summaries of entity-graph communities, cited through their source passages and judged on answers rather than ranking. This is S4.13: a beta, off by default. Measured 2026-12-20 and not recommended: it abstained on 17 of 36 questions, mostly about entities in no theme or beyond the 200-report cap ([measurement](rag-capability-review.md#overview-answers-from-entity-themes-s413-2026-12-20)).
3. **Wider measurement** in Spanish, on ordinary lookups and on answer correctness, before considering the entity graph as a default.
