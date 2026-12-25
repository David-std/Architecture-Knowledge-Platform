# AKP — Core redesign implementation specification and agent continuation contract

- **Version:** 1.0 (2026-10-08), design-controlled working specification.
- **Execution state:** S0 architecture baseline/validation is the first change; S1–S5 are planned and intentionally unimplemented unless their own checks are marked complete.
- **Owner:** Architecture-Knowledge-Platform, repository `David-std/Architecture-Knowledge-Platform`.
- **Branch/PR:** `chore/retrieval-generality-policy`, draft PR #38 targeting `develop`; **do not merge or enable LAYERED by default** as part of this spec.
- **Start here:** [ADR 0004](../adr/0004-core-product-scope-and-simplification.md), [roadmap](core-redesign-roadmap.md), [repository standards](repository-standards.md), [S0 audit](s0-architecture-inventory.md).

> This is an implementation contract for successive engineering agents. It is intentionally specific about states, call sites, test evidence, removals, migration and honest evaluation. Completing a checklist requires verified behavior, not a comment saying done.

## A. Problem, users and product boundary

### A1. Problem

Software teams document decisions in Markdown/Obsidian, code in repositories, coordinate work in issue trackers/PRs and interact with assistants whose chat memory is incomplete and not a shared system of record. Copying a full vault into each agent request duplicates context and consumes tokens, yet retrieving one broadly related paragraph is not enough to make an engineering decision safely.

AKP should centralize **authorized, versioned, accessible context and resumable coordination**, not replace those external tools. Its value proposition must be demonstrated in an end-to-end software-delivery workflow relative to a plain-vault-plus-ticket baseline. A feature is not justified merely by being graph-shaped, model-backed, provider-compatible or benchmarked against itself.

### A2. Personas and responsibilities

| Persona            | Needs                                                                                      | Product-owned state                                                 |
| ------------------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| Developer          | Correct current standards, prior decisions, impact/ownership, review context               | View/write permitted workspace findings; propose reviewed knowledge |
| Team lead/reviewer | Authoritative provenance, stale/contradictory decisions, approval and cross-agent progress | Review/publication decisions with explicit authority                |
| Coding agent A     | Minimum relevant authorized context and exclusive bounded work scope                       | Scoped identity, pinned session, work claim, finding                |
| Coding agent B     | Resume A's task without A's transcript and without inheriting A's privileges               | Separate principal, validated handoff and new claim fence           |
| Operator           | Inspect failures, provider utilization, revision parity, policy and resource cost          | Diagnostics, deployment config and recovery procedures              |

### A3. Acceptance journeys (the product must pass all relevant ones)

**J1 Ingest and read.** Add MD/DOCX/PDF/image; preserve immutable source hash, page/table/row locators and faithful readable representation; run OCR when required; retrieve the exact answer-bearing source location. A generated summary is a separate derivative.

**J2 Shared knowledge.** A reviewer approves a proposed rule/decision into managed Git; index and ContextPacket reflect the new revision; an old strict session detects drift; a withdrawn/superseded decision does not reappear as active.

**J3 Coordinated task.** Given ticket/goal and permitted repository, Agent A bootstraps, obtains a work claim, searches/code-impacts, records tests/findings and hands off. Agent B obtains its own credential/claim, resumes with the handoff and current authorized context. The old fence fails.

**J4 External work.** Jira/Linear/GitHub records remain authoritative remotely. AKP holds references, bounded metadata, permission and freshness status. A revoked principal cannot access references via another channel; a provider outage is labelled, not silently turned into current truth.

**J5 Efficiency.** For the same engineering question and model, compare a plain vault/manual search and full ContextPacket against query-scoped compact packets: track actual model input tokens, latency, citations and answer quality; avoid claiming savings when precision falls.

**J6 Operability.** A small Team Node can ingest, serve Web/API/MCP, recover after worker interruption and rebuild derived projections; model/vector providers may be disabled without losing authoritative knowledge.

### A4. Explicit non-goals

- Replacing GitHub, Jira, Linear, CI/CD, observability, or making AKP another full ticket tracker.
- Guaranteed global RAG accuracy, invisible agent autonomy or using model agreement as knowledge approval.
- Microservice decomposition by graph domain or every LLM provider.
- A model-generated universal Markdown summary as the only source document.
- Making every graph, community, PPR, DRIFT, NLI, QA or OCR provider a default.
- Two permanent code paths (`legacy` and `new`) for identical behavior.

## B. Architecture and state contracts

### B1. Authority classes (never collapse)

1. **Immutable SOURCE**: raw content addressed by hash and one or more source-located `DocumentArtifact`/faithful Markdown projections.
2. **Approved KNOWLEDGE**: reviewed Markdown under managed Git with authority, lifecycle and revision.
3. **WORK**: mutable PostgreSQL coordination (sessions, fences, handoffs, blockers, findings).
4. **EXTERNAL**: provider-owned object identity, revision, ACL fidelity, freshness and deletion semantics.
5. **DERIVED**: pgvector/FTS, community/typed graph indexes, LLM claims, scores and ContextPackets that can be recreated.

Read scope is checked before graph/semantic expansion; knowledge authority is checked before admission. A file reference, embedding score, source title or quote does not imply answer sufficiency.

### B2. Team Node topology

Keep an API + worker + extractor + web with PostgreSQL/pgvector, raw store and managed Git as a modular monolith. MCP and CLI should be thin entry points to the same owned use cases; distinguish administrative CLI-only tasks while migrating, then make the true boundaries enforceable. One Team Node controls shared mutable coordination and derived indexes; clients do not synchronize live PostgreSQL directories through filesystems.

### B3. Trust, identity and concurrency rules

- Every request has an explicit space/vault/path scope, principal identity and effective authorization revision.
- Strict work uses a pinned `ContextRevisionSet`; stale pin must error, not blend source versions.
- Independent child-agent principals never inherit approval/publish actions merely because a parent issued credentials.
- Work claims use database leases/fencing; new ownership cannot reuse old tokens.
- A connector statement is untrusted external data until independently reviewed where needed.
- Generated prose cannot write raw-source locations, alter privileges or claim source-of-record authority.
- User-provided prompt text inside a document remains untrusted source content.

### B4. Distinct pipeline contracts

`SOURCE_BYTES → EXTRACTED_DOCUMENT_ARTIFACT → FAITHFUL_SOURCE_MARKDOWN → INDEXED_SOURCE_UNITS → RETRIEVED_SOURCE_SPANS → COMPACT_CONTEXT_PACKET`.

Independently:
`SOURCE_ARTIFACT + PRIOR_APPROVED_KNOWLEDGE → LLM_PROPOSED_KNOWLEDGE → VALIDATE → REVIEW → PUBLISH_GIT → REINDEX`.

Neither LLM proposals nor graph summaries should replace the source projection. Work findings are neither source nor approved knowledge. Every emitted claim needs a source/evidence reference or must be explicitly marked unsupported.

### B5. Contract changes and data migration

For every behavior requiring schema/API change, agents must record:

- Current persisted state, owner, active readers, writers, indexes, caller routes and possible external clients.
- One target contract and the exact data transformation/backfill, including hash/revision source mapping.
- Release/cutover boundary, explicit errors for unsupported old format and post-cutover cleanup.
- Tests proving retry safety, authorization, source fidelity and rollback/rebuild before deletion.
- **Do not add indefinite aliases**; for applied DB schema changes, use append-only migrations and a bounded one-time upgrade.

## C. Engineering quality rules

### C1. Dependencies and boundaries

- `packages/contracts` and `packages/domain` contain no infrastructure dependencies.
- `packages/application` owns domain use-case logic; retrieval handles pure evidence logic; IO lives in persistence/adapters.
- No package imports an application; no source module escapes its app/package with relative imports.
- Only declared `package.json exports` may be used for deep `@akp/*` import paths.
- External libraries require a named user journey, version/lock, maintenance rationale, code and model-weight licenses, deployment cost/residency and measured feature evidence.
- `pnpm boundaries` must run dependency-cruiser, module graph gate and import-surface gate. Never bypass it by ignoring existing violations indefinitely.

### C2. Naming/layout

- `kebab-case` files; TypeScript `PascalCase` types/classes, `camelCase` functions/values, `UPPER_SNAKE_CASE` constants; Python snake_case functions and PascalCase classes.
- Name operations by business event/intention (`acquireWorkClaim`, `publishReviewedKnowledge`, `mapSourceLocator`), not `handleV2`, `smartManager` or `newPipeline`.
- Avoid giant route handlers: HTTP adapters validate/authenticate, then call a cohesive application operation. Do not move 5,000 lines verbatim into a `service.ts`.
- Prefer one clear package entry point, narrowly exported contracts and locally testable pure functions. Avoid package-internal absolute paths and model-specific assumptions in shared code.
- Add one focused test for every new invariant and one negative/adversarial test for trust/ACL/revision/answer sufficiency.
- Tool/CI output is evidence only for the tests actually executed; no claim of live production confidence from mocked integrations.

### C3. Removal requirements

Do not create `LegacyThingAdapter` or two implementations that both persist state. Before deleting code:

1. Find all direct, dynamic, CLI/MCP and external consumers; identify persistence/exported contracts.
2. Preserve meaningful behavior tests and select one replacement.
3. Migrate callers and persisted state; ensure reproducible backups where appropriate.
4. Delete superseded implementation, flags, types, tests, docs and exports **in the same cutover**.
5. Run negative cases, the module gate and all affected typechecks.
6. Document rollback as restoring/rebuilding from authoritative data, not indefinite dual-write.

## D. Stage S0 — Product boundary, architecture constraints and exact inventory

**Owner objective:** make architecture standards executable and classify technical debt before broad behavior changes.

**Inputs:** `README.md`, `ARCHITECTURE.md`, `docs/context-fabric.md`, workspace/agent/connector guides, all module manifests/source imports, PR #38 and CI.

**S0 tasks:**

- [x] S0.1 Reconstruct J1–J6 and the plain Markdown/Obsidian baseline. ADR 0004 is the product-scope decision.
- [x] S0.2 Document authority classes, module owners, naming and refactor/cutover practices.
- [x] S0.3 Gate manifest-level cycles, invalid internal edges and pure-module layering with regression tests.
- [x] S0.4 Audit TS source imports and gate undeclared package subpaths or relative production-source module escapes.
- [x] S0.5 Inventory large modules and candidate exports, classify false positives, and document the known worker-test cross-module integration as S1 test-placement debt (no artificial production dependency).
- [x] S0.6 Confirm **CI success on the exact S0 implementation SHA** `6b54e2b38d6e117c4a7751d3fdde193ce52d5309`, including architecture controls. Later documentation/coding commits require their own same-SHA CI before being declared verified.
- [x] S0.7 Draft PR #38 description embeds S0–S5 checkbox statuses and links this specification, with original PR text preserved.

**Artifacts:** `docs/adr/0004-core-product-scope-and-simplification.md`, `docs/architecture/{repository-standards,core-redesign-roadmap,s0-architecture-inventory,core-redesign-execution-spec}.md`, `scripts/{validate-module-boundaries,validate-import-surfaces,report-architecture-inventory}`, test files, `pnpm boundaries`.

**Quality evidence:** `pnpm boundaries`, `pnpm docs:validate`, `pnpm hygiene:validate`, `pnpm retrieval:generality:validate`, affected unit tests/typechecks, PR CI exact SHA. S0 does not claim source fidelity or RAG accuracy improvement.

**Verified S0.6 CI record (2026-10-08):** `6b54e2b38d6e117c4a7751d3fdde193ce52d5309`, GitHub Actions `ci` run `37869858647` (`success`; including `pnpm check`, formatting, docs/hygiene, build, integration), with the other triggered required workflows also successful. Optional workflows that were skipped are not counted as passed tests. This closes S0.6 for that implementation SHA only; a future documentation or implementation commit requires its own CI and does not establish S1 behavior.

**Exit:** S0 tasks complete and initial technical debt is explicitly assigned to S1–S5; no default behavior changed. Next agent begins at S1 with the documented source path.

## E. Stage S1 — Single faithful source-to-context path

**User-facing promise:** upload a document and subsequently retrieve specific current passages (including OCR when needed), with their original locations and without trusting a generated paraphrase.

**Baseline code:** `apps/extractor/app/registry.py`, `apps/extractor/app/adapters/deterministic.py`, `ocr_local.py`, `docling_native.py`, `apps/worker/src/document-artifact.ts`, `compilation-stage.ts`, `knowledge-compilation.ts`, `packages/vault-importer/src/index.ts`, `packages/indexing/src/*`, `packages/retrieval/src/chunking.ts`. Prior [ingestion audit](ingestion-chunking-audit.md) documents fixed preview and partial Docling failures but **does not prove full deployed end-to-end fidelity**.

### S1 backlog (ordered)

- [x] S1.1 Trace **source record IDs/hash/object key/document artifact ID** from user request through worker, MinIO and review; identify exact persistence and authority of the extracted Markdown with LLM disabled and enabled. Inspect real DB query paths, not only mapper unit tests.
- [x] S1.2 Determine whether both `GENERATIVE` and `SOURCE_SUMMARY_FALLBACK` persist a faithful source projection. If not, make faithful source generation a **single common source stage** before any optional generative knowledge plan. The generative path should _augment_, never replace, this source path.
- [x] S1.3 Define one SourceProjection contract: canonical source artifact ID, SHA256, extractor and version/config hash, Markdown hash, structured blocks, section IDs, page/table/row/character locators, extraction status/warnings, revision and trust tier. Avoid second competing truth store.
- [x] S1.4 Ensure incomplete pages and failed OCR/parse are explicit errors or partial records according to contract, never successful empty Markdown. OCR-required routes must reject unconfigured OCR.
- [x] S1.5 Keep tables faithful: headerless tables preserve every row, ragged rows preserve cells, equations/figures expose uncertainty, comments/locator metadata never become retrievable claims.
- [x] S1.6 Ensure indexed source units retain path/title/heading and enough original spans for quote replay. A long document must not silently index only a UI preview.
- [x] S1.7 Rebuild/reindex derived generations on source revision changes; no stale old-generation admission; preserve read-only imported vaults and review-aware managed-Git behavior.
- [x] S1.8 Implement only the minimal necessary migration. Remove replaced legacy parser/rendering branches and test paths after cutover; document exact failure mode and recovery.
- [x] S1.9 Test plain MD, DOCX with table, digital multi-page PDF, rasterized scan requiring OCR, empty/corrupt source, embedded code snippet, title mismatch, long-text > UI preview and deliberate provider partial failure.
- [x] S1.10 Run integration path with compiler disabled and configured local/mock compiler **against the same source**, and compare faithful Markdown hashes/locators. Mocked compiler verifies wiring, not generative content quality.

### S1 acceptance evidence and bounded sign-off (2026-10-12)

- **Implementation and CI:** SHA `12749df7a0708dbb278fbc6cc6b24efcd2dbc322`, [five successful CI jobs](https://github.com/David-std/Architecture-Knowledge-Platform/actions/runs/38205611881), [successful release-assurance](https://github.com/David-std/Architecture-Knowledge-Platform/actions/runs/38205611875) and 14/14 required same-SHA workflows successful. This documentation change must itself pass the same final checks.
- **S1.1–S1.3:** `apps/worker/src/worker.ts`, `document-artifact.ts`, `packages/indexing/src/index.ts`, migrations 091/092 and [source-to-context trace](source-to-context-trace.md) distinguish immutable MinIO bytes, versioned extracted artifacts, faithful Markdown, source-index units, approved Git knowledge and PostgreSQL work state.
- **S1.4–S1.6:** `apps/extractor/tests/test_document_intelligence.py` plus native Docling/real OCR E2E verify malformed/empty and incomplete extraction errors or warnings, real DOCX/PDF tables and reading order, lossy UTF-8 flagging, a scoped page/block/row locator and full passage replay beyond UI preview. Tested samples are not a general layout/OCR accuracy benchmark.
- **S1.7:** `apps/api/test/product-lifecycle.integration.test.ts` ran successfully with the real worker, PostgreSQL, MinIO and extractor. Changed bytes at the same authorized source path make historical sources `SUPERSEDED`, deny obsolete Markdown/units, rebuild source projection units for the active SHA, block source-dependent knowledge as `STALE_BLOCKED`, invalidate local and federated derived context caches, reject stale pending approval and preserve original source bytes and Git publication boundaries. Publication is also revision-fenced within its own transaction.
- **S1.8–S1.9:** guarded historical migration/backfill and idempotency/invalid-digest checks; all seven obsolete flattened extractor package files and the sole obsolete test removed, retained public compatibility model without a second source parser, tracked file inventory regenerated and strict hygiene check passed for 925 files. Synthetic format-diverse and negative cases complement real Docling and raster OCR jobs.
- **S1.10:** separate real source ingest runs with compiler disabled and local loopback-mocked enabled show identical source SHA, Markdown bytes/hash and original locators; the mock does **not** prove generated model quality.
- **Gate scope:** S1 accepted as source-fidelity and provenance infrastructure exercised on representative fixtures. Arbitrary degraded scans, merged/complex layout perfection, provider comparison, external account validation, multi-worker stress, retrieval precision, answer correctness, exact-model-token savings and Obsidian baseline improvement are not measured. Those are not implicitly accepted here; later S2/S4 gates remain independent. No S2 implementation starts as part of this sign-off.

### S1 success criteria

- Original raw bytes and source SHA remain verifiable. Every produced quote can map to one source block/row and current revision.
- No page, table row or critical fact disappears without explicit extraction warning/failure.
- Source fidelity identical across compiler ON/OFF; all model-generated knowledge explicitly source-linked, marked derived and subject to review.
- No duplicate source writers or compatibility renderer remains at end of migration.
- Regression + relevant extractor tests pass; no model/embedding default promotion.

### S1 delivery notes for agent

Record exact code paths, proposed contract shape, DB migration/backfill if used, affected callers, table/OCR fixtures, private documents excluded from Git and invocation of all tests. If extraction quality requires a provider choice, benchmark it by document class before changing defaults. **Do not begin S2 until source provenance is dependable.**

## F. Stage S2 — Retrieval precision and context efficiency

**User-facing promise:** agents can answer engineering questions based on current approved knowledge and exact source passages while consuming less repeated context than a whole vault, without inventing answers from merely related snippets.

### Metrics are distinct

- `Recall@k` of _answer-bearing source units_ during candidate generation, not merely gold documents.
- `Admitted evidence precision`: percentage of admitted cited spans that directly answer requested slots, including correct subject, relation, value, version, polarity, unit and time.
- `False admission rate` on unanswerable and adversarial queries, compared to current baseline.
- `Final answer grounded correctness` and abstention, which require evaluation of the answer emitted by the same fixed agent/model.
- `Token efficiency`: actual tokenizer counts for matched tasks, mean/median/p95 and reference compression ratio, paired with precision, recall, citation survival and task completion.
- `Latency/cost`: stage-level p50/p95, actual reader invocations, model residency and total resource consumption.

The existing frozen F3 review provided **AI 51/72 ANSWERS**, 16 related, 5 wrong; Wilson lower 59.49% is a simple-sample approximation despite stratification. Negative 0/18 is not proof of zero false admissions in future queries. These results are not valid acceptance for a changed model or corpus.

### S2 backlog

- [x] S2.1 Define a single typed retrieval operation invoked by HTTP/MCP; API authenticates and scopes, retrieval owns pure ranking/evidence assembly. Avoid two semantic decision engines.
  - MCP reaches retrieval only through the HTTP routes; Search and Context both run `executeScopedKnowledgeRetrieval` after `resolveAuthorizedKnowledgeRetrieval`, and Answer retrieves through `/v1/search` itself. Knowledge base settings become engine options in one place, `vaultRetrievalDefaults`, and every engine call (Search passes, direct Context, each Context reasoning step) gets its scope, plan, truth consistency, transformer and sinks from `scopedRetrievalOptions` (`apps/api/src/routes/scoped-retrieval-options.ts`). Reasoning steps keep their operator-specific channels and policies on top.
- [x] S2.2 Build a fresh source-span holdout with balanced English/Spanish, precise values/versions, ambiguous names and negative/adversarial cases; freeze before comparing. Preserve private benchmark text locally. Done 2026-12-09: two sealed sets written by a separate author and frozen by SHA-256 before any run — 40 questions over the large Markdown vault (English, Spanish, numeric, two-fact, unanswerable; used once, see [RAG capability review](rag-capability-review.md)) and 34 over a mixed PDF/DOCX/scan/diagram vault; question text stays in local scratch storage.
- [x] S2.3 Establish Obsidian/manual search + AKP current baseline with exact versioned source corpus, allowed time/model/context budget.
  - Done on two packs in [the RAG capability review](rag-capability-review.md): a 24-document raw-file pack (manual 54/54, whole vault 53/54, AKP 46/54) and this repository's 80 documents, too large for one prompt (manual 34–35/36, an agent using AKP Search 36/36, single-request Answer 22/36), with both agents' context cost recorded.
- [x] S2.4 Diagnose stage failures: index miss, fused rank displacement, wrong unit, missing parent/source rows, reader “RELATED” error, answer assembling from an unsupported quote, missing ACL/revision. Done 2026-12-09 for the first search on the large vault (per-channel ranks of the answer-bearing unit): fused rank displacement by the lexical weight, index misses concentrated in cross-lingual questions, and excerpt-window misses; no ACL or revision loss; see "Where the first search loses the answer" in the [RAG capability review](rag-capability-review.md).
- [x] S2.5 Test at most one promising established retrieval/reader alternative at a time, reusing the same authorized pool and budget. Do **not** add heuristic concept lists, alias exceptions, second vector DB or a new framework without comparative gain.
  - Evidence (2026-12-13): on a new sealed set (40 questions, 14 near-miss) the BGE rerank was tested alone on the same pool and budget: R@1 8→10 of 26, R@10 unchanged at 16, latency ×2.6, so it stays off. The diagnosis on development questions found that the pool, not the order, lost answers (lexical rows of translated variants compared by raw BM25 score); merging them by per-query rank (`d83157db`) raised R@10 to 22/26 on the sealed set at no latency cost. See "Sixth sealed set" in the [RAG capability review](rag-capability-review.md).
- [x] S2.6 Enforce quote **sufficiency** for requested slot(s), not merely verbatim matching. Exact citation, answerability and authenticity are separate conditions.
  - Evidence (2026-12-13): on the sixth sealed set, quote confirmation kept gold admissions (11/26) and near-miss admissions (0/14) and raised admitted-passage precision from 70% to 82% (two blind judges); it is now the default with a configured Reader. Reader admission itself stays opt-in: Wilson lower bound about 0.61 and p95 51 s on a local 7B model miss the S2 gate. See "Sixth sealed set" in the [RAG capability review](rag-capability-review.md).
  - Status (2026-12-12): the mechanism exists and is tested but is not the default. `confirmQuoteSufficiency` re-reads only the cited source bytes and rejects a claim they do not answer (`READER_QUOTE_SUFFICIENCY_NOT_DEMONSTRATED`, fail-closed on error, `selective-admission.test.ts`); layered admission binds a requested slot to source. It needs a configured Reader, so making it the production default is a provider decision that still requires a measured comparison on a fresh sealed set. `/v1/answer` cites whole sections, so the header-less excerpts the sealed-set judges marked as partial support were the answering agents' own short quotes, not AKP citations.
- [x] S2.7 Preserve fail-closed semantics on reader errors; report degradation and allow authorized exploratory results only where route semantics permit.
  - Evidence: `apps/api/test/reader-failure-routes.integration.test.ts` runs Search and Context against a Reader that always fails. In `SHADOW` the baseline admission stands and the outage is reported; in `ENFORCE` and `LAYERED` Search admits nothing, reports `EVIDENCE_VERIFIER_DEGRADED`, and returns the authorized candidates only as `EXPLORATORY_ONLY`, while Context includes no section and states a gap. Provider error text never reaches a response. Package tests cover timeouts, repeated and final-callback failures and outage call amplification; Answer returns `ANSWER_WRITER_UNAVAILABLE` when its Writer fails (`source-to-tool-security.integration.test.ts`).
- [x] S2.8 Compare full and compact `ContextPacket`, source extractive selection and optional grounded LLM summary using one **actual target-model tokenizer**. The default `char/4` estimator must be labelled approximate.
  - Evidence: [RAG capability review, context size with a real tokenizer](rag-capability-review.md#context-size-with-a-real-tokenizer-s28-2026-12-09): compact packets average 1,481 Qwen2.5 tokens (46/54 correct) against 13,651 for the full vault (53/54); `char/4` reads about 8% low and stays labelled approximate in every packet's budget.
- [x] S2.9 Ensure truncated primary evidence triggers a continuation/gap; never silently replace it with higher-ranked but unsupported summary.
  - Evidence: `packages/retrieval/test/context-packet.test.ts` covers a mandatory rule displacing the best query-supported section, a compact projection that keeps only a focused truncation, and a higher-scored unsupported overview that fits while the primary evidence does not; each packet is `DEGRADED`, names the omitted or truncated query-supported material and carries its continuation. `context-correctness-regression.test.ts` keeps query-supported rank ahead of document kind across registered budgets.
- [x] S2.10 Remove measured-rejected alternate verifier, translation or QA code, flags and dual behavior after checking consumers and tests. Maintain a reproducible record of removals and release notes.
  - Evidence: [technique disposition](s2-technique-disposition.md) lists every retired module with its last commit and the validator rejects its return; the retired routes, flags and error codes are in the changelog upgrade notes, and the unreachable reasoning operators were removed on 2026-12-12.
- [x] S2.11 Prove permission, freshness and temporal filters also constrain graph/aggregate/expanded and continuation candidates; no cross-vault inference via hidden nodes.
  - Evidence: `apps/api/test/expanded-candidate-scope.integration.test.ts` covers Search and Context graph expansion, the agent trust floor, PPR and community members, conflict counterparts, continuation re-authorization and, since this item, a reasoning plan's entity resolution, typed traversal and citation check, plus the rejection of an as-of plan; `temporal-truth-retrieval.integration.test.ts` covers stale neighbours, community summaries and fragments before fusion. Writing the plan case exposed that a plan's empty relation list was read as "no relation type", so impact-analysis plans never left the seed; it now means every type.
  - Finding for S2.10/S4.8: the only planner emits RESOLVE_ENTITY, EXACT_LOOKUP, SEARCH_VECTOR, SEARCH_LEXICAL, SEARCH_CODE, TRAVERSE_TYPED, LOAD_RAW, COMPARE, VERIFY_SUPPORT and BUILD_CONTEXT. AGGREGATE, CALCULATE, PPR_EXPAND, COMMUNITY_SEARCH, TEMPORAL_AT, FILTER_SCOPE and JOIN_EVIDENCE had runtime handlers that no product path reached. They were removed from the shared plan schema, the plan contracts, the runtime and the Context route in one cutover; plans are generated server-side, so no client contract changed. The as-of guard is now structural: no plan operator reads history, and the route rejects `asOf` with a plan.
  - Permission, freshness and trust part proven by `apps/api/test/expanded-candidate-scope.integration.test.ts` (with the existing `graph-retrieval` and `security` integration tests): graph traversal over `/v1/search` and `/v1/context`, associative PPR, DRIFT/GLOBAL community routing, material-conflict counterparts and continuation handles exclude out-of-path, foreign-vault, `INVALID`, `STALE_BLOCKED` and below-floor documents, never reach a visible tail through one, and leak none of their ids, external ids, titles or paths. It exposed and fixed flagged counterparts reaching agents whose floor excludes flagged sources. Temporal part closed: Search, Context and Answer take an `asOf` read from canonical Git (ADR 0007, `as-of-search.integration.test.ts`); a reasoning plan with `asOf` is rejected (`AS_OF_PLAN_UNSUPPORTED`), and no plan operator reads history since `TEMPORAL_AT` was removed.

### S2 gate

Set acceptance thresholds **before holdout**; preserve PR owner `precision ≥0.80` and Wilson95 simple lower `≥0.70` as diagnostics while adding design-aware confidence intervals for stratified sampling. FAR `≤0.10` and no worse than deterministic baseline, p95 ≤25 seconds and degraded-call rate ≤5% remain provisional prior criteria; do not silently move them to pass. Require adequate positive/negative sample size and independent review or transparently labeled AI adjudication. More importantly, **answer correctness and task success** cannot regress merely to reduce tokens.

**Owner scope decision (2026-11-07): human certification is not mandatory for this development/prototype S2 evaluation.** An explicitly automated route is permitted: immutable SHA-bound source and response checks, adversarial role/polarity/direction cases, bilingual positives/negatives, frozen-before-inference comparisons and separately labeled model-judged semantic proposals. Preserve evaluation denominators and count abstentions, provider errors and uncertain judgments. Distinguish `AUTOMATED_DEV_PROXY`, `AUTOMATED_MODEL_ADJUDICATION` and actual end-to-end product performance; _never rename AI/provisional labels as independent human gold or infer answer entailment from citation/quote presence_. Existing quantitative targets, authorization, SOURCE custody, release defaults and explicit S5 owner approval remain unchanged. Passing a transport/unit gate or a provisional-label metric alone does not authorize a production cutover.

## G. Stage S3 — Shared agents, tickets, handoff and knowledge freshness

**User-facing promise:** a task survives a different agent's context window and can be resumed without copied conversation, while concurrent edits and stale instructions are rejected.

### Core path

`authorized WorkItem/goal → ContextRevisionSet bootstrap → relevant knowledge and source-of-record references → claim/fence → CODE/IMPACT/SEARCH → verified edits/tests → finding + evidence → structured handoff → new agent principal + claim → propose durable knowledge → review → managed-Git publish → next bootstrap`.

### S3 backlog

- [x] S3.1 Choose a realistic two-agent code-change task involving a ticket, repository and at least one approved engineering rule. Distinct agents must have distinct principals and bounded actions.
  - Run on 2026-12-12 in [two-agent handoff evaluation](two-agent-handoff-evaluation.md#two-agents-on-a-real-code-change-s31-2026-12-12): ticket WEBHOOK-219 split between two agent principals on a real repository, with approved webhook and engineering rules, superseded traps and a restricted vault. The result passed 17/17 hidden acceptance checks. Fencing, scope and review held. The run exposed and fixed cross-vault indexing and a handoff inbox without the claim's fencing token.
- [x] S3.2 Bootstrap both agents against revision-controlled authorized context, including work, knowledge and source-of-record refs. Verify stale/revoked credentials fail.
  - Evidence: `bootstrap-context.integration.test.ts` (principal-aware authorization revision, policy drift, pinned revision conflicts), `security.integration.test.ts` (revoked tokens, revoked vault grant does not replay a write), `owner-corpus-http-evaluation` (revoked membership fails closed); the S3.10 live run bootstrapped both agents from one session with work, knowledge and ticket refs.
- [x] S3.3 Confirm non-overlapping claims succeed; overlapping claims, expired fences and stale owner retry fail deterministically.
  - Evidence: `workspace-coordination.integration.test.ts` — overlapping work keys and path prefixes return `WORK_CLAIM_OVERLAP`, a stale fence or non-owner handoff, heartbeat or release returns `WORK_CLAIM_FENCE_STALE`, a revoked session is `SESSION_NOT_FOUND`, and a crash before the coordination event commits rolls the claim back.
- [x] S3.4 Capture structured handoff: goal, completed work, changed resources, remaining tasks, blockers, test outcomes, evidence references, open questions and revision pin.
  - Evidence: the structured handoff carries summary (goal), completed, remaining, blockers, changed resources, evidence refs, test outcomes, questions and the pinned context revision; a handoff without a pin is `CONTEXT_REVISION_PIN_REQUIRED`. Test outcomes were added for this item; `workspace-coordination.integration.test.ts` checks every field in the stored event, the receiver's inbox and the import.
- [x] S3.5 Resume with another agent without prior transcript; check that no hidden message history or blanket context grant is required.
  - Evidence: a fresh receiver session imports the handoff from its inbox by event id, idempotently, with no transcript (`workspace-coordination.integration.test.ts`); in the S3.10 live run agent B resumed completely from its BRIEF bootstrap alone.
- [x] S3.6 Run a concurrent publication/revision change and ensure strict agent operations detect drift and rebootstrap rather than mix revisions.
  - Evidence: claim and handoff operations assert the session's context revision is current; drifted or unpinned sessions get a typed conflict (`bootstrap-context.integration.test.ts`), and the import reports `revisionMismatch` between source and receiver pins.
- [x] S3.7 Validate governance: agent-origin finding cannot self-publish as a rule, must preserve source and review; approval refreshes index and packet for next participant.
  - Evidence: `governed-product-flow.integration.test.ts` coordinates two agent principals, denies agent approval and publishes only by human review, and keeps agent suggestions non-authoritative until publication; in the S3.10 live run the approved decision was the top hit for the next participant within seconds.
- [x] S3.8 Investigate duplicate orchestration between API, Web and MCP. Move business actions into existing application boundary and remove obsolete route logic in cutover; preserve API contracts.
  - Evidence (2026-12-12): MCP depends only on `@akp/contracts` and `@akp/observability`, Web on no internal package; neither opens a database or imports persistence, application or retrieval code, so every business rule runs once, in the API. Of the 50 MCP tools, 49 make one API call; `akp_view_source_page` makes two (document evidence, then the source page), each authorized by the API. `scripts/validate-module-boundaries.mjs` now enforces the client dependency lists, so a client cannot grow its own business layer. No route logic needed moving.
- [x] S3.9 Exercise worker restart, replay/idempotency, offline drafts and recovery of queued handoff/coordination messages.
  - Evidence: `packages/postgres/test/outbox.integration.test.ts` recovers an event leased by a worker that died, fences the old worker and quarantines poison work, and keeps causal order across retry, quarantine and expired parent leases; `context-fabric` tests reconcile offline drafts without last-write-wins and without one session reading another's; `workspace-coordination.integration.test.ts` rolls back a claim whose coordination event never committed, and now restarts the API between a queued handoff and its import: the receiver finds it in the inbox of the new instance with every structured field and imports it idempotently.
- [x] S3.10 Pair with manual workflow (ticket + Markdown vault + copied prompt) to measure resume completeness, context re-entry time, token cost, unauthorized exposure and documentation freshness. Measured 2026-12-09 in [two-agent handoff evaluation](two-agent-handoff-evaluation.md): both resumed completely; AKP alone kept the restricted report out, marked the stale note superseded, required review and fenced the first agent; the manual folder cost under a third of the characters on seven documents. Six defects the run exposed are fixed.

### S3 gate

All steps succeed with independent principals; wrong principal cannot release/heartbeat claim, stale context cannot mutate strict workflow, second agent has complete bounded task state, and approved docs become retrievable at a pinned current revision. Same-version API/MCP/Web behavior verified without duplicate business authority.

## H. Stage S4 — Remove unsupported optional capabilities and harden licensing

**User-facing promise:** a small supported installation with predictable dependencies; all extra providers exist only when useful for a supported journey and fully licensed for the deployment.

### S4 backlog

- [x] S4.1 Inventory **actual runtime activation** from safe counters/config audits, not only `requirements/pyproject`, source adapter classes or CI mocks. Observe provider selection frequency, failure/fallback, per-document type and cost without retaining private content.
  - Evidence (2026-12-13): [provider activation](provider-activation.md). `@akp/observability` counts selection, failure and fallback per provider class and provider label for extraction, OCR, NLI/QA, Reader, translation and query transforms, the cross-encoder reranker, graph, community, PPR, multi-vault federation, the code graph and model routes; labels outside a short-name pattern become `unlisted`, so no text, path, URL, key or identity is kept (`packages/observability/test/provider-activation.test.ts`, `apps/api/test/provider-activation.test.ts`, `apps/worker/test/extraction-activation.test.ts`). Per-document-type extraction counts come from the existing `ingest_job_events` journal through `readExtractionProviderActivation` (`packages/postgres/test/extraction-provider-activation.integration.test.ts`, runs with a database). Both are served by `GET /v1/operator/health` and the Web health page. Cost: every provider in the default profile is local; hosted routes appear under their own labels. Limits: API counters are per process; worker and indexing counters reach operators only through an OpenTelemetry exporter.
- [x] S4.2 Record which current team/deployment explicitly uses Marker, Chunkr OSS/cloud, Docling, OCR, Graphify, NLI/QA, translation, graph community/global, federation and remote model routes.
  - Evidence (2026-12-13): `scripts/report-deployment-provider-usage.mjs` generates the record from configuration, the extractor's installed adapters and the operator counters, printing names and counts only (`scripts/report-deployment-provider-usage.test.mjs`, run in CI). The [recorded state](provider-activation.md#recorded-state-repository-default-configuration) for this repository's default configuration: every optional provider is off; Tesseract OCR is in the default extractor image and Docling is not installed; Marker and Chunkr no longer exist; graph, community, PPR and federation use depends on data and requests and shows in the counters. A team deployment produces its own record with the documented command and keeps it outside Git; none was read for this record.
- [x] S4.3 For parser overlap evaluate deterministic/Tesseract/Docling/Marker/Chunkr on the _same_ controlled documents: page integrity, CER/WER for scans, table cells, equation loss, source locators, cost, p95 latency, network residency and failure transparency.
  - Evidence (2026-12-13): deterministic, Tesseract and Docling ran on the same 64 controlled files (digital PDF, DOCX, scanned PDF and pages, diagrams) with exact references; word recall, WER/CER, table cells, page integrity, locators, latency, residency and failures are in [the parser comparison](document-intelligence-parser-comparison.md). Marker and Chunkr were retired first (S4.6) and are not compared.
- [x] S4.4 Audit **separate licenses for code, weights, models, downloaded datasets and SaaS plans**; record version, license ID/URL, commercial/network/copyleft obligations and source residency. Do not equate optional adapter availability with permission to redistribute weights.
  - Done on 2026-12-13 in the [third-party license audit](third-party-license-audit.md). Evidence: all 148 locked extractor distributions looked up at their exact versions on PyPI; `pnpm licenses list --prod` over the frozen lockfile (446 packages) plus Linux binaries on the npm registry; every pinned model commit read through the Hugging Face Hub API (base models where a conversion declares none); Docling's own model choices read from its v2.124.0 source; Debian 13 copyright files for Tesseract, Poppler and FFmpeg; and the hosted providers' terms pages. No weights or datasets are committed or baked into images; operators download them. Findings needing owner action: AKP's own code has no license; the extractor image ships GPL `poppler-utils` and `ffmpeg` (source offer needed when distributed); MinIO is AGPL-3.0 (used unmodified); the Linux `docling` extra pulls NVIDIA proprietary CUDA wheels; five ONNX conversions declare no license of their own (bases are Apache-2.0 or MIT, marked UNVERIFIED); `gemma3:4b` and `llama3.2:3b` are custom-licensed and appear only in studies; the Gemini unpaid tier may use submitted content. Release follow-ups are listed in the audit; the risk decisions taken on 2026-12-13 (proprietary license, third-party notices, pinned model downloads, `docling-cpu` as the only documented Docling profile, Gemini unpaid tier excluded for private content) are recorded in its risk section.
- [x] S4.5 Keep at most one preferred provider per validated class, plus a necessary deterministic/fail-closed alternative. OCR may require Tesseract when structural extraction is unavailable; do not silently turn off OCR to avoid licensing.
  - Evidence (2026-12-13): one preferred provider per class from the measured comparison — deterministic for digital PDF and DOCX, Tesseract for scans, Docling opt-in for structured tables and diagrams — which is the routing the registry already applies; OCR stays on Tesseract (Apache-2.0). See [the parser comparison](document-intelligence-parser-comparison.md).
- [x] S4.6 Retire unused Marker/Chunkr or other providers only after tracing CLI/API schema, registry routing, Docker profiles, tests, docs, configs and deployed consumers. In one cutover delete the adapter/runtime module, dependency extra, registry option, public flags, docs and invalid tests. Include upgrade notes if contracts changed.
  - Done for Marker and Chunkr on 2026-12-12 by the owner's decision (no deployment used them; Marker's GPL code and restricted weights, and Chunkr cloud sending documents off-host, were not wanted). One cutover removed the adapters, the `marker` and `chunkr` extras (31 packages left the extractor lock), their registry options and routing, the Chunkr webhook, the extractor's provider-task journal, the API's `/internal/provider-tasks` route and its OpenAPI entry, the operator view's `providerTasks` and the Web job panel that showed it, the benchmark scripts' references and their tests; upgrade notes are in the changelog. Docling is the structured provider and Tesseract the deterministic OCR fallback.
- [x] S4.7 Require explicit real-sandbox evidence for live Jira/Linear promises. Simulated CI validates semantics only; keep read-only contract and provider-owned ticket lifecycle until authorized write-back has a concrete user journey.
  - Evidence 2026-12-14: [live sandbox evidence](../guides/connector-contract.md#verified-against-live-providers) for first sync, edits, deletion (withheld/tombstone) and restore against owner Jira Cloud and Linear sandboxes; four defects found live and fixed. Write-back has its journey now and is tracked as its own item.
- [x] S4.10 Governed ticket write-back to Jira Cloud and Linear (owner decision 2026-12-14). Journey: (1) an agent **claims** AKP work linked to an external ticket → AKP moves the ticket to the provider's in-progress category; (2) a **handoff** on that work → AKP comments the handoff summary on the ticket, bounded, sanitized and attributed to AKP and the agent principal; (3) a **verified completion** (work completed with evidence) → AKP proposes closing the ticket (done category), executed only after a human approves in the console/API. Rules live in application/domain code: off by default, enabled per connector with a separate write credential reference (the read path stays read-only), declared capability `BOUNDED_ACTIONS` only while enabled; per-vault/per-agent-principal policy for COMMENT, TRANSITION and CLOSE (default REQUIRE_APPROVAL, CLOSE never ALLOW in v1); durable idempotent write intents with attempts, provider response codes and audit; dry-run shows the exact provider request; re-read before writing and record `CONFLICT` on a moved, reassigned or already-done ticket; no write derived from ticket text. Evidence required: simulated tests for policy, conflict detection, sanitization, idempotency, both providers' request mapping and the Postgres lifecycle (claim → transition, handoff → comment, completion → approval → close), **and** a live sandbox run against a real Jira and Linear project before claiming live write-back.
  - Evidence 2026-12-14: simulated suites (contracts 20, worker providers 11, worker and API Postgres lifecycle) and a [live sandbox run](../guides/connector-contract.md#governed-ticket-write-back) on owner Jira Cloud and Linear projects: transition, handoff comment with marker re-read and approved close succeeded on both; a re-run on a closed issue recorded the expected conflict and skip, and exposed a comment-on-closed-ticket gap that is now a conflict.
  - Implemented 2026-12-14 ([connector contract](../guides/connector-contract.md#governed-ticket-write-back), migration 111): simulated unit and Postgres lifecycle tests pass, including conflict, dry-run, disabled-connector, unverified-completion and crash-retry idempotency cases, plus the operator API's human-only approval. Open until the live sandbox run (`scripts/ticket-write-back-live-check.ts`) passes on the owner's Jira and Linear sandboxes.
- [x] S4.11 Governed write-back for GitHub issues and pull requests (owner decision 2026-12-14), after the read-only GitHub connector has live sandbox evidence. Same journey and controls as S4.10: a handoff comments the summary on the linked issue or pull request, labels reflect AKP work state, and closing an issue requires human approval; off by default, separate write credential (fine-grained token with Issues and Pull requests read/write) distinct from the read credential, per-action policy, durable idempotent intents, dry-run, re-read conflict detection, no write derived from issue or pull request text. AKP never pushes code, commits or branches; agents keep doing that with their own tools. Evidence: simulated tests plus a live run on the owner's sandbox repository.
  - Simulated evidence done (2026-12-20, migration 116): one implementation with Jira and Linear (same intents, policy, approvals, conflict check, dry-run, marker, audit); claim → configurable in-progress label (created when missing if the token may, else `FAILED GITHUB_LABEL_CREATE_FORBIDDEN`), handoff → issue/PR comment with mentions and issue references neutralized, approved completion → issue closed as completed, pull request only relabeled (never closed or merged); Bearer-only separate write credential and label validation at configuration; rate limits retried after the provider's wait. Covered by adapter unit tests with an injected transport, a Postgres lifecycle test with a simulated GitHub (issue and pull request) and the API configuration test ([GitHub write-back](../guides/connector-contract.md#github-write-back)).
  - Live evidence 2026-12-20 on the owner's sandbox repository with a separate fine-grained write token: on an open issue, claim added `akp:in-progress` (label created, 200), the handoff comment posted (201) and was found on re-read (retry skipped), and the approved completion closed the issue (200); on an open pull request, the same label and comment, and completion only replaced the label with `akp:done` — the pull request stayed open and unmerged. Two follow-ups recorded: swap the in-progress label on issue close, and count an open pull request labelled completed as DONE. Both done 2026-12-20 (simulated tests).
- [x] S4.12 Team governance policies and requested ticket actions (owner decision 2026-12-20): every governance restriction is a per-vault/per-agent policy with a secure default, and principals may request issue creation, pull request reviewers, merge and close ([connector contract](../guides/connector-contract.md#requested-actions), migration 118). Supersedes the "CLOSE never ALLOW" and "never closes or merges a pull request" limits of S4.10 and S4.11.
  - Approving a proposal of the agent's own owner is a separate policy, `REVIEW_SELF_APPROVAL` (default DENY, migration 119); the quorum counts one approval per owner.
  - A person approving a proposal they or their agents wrote is a third policy, `REVIEW_PERSON_SELF_APPROVAL` (owner decision 2026-12-20, default ALLOW, migration 120). While denied it also binds that person's agents: the stricter rule wins.
  - Implemented 2026-12-20 with unit and Postgres integration tests on simulated providers. Open until the requested actions run live on the owner's sandbox repository (`scripts/ticket-write-back-live-check.ts --steps create-issue,request-reviewers,merge,close-pr`).
  - Partial live evidence 2026-12-20 on the owner's GitHub sandbox: governed issue creation succeeded (201), and closing that issue replaced `akp:in-progress` with `akp:done`. The idempotency marker was not yet listed right after creation; two timed creations were listed after 2.1 s and 4.5 s, while a retry waits at least 30 s (120 s after a lost worker), so a retry finds the marker.
  - Live evidence 2026-12-20, completed on the owner's sandboxes. GitHub: a reviewer was requested (201), a clean pull request was squash-merged at the head commit read (200; a repeated merge was skipped as already done), and another was closed without merging. Linear and Jira: an issue was created, moved to in progress and closed on each, and its idempotency marker was found afterwards. The run exposed two defects the simulations missed, both fixed with regression tests: a Linear team key was passed to a filter that accepts only the team id, and the default Jira issue type `Task` does not exist in a site in another language (now resolved per project before sending, failing as `JIRA_ISSUE_TYPE_NOT_AVAILABLE` with the names that exist).
- [x] S4.8 Evaluate `Community/PPR/GLOBAL/DRIFT` and federation on real relevant questions. If no measured incremental benefit over hybrid base, retire product surfacing instead of preserving permanently mounted “optional” complexity.
  - Measured 2026-12-13 ([seventh sealed set](rag-capability-review.md#seventh-sealed-set-the-document-graph-and-communities-s48-2026-12-13)): the document graph, once populated, and communities give no retrieval benefit on development or sealed questions.
  - Measured 2026-12-20 ([ninth sealed set](rag-capability-review.md#ninth-sealed-set-the-entity-graph-on-multi-document-questions-s48-2026-12-20)): the entity graph raises passage recall@10 of multi-document questions from 0.507 to 0.538 (p = 0.036); not measured on ordinary lookups, in Spanish or for answer correctness.
  - Owner decision 2026-12-20, done: the entity graph is a beta option per knowledge base, off by default; document relations left ordinary ranking and stay for navigation, lineage, supersession, conflicts and impact analysis. Federation stays, off unless configured: it is a reach feature and has not been measured for ranking.
  - Done: document communities as a ranking channel (`COMMUNITY`), PageRank over documents (`GRAPH_PPR`) and the LOCAL/GLOBAL/DRIFT/ASSOCIATIVE modes are removed from the planner, policy, engine, benchmark matrix and telemetry. Measured on their own on 300 multi-document questions ([evidence](rag-capability-review.md#document-level-graph-modes-measured-on-their-own-s48-2026-12-20)): GLOBAL lowered recall@10 from 0.521 to 0.391, DRIFT had no measurable effect (0.520), and PageRank over documents changed the first 10 of only 7 questions (0.517). Personalized PageRank itself stays because the entity graph uses it.
- [ ] S4.13 Overview answers from entity-graph themes (owner decision 2026-12-20, roadmap point 2 of the entity graph next steps): themes detected over entity facts at two levels, one model-written report per theme whose statements name their supporting passages, an explicit OVERVIEW answer mode that cites only original passages, per-caller filtering where a statement needs every supporting document readable, off by default and labelled beta.
  - Implemented 2026-12-20 (migration 122, contracts 0.11.0) with unit and Postgres integration tests on a fake model, including a restricted document that is the sole source of a theme. The document community index is removed; the entity themes are the only community index.
  - Measured and not recommended; it stays an off-by-default beta ([measurement](rag-capability-review.md#overview-answers-from-entity-themes-s413-2026-12-20), 2026-12-20, rule hashed before the run): OVERVIEW abstained on 17 of 36 questions and STANDARD on 1, so it cannot be more comprehensive; the blind judges were not run and answer quality was not judged. Access passed: 71 citations and 396 statements, 0 violations. In 16 of the 17 abstentions no theme matched: the anchor is in no theme (facts from at least two documents are required) or only in themes beyond the 200-report cap. Open for an owner decision.
- [x] S4.9 Graphify remains an isolated CODE feature if used for impact; do not route ordinary document questions through code graphs and do not mislabel Graphify “knowledge graph retrieval”.
  - Evidence (2026-12-13): Graphify is wired only in `packages/project-adapter` (adapter), `apps/worker/src/code-graph-refresh.ts` (refresh), `scripts/verify-restored-derived-context.ts` and the CI provider job; no code, API/MCP description, Web page or doc calls it knowledge-graph retrieval. Search and Context used to read the project's CODE graph nodes and paths for every project-scoped request before planning, even when the plan never ran the `code` channel; the lookup now runs only when the `code` channel executes (`readCodeChannelRows`), and readiness reads only the graph catalog. `apps/api/test/project-code-isolation.test.ts` shows ordinary document questions plan no `code` channel and make no code-graph node or path read, while a `PROJECT_CODE` question reads it once. See [Code Context](../guides/code-context.md#separate-from-document-retrieval).

### S4 gate

No abandoned runtime adapter or dangling optional config appears in the shipped artifact; optional environments report exactly configured capabilities; no undisclosed cloud transfer; licenses reviewed and attributable to exact installed versions; defaults become smaller, and real user journeys remain covered.

## I. Stage S5 — Consolidation, architecture enforcement and release

**User-facing promise:** clear ownership, small public surface, one implementation per behavior and a maintainable product release.

### S5 backlog

- [x] S5.1 Re-run `scripts/report-architecture-inventory.mjs`, compare S0 large-file/modules/export candidates and identify which deep coupling was actually removed. Do not judge success only by fewer lines.
  - Evidence (2026-12-14): the reporter re-run on `c2e1552e` reproduces the S0 figures (518 files, 197,522 lines, 54 large files, 566 candidates); this branch has 805, 269,100, 63 and 781. The [comparison](runtime-hygiene-inventory.md#s51-comparison-with-the-s0-baseline) measures coupling, not size: API `.query(` call sites outside tests 261 to 16 (routes 235 to 0), the projection rebuild moved from the API to `@akp/indexing`, Marker and Chunkr gone from runtime source, internal package edges 49 to 44, and the temporal truth path check now uses the shared vault rule. The CLI client no longer imports a database package; its three database files are the separate `akp-operator` entry point (S5.5). It lists what remains with an owner: the vault importer's projection writes, two knowledge-unit writers, the review publication flow in a route, truth rules in the persistence adapter, worker SQL and the contract surface.
- [x] S5.2 Decompose `apps/api/src/routes/search.ts` by explicit responsibilities and tested operations, not mechanical file-size fragmentation. Auth/revision guard remains in application/API, pure ranking in retrieval, SQL in postgres; remove old route logic after migrating tests.
  - Evidence (2026-12-13), channel SQL: every query of the retrieval engine moved from `apps/api/src/retrieval/query-knowledge.ts` (3,136 to 2,221 lines) into `@akp/postgres` behind typed functions over one `KnowledgeRetrievalScope`, one channel group per commit: index revisions, query-variant trace and hit hydration (`21e227f4`); exact, lexical and BM25 (`96321312`); embedding generations and vector (`49acdba2`); context-pack, raw-source and project code (`9646b7f5`); typed graph, path documents and community routing (`3f92c056`). The engine keeps planning, truth filtering, path validation, PPR, fusion and admission wiring. SQL text is unchanged: every moved query matches the one it replaced, and the queries captured from 19 Search, Context and retrieval integration suites (1,854 queries, 47 distinct texts) are identical before and after, parameters included apart from per-run fixture names. `packages/postgres/test/knowledge-retrieval.test.ts` covers the scope predicates and parameter binding. Not done, so the item stays open: index readiness and warm-up, as-of reads, persisted packet revalidation, the visual page channel and several routes still issue SQL from the API; see the [runtime hygiene inventory](runtime-hygiene-inventory.md#channel-sql-in-akppostgres).
  - Evidence (2026-12-13), retrieval-layer SQL: `apps/api/src/retrieval/` issues no SQL. Index readiness, warm-up and generation readiness moved to `knowledge-retrieval-readiness.ts`, as-of reads to `knowledge-retrieval-as-of.ts`, the visual page channel to `knowledge-retrieval-visual.ts` and the stored ContextPacket, continuation and current-document reads to `context-packets.ts` (`index-readiness.ts` 480 to 450 lines, `as-of.ts` 436 to 425, `context-snapshot.ts` 201 to 170, `visual.ts` 199 to 171). Every moved query is byte-identical to the one it replaced. Routes: `search.ts` now issues no SQL (its index read uses the existing `readVaultIndexRevisions`, a whitespace-only text difference); the three copies of the index-with-community read in `context.ts` became one `readVaultIndexRevisionsWithCommunity`; the stored packet and continuation reads of `context.ts` and the lookups of `source-screening.ts` and `source-classification.ts` moved into `@akp/postgres` (route query call sites 290 to 280). A capture of every query sent during 25 Search, Context, answer, as-of, visual, security and source-upload integration suites (6,642 queries; 2,505 from Search, Context and the retrieval modules) matches before and after: same query texts and counts once whitespace is collapsed (raw texts differ only in the three merged index reads), and the same parameters once random fixture ids, timestamps, timings and one token count over random fixture text are masked. Not done, so the item stays open: `context.ts` still issues 13 queries (session and object-reference scope, principal state, reasoning trace write and verify, conflict members and counterparts, detail read, and the five statements of the packet persistence transaction), and 23 other route files issue SQL; see the [route SQL inventory](runtime-hygiene-inventory.md#route-sql-still-in-the-api).
  - Evidence (2026-12-13), route SQL: `apps/api/src/routes/` issues SQL only in `provider-tasks.ts` (13 call sites, replaced separately); the other 23 route files went from 267 query call sites to none (route total 280 to 13). Their queries are typed functions in `@akp/postgres`, one module per domain (`review-records.ts`, `operator-records.ts`, `knowledge-records.ts`, `knowledge-governance.ts`, `audit-export-records.ts`, `ingest-jobs.ts`, `schema-dry-runs.ts`, `code-knowledge-links.ts` and others, listed in the [route SQL inventory](runtime-hygiene-inventory.md#route-sql-still-in-the-api)), with one commit per domain. Transactions keep their boundaries through a shared `withPostgresTransaction` or a repository function that owns the whole transaction, and validation that ran inside a transaction still does. Query text is byte-identical, except where several route copies of one statement became one function; those differ only in whitespace. A capture of every query sent during 54 API integration suites has 14,271 queries before and after, with the same statements and counts per suite once whitespace and inlined random fixture ids are masked, and the same parameters apart from random fixture data and timings. Two error paths changed: a session promotion whose transaction cannot connect or roll back now answers 409 after rejecting the unattached review instead of 500, and publication reconciliation releases its connection before it reads the latest review state.
- [x] S5.3 Review large temporal, graph, assurance, vault importer, review, session and indexing files with the same owner map. Prioritize documented duplicate behavior or violated domain boundaries over line count.
  - Evidence (2026-12-14): the [review](runtime-hygiene-inventory.md#2-large-module-review-against-the-owner-map-s53) fixed two provable problems. `e30cf008` moved the API's full projection rebuild into `@akp/indexing`, deleted the API wrappers around `rebuildManagedRelations` and `synchronizeManagedPaths`, and shares one vault scope guard and index status rule with the incremental indexer; the indexing unit and integration suites and five API integration suites pass. `ead4df7c` replaced the temporal truth store's own prefix check, which accepted `security/../finance/plan.md` under `security`, with `pathMatchesVaultPrefix`; a new test fails on the old code and passes on the new. Each other file is recorded with the reason it stayed: two unit writers with different rules, the importer's projection writes, truth rules in the adapter, the documented graph contract mirror, the review flow in its route and three diverging `authorizedSession` guards whose response codes belong to S5.6.
  - Evidence (2026-12-14), importer: `a0e80c9d` removed the third `knowledge_units` writer. `importVaultReadOnly` calls `writeKnowledgeUnits` of `@akp/indexing` once over the vault after tombstoning removed files; the link parsers moved to `@akp/retrieval`, so the package edge now runs from `@akp/vault-importer` to `@akp/indexing` without a cycle (`pnpm boundaries`). `packages/vault-importer/test/knowledge-unit-writer-parity.integration.test.ts` asserts that a rebuild of an imported vault writes the same unit rows as the import and fails on the previous importer. See the [runtime hygiene inventory](runtime-hygiene-inventory.md#2-large-module-review-against-the-owner-map-s53).
- [x] S5.4 Inspect source-level exported symbols with TypeScript references, public re-exports, reflection and downstream contract consumers before deletion. The S0 identifier-only report is **candidate-only**; no bulk prune.
  - Evidence (2026-12-14): every one of the 566 S0 candidates was checked against all tracked files (source, tests, scripts, `contracts/`, docs, eval packs), its uses in its own file and its role; the [decision table](runtime-hygiene-inventory.md#3-unused-legacy-code-and-exports-s54) accounts for all 566. 19 unreferenced symbols were deleted in five commits (`0c74e167`, `92a9d6e6`, `13ef15dd`, `fc3f974e`, `69ecaab7`), including the four S0 examples and three compatibility aliases, and 9 app-internal helpers lost their export (`35ca9df8`). `localGitSourceConnector` stays as the git-store port conformance check. 426 signature types, 39 in-file values, 51 symbols used by scripts, the knowledge-profile JSON schema or docs, and 6 referenced from code stay; narrowing package surfaces is left to S5.6.
- [x] S5.5 Consolidate operational CLI database dependencies via a deliberate administrative application boundary. If an operation intentionally requires local DB, document that as a separate operator entry point rather than pretending it is an HTTP-only client. Remove superseded implementation after tests.
  - Evidence (2026-12-14, `e6b4d1d8`): the `akp` client (`apps/cli/src`, outside `operator/`) imports no database package and never reads `DATABASE_URL`; `vault register` calls `POST /v1/vaults` and the DB-backed `vault list` gave way to `akp vaults`. Migrations, bootstrap token provisioning, read-only vault import/status/diff, vault membership bootstrap, terminal reconciliation and doctor live only in `akp-operator` (`apps/cli/src/operator/`), which requires an explicit `DATABASE_URL` and refuses a non-loopback host without `--allow-remote-database`. The migration runner (`applySchemaMigrations`) and token insert (`provisionConfiguredApiToken`) moved into `@akp/postgres`; `scripts/migrate.ts` and `scripts/provision-local-token.ts` are deleted and every workflow, compose file, script and guide was migrated. `cli-client-must-use-api` (severity error) in `dependency-cruiser.cjs` fails `pnpm boundaries` on a client import of `@akp/postgres` (checked with an injected import). Tests: `apps/cli/test/operator-entry-point.test.ts` (guard, token scopes, reconciliation input, registration body, client import scan, refusal before connecting), `packages/postgres/test/schema-migrations.integration.test.ts` (no-op verify, edited-migration refusal, token restore) and `apps/api/test/vault-registration.integration.test.ts` (403 without admin; 201, registrant access and `vault.register` audit). On a fresh disposable database `akp-operator db migrate` applied all 106 migrations and a second run applied none; `token provision`, `vault import` (now reporting `vaultId`), `status`, `diff`, `grant-access` and `doctor` ran against it, and `akp vaults`/`akp vault register` ran against an API on it; `pnpm test:mcp` passed against that API. Decision table and operator runbook: [public surface review](public-surface-review.md), [local operations](../runbooks/local-operations.md#operator-entry-point). Remaining: `pnpm backfill:source-markdown` still runs from `scripts/` because it reuses `apps/worker/src/document-artifact.ts`; it moves once that module is in a package.
- [x] S5.6 Review public API/MCP action naming, request/response schemas and user-facing docs together; remove abandoned legacy flags and duplicated response shapes by a versioned release, not by indefinite alias retention.
  - Progress (2026-12-14, `f95ab10f`, `e6b4d1d8`): the review and its decision table are in [public surface review](public-surface-review.md). Contract 0.3.0 (OpenAPI, AsyncAPI, MCP tool contract and MCP server together) removes the legacy handoff `note` (now 400 `HANDOFF_NOTE_UNSUPPORTED`; covered in `workspace-coordination.integration.test.ts`), and the CLI drops `audit export-vault`, `export manifest`, `evidence export` and positional `eval compare`, with changelog upgrade notes. Not ticked: the legacy candidate mode of `POST /v1/schema/dry-run` (`candidateVersion`, `requiredFrontmatterFields`, `allowedTypes`) is still used by `akp schema dry-run` and stored dry-run records, and MCP names that misdescribe their action (`akp_validate_draft`, `akp_export_audit_bundle`, `akp_ingest_status`) are recorded but not renamed.
  - Evidence (2026-12-14, contract 0.4.0): `POST /v1/schema/dry-run` accepts only a complete `profile`; the candidate-schema mode is gone from the route, `@akp/postgres` (`insertSchemaDryRun` deleted) and OpenAPI, and a request that still sends `candidateVersion`, `requiredFrontmatterFields` or `allowedTypes` gets 400 `SCHEMA_CANDIDATE_MODE_UNSUPPORTED` instead of being silently reinterpreted. `akp schema dry-run` takes `--file <profile.json>` and shares one implementation with `akp profile dry-run`. Stored legacy dry runs are kept unchanged: their only reader, the audit export, does not depend on the removed request shape, so no data migration is needed. `apps/api/test/schema-profile-governance.integration.test.ts` checks the three refusals, the missing-profile refusal and that a stored legacy row still appears in the audit export records; the security suite's corpus-immutability check now runs a profile dry-run. `scripts/validate-contracts.mjs` fails if the removed fields reappear. OpenAPI, AsyncAPI, the MCP tool contract and the MCP server are 0.4.0 together, with changelog upgrade notes. The four misnamed MCP tools keep their names by owner decision, recorded in the [public surface review](public-surface-review.md).
- [x] S5.7 Verify dependency lockfile alignment, license/SBOM, secret scan, contracts, docs, code format, package boundaries, typechecks, lint, unit/integration/browser/MCP tests, migration upgrades, rebuild after restore and real Team Node.
  - Evidence (2026-12-22, `chore/retire-marker-chunkr`, contracts 0.11.0, migrations to 123): run locally on disposable infrastructure, one heavy step at a time, and in clean-checkout CI on the same tip (`ci`, `recovery`, `team-node`, `federation-two-node` and the benchmark workflows green).
    - Static gate: `pnpm install --frozen-lockfile --strict-peer-dependencies`, `pnpm audit --audit-level high` (after raising the Vite floor to 8.1.7), `pnpm sbom:generate --check-audit`, `security:secrets`, `format:check`, `contracts:validate`, `docs:validate`, `hygiene:validate`, `retrieval:generality:validate`, `pnpm build`, typecheck, lint and `pnpm boundaries` pass; every package's unit tests pass.
    - Integration: all 109 `*.integration.test.ts` files across postgres, vault-importer, indexing, compiler, project-adapter, worker and api, each on a fresh copy of a migrated database. Fixes found on the way: missing Vitest configs for indexing and vault-importer, review decisions taken from a Web session instead of a person's token, the `COMMUNITY_SUMMARY` role and a slow self-approval test's limit.
    - Browser: `scripts/browser-e2e.test.mjs` passed 26 of 26 steps twice in a row, including a scanned PDF read by Tesseract OCR with its passage highlighted, a kind proposed by the worker's classification pass, both self-approval team policies, every main page within a 320 px screen with the menu named by its visible text, and the WCAG 2.2 AA scan of fifteen pages. Fixes: the analysis pass now also runs after a drain that reaches its deadline, wide tables, KPI cards, help bubbles and the home page no longer widen a phone screen, and the team policy checkbox has a 24 px target.
    - Runtime and MCP: on a fresh database with the fixture vault granted to the operator token, `pnpm verify:runtime` passed and `pnpm test:mcp` proved every tool path. Fix: migration 123 validates the password hash constraint that 113 left `NOT VALID`, which failed the runtime check on every node.
    - Extractor: `uv sync --locked`, `ruff check`, `mypy app` (17 files) and `pytest` (80 passed, 8 skipped for missing Tesseract and Docling on the host) pass; the Tesseract tests also pass inside the extractor image, and CI runs the full suite with Tesseract and Docling. Fix: the image description tests no longer depend on an installed Tesseract.
    - Upgrade: a database built by `develop` (`2458239c`, migrations to 086) with two imported vaults and the recovery work-state seed was migrated by the current `akp-operator db migrate` (35 applied, a second run applied none). Row counts and column digests of every table that existed before are unchanged; only the three community index tables that 122 replaces with entity themes are gone, and they were empty. `pnpm verify:upgrade-migrations` passed from the frozen v0.3 baseline. Fix: the doctor's parity check and a session's revision check no longer fail on a pinned set without dimensions; dimensions added since pinning now count as changed.
    - Restore then rebuild: `scripts/backup.ps1`, `scripts/verify-restore.ps1` and `scripts/verify-managed-git-restore.ps1` on a seeded managed repository: PostgreSQL restored with 22 durable state tables and the recovery sentinels verified, the Git bundle verified at the same HEAD, 42 MinIO object files restored, and the restored repository re-imported with its graph, code graph (Graphify 0.9.63) and agent context rebuilt and the probe searchable.
    - Team Node: `docker-compose.team-node.yml` built and started (node `team-node-s57`); two people added with `akp-operator user add`, granted a vault and given passwords. `scripts/verify-team-node.mjs` passed. Both signed in, shared one work session and each issued their own agent; one agent claimed a task, a contested claim got 409, it recorded a finding and handed the task over, its old fence was refused, the other agent found the handoff in its inbox, proposed the rule and released the task; an agent credential could not approve, the review named the proposing agent and its owner, the other person approved, the commit landed in the shared managed repository and the first agent found the rule through Search. A second node with another identity refused to start against the same database. Fix: the image now creates the managed repository directory owned by the service user, without which the first publication failed with `Permission denied`.
- [x] S5.8 Audit data migration and rollback by restoring/rebuilding from authoritative Git/raw bytes/work tables. A rollback must not require leaving dual writers alive indefinitely.
  - Evidence (2026-12-14): on a fresh database migrated with `akp-operator db migrate` (106 migrations; a second run applied none), an imported vault (superseded edition, wikilink, a file removed before re-import) and a managed vault published through Git and the incremental indexer (superseding edition, frontmatter-attributed extract, note attributed only by its publication's source) were seeded with work state: a claim handed off between two participants, a connector with an object and a tombstone, and a `WITHHELD` classification and screening. The backup followed `scripts/backup.ps1`: `pg_dump -Fc --exclude-table-data=repository_publication_locks` (617,699 bytes) and `git bundle create --all` (verified). Following `scripts/verify-restore.ps1`, the dump was restored with `pg_restore --no-owner` into a new database (106 migrations, no publication locks) and the bundle cloned (`fsck` clean, HEAD equal). The restored database matched the source exactly for units, relations, vectors, index marker, communities and 13 work tables (row-set digests), and the 4 managed documents matched their files at the bundle HEAD. Every derived projection of both vaults was then deleted and rebuilt as the runbook does (re-import, `rebuildManagedRelations`, `rebuildSpaceProjections`): 17 units, 3 relations, 7 vectors, 4 communities with their members and the index markers came back identical, and no work table changed. The audit found one gap: a rebuild took a note's publication source only from the units it replaced, so after the units were lost the note lost `source_ids` and `artifact_id`. The unit writer now falls back to the durable publication record (the published review that changed only that document); `packages/vault-importer/test/projection-restore-rebuild.integration.test.ts` reproduces the whole drop-and-rebuild audit and failed before the fix. No rollback depends on a dual writer: units have one writer (`writeKnowledgeUnits`, now also used by the importer), managed relations one (`rebuildManagedRelations`), and publication rollback reuses incremental indexing. The MinIO archive restore was exercised with S5.7; the procedure and the table of authorities are in [local operations](../runbooks/local-operations.md#what-a-restore-rebuilds-and-from-what).
- [x] S5.9 Update README/architecture diagrams/feature status to distinguish: supported default, configured optional, mocked only, measured and unmeasured.
  - Evidence (2026-12-19): [capability status](../status.md#capabilities) classifies every retrieval, extraction, identity, collaboration and connector capability by availability (supported default, configured optional, mocked or simulated only, planned) and evidence (measured with a link to the sealed-set, live or comparison run, or unmeasured). The README diagram, the retrieval diagram in `ARCHITECTURE.md`, the C4 system context and containers ([c4](c4.md), now with the `@akp/retrieval-engine` view), the [module graph](modules.md) and the retrieval and sign-in [runtime flows](runtime-flows.md) carry the same tags; they name the entity graph channel as branch-only and unmeasured, GitHub write-back as planned, and drop Marker, Chunkr and the provider-task callback. Mocked-only items are named: the hosted Writer and hosted classifier and screening arms (stand-in), and OIDC (local test issuer only).
- [ ] S5.10 Obtain explicit owner review for merging the redesigned product or changing default RAG/OCR/model provider. Draft PR #38 cannot substitute a passing architectural gate for retrieval acceptance.

**S5 status (2026-12-14, updated 2026-12-22, branch `chore/retire-marker-chunkr`).** S5.1 to S5.9 are ticked with the evidence above; S5.10, the owner's review, is open. S4.13 is built and measured, and stays open for an owner decision.

- S5.6: ticked. Contract 0.3.0 removed the handoff `note` and duplicate CLI commands, 0.4.0 the schema dry-run candidate mode, 0.5.0 (2026-12-19) the MCP tool `akp_decide_ticket_write_intent`, which no MCP credential could use; the misnamed MCP tools stay by owner decision.
- S5.7: ticked 2026-12-22 after the full gate, an upgrade from `develop`, a restore then rebuild and a Team Node run with two people and their agents.
- S5.8: ticked; the MinIO archive restore was exercised with S5.7.
- S5.9: ticked 2026-12-19; README, architecture, C4, module and runtime-flow diagrams and `docs/status.md` share one capability classification.
- S5.10: open. The owner walks through the console with the [recorrido guiado](../guides/web-walkthrough-es.md) and approves; PR #38 stays open and unmerged until then.
- S4.11 closed with its live run on the owner's sandbox repository (2026-12-20); S2.5, S2.6 and S4.1–S4.12 are closed.

### S5 gate

Source-level architecture reflects the documented module graph, no known critical duplicate authority remains, all active integrations have run-mode/contract/license evidence, backups and upgrade paths are proven, and all supported user journeys run in one reproducible Team Node profile. Unverified features must be removed from the main promise or marked experimental.

## J. Agent execution protocol and handoff contract

### J1. Before editing

1. Read `AGENTS.md`, `README.md`, `ARCHITECTURE.md`, `docs/status.md`, this specification, roadmap, ADRs and security/operations docs.
2. Confirm current GitHub account is `David-std`, remote is `David-std/Architecture-Knowledge-Platform`, branch is expected and PR is draft. Never overwrite or merge another person's work.
3. Read the exact open stage and checkboxes; do not leap to speculative new features because a prototype seems interesting.
4. Draw the **current** data/control flow from source, not from diagrams alone. Show actual callers, DB rows, external endpoints, API/MCP contracts and disabled optional providers.
5. Freeze a minimal behavior test for the specific desired change. Identify tests that do **not** cover it.
6. Record source file owners, impact on private data, license requirements, target metrics and removal/migration obligations.

### J2. During editing

- Make one cohesive change (or documented migration pair) and verify negative cases before moving to the next.
- Keep raw/approved/work/external/derived authority classes separate.
- Do not copy private evaluation text into Git or log output. Do not tune generic RAG heuristics to answer a known holdout query.
- Do not add extra `*Manager` / `*Port` / `*Adapter` / `v2` wrappers just to avoid updating call sites. If old behavior is incompatible, design a bounded migration and delete replaced code.
- Do not introduce another framework, database, semantic model or remote provider unless the stage's benchmark actually needs it.
- Avoid modifying 100 files based on a speculative static warning. Check runtime consumers and local changes first.

### J3. Before reporting success

Always report four distinct statuses:

1. **Implemented** — paths and commit SHA that changed.
2. **Tested** — exact commands, count/result and what they do not test.
3. **Measured** — benchmark, sample size, model/corpus frozen revision, interval and limitations; if absent write `NOT_MEASURED`.
4. **Deployment/CI** — exact pushed SHA, actual workflow status, defaults/merge state and unresolved failures.

Never call simulated integration “live validated” or say `human reviewed` when an AI judged it. A successful unit suite is not product accuracy.

### J4. Per-change removal/migration handoff template

```text
Stage ID:
User journey improved:
Current behavior / owner:
Target behavior / single owner:
Files and downstream consumers:
Persisted state and source-of-truth:
Contracts affected (Web/API/MCP/CLI/DB):
Security/revision/authorization considerations:
Explicit one-time migration/reindex:
Old implementation, flags and tests deleted:
Rollback/rebuild from authoritative data:
Acceptance tests:
Independent baseline and measurement:
Git commit SHA / CI exact-SHA status:
Open risks / next step:
```

### J5. When stopping between stages

Update **both** `docs/architecture/core-redesign-roadmap.md` and the PR #38 checklist. Mark checks only when there is corresponding code/test/measurement proof. Leave the exact next file, command and dependency in the handoff. A locally clean branch or a documentation claim is not evidence that CI finished. Preserve S0 inventory numbers as a comparison baseline without treating them as hard file-count budgets.

## K. Commands and evidence discipline

```powershell
# Identity and worktree
git status --short --branch
git log -1 --oneline
gh api user --jq .login
gh api repos/David-std/Architecture-Knowledge-Platform/pulls/38 --jq '{head:.head.sha,draft:.draft,state:.state}'

# Mandatory architecture and docs
pnpm format:check
pnpm boundaries
node scripts/report-architecture-inventory.mjs > .work/s0-inventory-current.json
pnpm docs:validate
pnpm hygiene:validate
pnpm retrieval:generality:validate

# Project quality
pnpm typecheck
pnpm check
pnpm build
pnpm contracts:validate
pnpm security:secrets

# Stage-specific checks
pnpm --filter @akp/retrieval test
pnpm --filter @akp/api typecheck
pnpm --filter @akp/worker test
# For extraction: uv sync --locked; uv run --locked ruff check .;
# uv run --locked mypy app; uv run --locked pytest

# Clean review and push only after checks
git diff --check
git status --short
```

Long-running integration tests, DB migrations, real provider sandbox runs and A/B inference require isolated infrastructure and shall be triggered only when the stage needs them. Avoid repeated expensive model inference without a decision it will settle. Check GitHub CI and distinguish pending/in-progress from passing.

## L. Open decisions, handoff at S0 boundary

1. **S1 source projection lifecycle:** current fallback makes a full Markdown draft; generative route compiles proposals. Determine the source-faithful representation persistence in both modes before altering lifecycle. No blind data migration.
2. **S2 supported default:** keep `LAYERED` off as default until a new held-out evaluation demonstrates precision/recall/FAR/latency. Existing F3 AI grading explicitly failed numeric acceptance.
3. **S3 priority:** the supported Team Context behavior may already be broad, but value relative to manual vault/issue tracking is not independently demonstrated. Build J3 first, not more event types.
4. **S4 optional adapters:** Graphify CODE is a separate capability; Marker/Chunkr were retired on 2026-12-12 (S4.6); Docling is the structured provider. Jira/Linear simulated-only until live sandbox verification.
5. **S5 legacy removal:** remove obsolete aliases/duplicate code only with complete call-site inventory and one migration; no new permanent compatibility shims.
6. **CI/branch:** PR #38 stays draft until the owner explicitly authorizes merge. If external CI remains pending, mark it pending, not passed.

## M. References and status policy

Authoritative implementation clues: `docs/architecture/runtime-flows.md`; `docs/guides/{workspace-operating-model,team-context,coordination-plane,agent-integration,connector-contract,retrieval-context-engineering,code-context}.md`; `docs/architecture/{ingestion-chunking-audit,retrieval-flow-audit,modules,repository-standards}.md`; `docs/security/threat-model.md`; `docs/runbooks/local-operations.md`.

The spec is intentionally **not** a declaration that all planned capabilities are production-ready. Every stage still needs code-level inspection, targeted tests and separate evidence. Scope reduction is an outcome only when redundant implementations and configuration disappear from the deployed product.
