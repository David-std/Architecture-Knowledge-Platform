# Changelog

Notable user-visible and architectural changes are recorded here. Validation transcripts, CI run identifiers and private recovery metadata are intentionally not part of the changelog.

## Unreleased

- Retrieval lowers documents split into many more units than the other candidates (`documentLengthPrior`, default 0.2, per knowledge base as `hybrid.documentLengthPrior`; 0 restores the previous ranking). On a sealed held-out set lookup R@1 rose from 17/32 to 20/32 and MRR from 0.669 to 0.727 with unchanged near-miss admissions.
- Evolved AKP into a governed enterprise Context Workspace while preserving Git-backed approved Markdown as canonical knowledge.
- Added versioned Knowledge Profiles and a first-party Software Delivery Workspace Profile.
- Added Team Context with independent agent principals, revision pinning, work claims, lease/fencing, structured handoffs, offline snapshots and governed promotion.
- Added a federated multi-graph substrate for epistemic, catalog, code, runtime, temporal, work and community domains without flattening their semantics.
- Added deterministic Code Graph extraction/querying, impact analysis and static/runtime evidence separation.
- Added bi-temporal truth, support-set invalidation and truth-valid retrieval that rejects stale derived evidence before fusion.
- Expanded retrieval with query-shape routing, contextual-chunk evaluation, community/PPR/global/DRIFT modes, reranking, retrieval traces and long-context placement evidence.
- Added bounded typed reasoning plans and a compact agent context façade over the existing governed use cases.
- Added generic connector capability contracts, authenticated connector ingestion, continuous assurance and bounded organization federation.
- Added role-aware model routing and data-residency enforcement, including fail-closed `LOCAL_ONLY` behavior.
- Expanded the human workspace for work, service, agent-session, review, decision, graph, temporal, team and degraded-state workflows.
- Added same-revision capability acceptance, domain-quality, federation, scale/concurrency, agent and release-assurance workflows with explicit limitation reporting.
- Completed the v0.4 product documentation set and strengthened repository hygiene requirements.
- Document-kind proposals (prompt `kind-proposal-v5`) ask for one primary kind first and a second kind only when the whole document also serves that kind or the profile's description allows it; on equal confidence the classifier's own order is kept, so the first label it gave stays the primary. The classification benchmark reports "primary correct" and "exact set" separately.
- Search ranks the lexical hits of a question and its translated variants by each query's own order, so a translation that matches a long document in the other language no longer crowds out the original question's results.
- The query router derives its intent from the query-shape classifier instead of a separate keyword list, so a plan's intent and shape no longer disagree. Routing accuracy on the generic routing packs rises from 43/84 to 49/84 (development) and 49/84 to 53/84 (new held-out pack); no plan drops the exact, lexical or vector channel. Runtime-supplied shape signals still add context but do not select the intent.
- Provider-pull connectors detect objects restored at the provider. Tombstones stay in the bounded recheck rotation for 30 days (Linear's trash retention), and a visible point read restores a withheld or tombstoned projection to `ACTIVE` even when its version did not advance, as when a Linear issue leaves the trash (migration 110). Stale pulls still never resurrect a tombstone.
- Provider-pull connectors withhold a Jira or Linear projection whose authenticated point read no longer returns it (new lifecycle `WITHHELD`, migration 109): it is excluded from every serving path like a tombstone, kept and rechecked, and restored to `ACTIVE` when the provider shows it again. Provider health stays `AVAILABLE` and the checkpoint advances instead of degrading and stalling. Linear trashed or archived issues now become tombstones (`deletionPropagation: TOMBSTONE`). Session and operator lists no longer show references whose provider projection is withheld or tombstoned.
- With a configured evidence Reader, an admitted quote is re-read on its own before admission by default (`AKP_EVIDENCE_READER_CONFIRM_QUOTE`, now `true`); set it to `false` to restore single-pass admission.

### Upgrade notes

- **Retired the SOURCE-discovery evaluation route.** `POST /v1/s2/source-discovery/generate-audit` is removed; use `POST /v1/answer`. These evaluation flags no longer have any effect and can be deleted from deployments: `AKP_S2_SOURCE_DISCOVERY_SHADOW_ENABLED`, `AKP_S2_G25_LIVE_SOURCE_SHADOW_ENABLED`, `AKP_S2_CONTEXT_PHASE_TIMING_EVAL_ENABLED`, `AKP_S2_CONTEXT_DEFER_SOURCE_READER_EVAL_ENABLED`, and every `AKP_S2_SOURCE_*` flag (`HTML_ORIGINAL`, `ANCHOR_BRIDGE`, `NATIVE_LEXICAL_SHADOW`, `PRIVATE_REVIEW_CAPTURE`, `ORIGINAL_WINDOW`, `QUERY_WINDOW_EVAL`, `CLAIMS_ONLY_EVAL`, `COMPACT_CONTEXT_EVAL`, `ANSWERABILITY_GUIDANCE_EVAL`, `STATEMENTS_FIRST_EVAL`, `TWO_CLAUSE_COVERAGE_EVAL`, `CLAUSE_FIRST_EVAL`, `PARALLEL_READER_EVAL`, `SEGMENTED_ID_RECALL_EVAL`, `CODE_REQUIRED_EVAL`, `PARTIAL_SQL_EVAL`, `ORIGINAL_BOUND_RECALL`). `POST /v1/context` now ignores the `x-akp-s2-eval-reader-mode` request header instead of rejecting it with 400, 403 or 409, and never emits the `SOURCE_READER_DEFERRED_TO_WRITER_DEV` warning. Default Search, Context and SOURCE discovery behaviour is unchanged.
- **Retired the reviewed-SOURCE evaluation stack.** No supported client used it. Removed routes: `POST/GET /v1/s2/proposition-reviews`, `POST /v1/s2/proposition-reviews/{id}/approve` and `/revoke`, `POST /v1/s2/writer-claims/audit` and `POST /v1/s2/writer-claims/generate-audit`. Removed flags (now ignored): `AKP_S2_REVIEWED_SOURCE_ENABLED`, `AKP_S2_ATOMIC_WRITER_EVAL_ENABLED`, `AKP_S2_ATOMIC_WRITER_MODEL`, `AKP_S2_ATOMIC_WRITER_DIGEST`, `AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED`, `AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED` and `AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED`. The error codes `S2_REVIEWED_SOURCE_REQUIRES_RAW_STORE`, `S2_ATOMIC_WRITER_REQUIRES_REVIEWED_SOURCE`, `S2_SOURCE_ANCHORED_SHADOW_REQUIRES_GOVERNED_WRITER` and `S2_PRIVATE_SHADOW_REVIEW_REQUIRES_TRUSTED_SINK` can no longer occur. LAYERED Search admission no longer receives reviewed propositions. Existing rows in `s2_reviewed_source_propositions` are kept but no longer read or written; dropping the table needs a separate migration.
- **Renamed the BGE rerank settings.** `AKP_S2_BGE_RERANK_ENABLED` is now `AKP_BGE_RERANK_ENABLED`, and `AKP_S2_BGE_RERANK_MAX_CANDIDATES` is now `AKP_BGE_RERANK_MAX_CANDIDATES`. Defaults and limits are unchanged. For this release the API refuses to start if an old name is still set; the guard is removed in the next release.
- **Moved the answer Writer contract to `@akp/retrieval`.** `freezeAnswerWriter`, `observeAnswerWriter` and the exact Writer request helpers (`freezeExactWriterRequest`, `validateExactWriterRequest`, `sealExactWriterResponse`) are exported from `@akp/retrieval` instead of `@akp/evaluation`; the previous `freezeAtomicNativeWriter` and `observeAtomicNativeWriter` names are gone. The search route's evaluation observer dependency is now `admissionObservationSink`. Frozen schema ids are unchanged.
- **Removed stage labels from module and symbol names.** The remaining `s2-*` modules in `apps/api`, `@akp/retrieval` and `@akp/evaluation` and their exports dropped the `S2`/`G<nn>` prefix (for example `assessS2FrozenReaderChoice` is now `assessFrozenReaderChoice`, and `S2SourceDocument`/`S2SourceUnit` are now `SpanHoldoutDocument`/`SpanHoldoutUnit`). Behaviour, string values and schema ids are unchanged; update imports from these private workspace packages.
- **Error codes lost their stage prefix.** Errors thrown by the API and the `@akp/retrieval` and `@akp/evaluation` packages no longer start with `S2_`: the answer Writer uses `ANSWER_WRITER_*` (was `S2_ATOMIC_WRITER_*`), its exact request `WRITER_REQUEST_*` (was `S2_WRITER_CAPTURE_*`), the local provider `ANSWER_WRITER_PROVIDER_*` (was `S2_WRITER_PROVIDER_*`), the Search admission observer `ADMISSION_OBSERVATION_*` (was `S2_ADMISSION_SHADOW_*`), and every other code simply drops `S2_`. These codes appear in logs and internal errors only; HTTP response codes are unchanged. Update log alerts that match the old codes. Schema ids such as `akp.s2.*`, hashing domains and Writer identifiers stay as they are because frozen receipts hash them.
- **Imported files can no longer make themselves reviewed.** The vault importer used to read `status: approved`, `status: active` or `verification_status: reviewed` in a file's own frontmatter as `HUMAN_REVIEWED`, so anyone able to write a file in an imported vault could pass a reviewed-only filter. Frontmatter is now capped by the import profile's `frontmatterTrustCeiling`, which defaults to `MACHINE_SUPPORTED`. For a vault whose changes are reviewed before they land (for example a protected branch), set `"frontmatterTrustCeiling": "HUMAN_REVIEWED"` in its import profile and re-import; until then its documents read as `MACHINE_SUPPORTED`, and reviewed-only answers for agents find nothing there.
- **Agents get a server-enforced content floor.** A knowledge base's retrieval settings accept `agents: { minimumTrust, flaggedSources }`. For `AGENT_PROCESS` principals, Search, Context and Answer raise the request's `minimumTrust` to that floor and leave out flagged documents, with the warning `AGENT_TRUST_FLOOR_APPLIED` or `FLAGGED_SOURCES_EXCLUDED`; a request can ask for stricter content, never looser. Without a setting agents have no trust floor but **no longer receive documents the source screening flagged** (previously only `/v1/answer` and only on request). People are unaffected. Search hits now carry `screening` (`CLEAR`, `FLAGGED` with a reason, or `NOT_SCREENED`), and Search accepts `flaggedSources`.
- **MCP tools are easier for agents to call correctly.** `akp_search` returns the same payload with the hits first and without indentation; `akp_append_workspace_event` explains that `claimId` and `fencingToken` are only for a held claim; `akp_propose_knowledge_change` shows the frontmatter a proposal needs. Scope errors (`VAULT_SCOPE_REQUIRED`, `FEDERATED_QUERY_REQUIRES_EXPLICIT_OPT_IN`, `PRINCIPAL_VAULT_SCOPE_DENIED`) now end with a hint saying what to send next.
- **Hybrid weighting is a knowledge base setting, and Context honours knowledge base settings.** Retrieval settings accept `hybrid: { fusion: RRF | WEIGHTED_RRF, weights: { exact, lexical, vector, graph } }` (each weight in (0, 10]), the equivalent of a vector database's hybrid alpha: raising `lexical` against `vector` favours exact words such as codes and acronyms over meaning. Search responses and Context packets (`retrievalConfiguration.fusion`) report the fusion and weights they ran with. Context previously ignored a knowledge base's `lexicalRanking` and `rerank` settings and could retrieve different evidence than Search for the same question; it now applies them, plus `hybrid`.
- **New stage-coded names are rejected.** `pnpm hygiene:validate` fails on new paths or exported identifiers named after a delivery stage (`s2-*`, `assessS2…`, `…G87…`); existing paths are listed in `policies/stage-coded-path-baseline.json`, which may only shrink.
- **Each vault is indexed with only its own published files.** Every vault publishes into the one managed repository. When several vaults published before the worker ran, the worker skipped every publication but the newest, so a vault whose last commit was followed by another vault's was never indexed; and the vault indexed first took every managed file in the repository, including other vaults' documents, into its own search. A publication now projects its vault at the newest commit, and a vault receives only the paths its own reviews published (a path no review wrote stays with a vault only while no other vault publishes). Re-index a deployment where more than one vault publishes managed knowledge: documents projected into the wrong vault are replaced on the next publication to each vault.
- **Reasoning plans dropped operators no planner emitted.** `AGGREGATE`, `CALCULATE`, `PPR_EXPAND`, `COMMUNITY_SEARCH`, `TEMPORAL_AT`, `FILTER_SCOPE` and `JOIN_EVIDENCE` are gone from `ReasoningOperator` and the plan step schema in `@akp/contracts`, with their runtime handlers. Plans are built by the server, so no request changes; a `PLAN` trace can no longer name them. The PPR and community retrieval channels are unchanged.
- **Impact-analysis plans follow every relation type.** A reasoning plan's typed traversal with an empty relation list used to follow no relation at all, so `reasoningMode: PLAN` impact analysis never left its seed document; it now follows every type.
- **The handoff inbox tells the receiver how to continue.** Each entry of `GET /v1/workspace/handoffs/inbox` now has `claim` with the claim id, fencing token and lease expiry while the handed-off claim is still active and held by the calling principal (null otherwise). Before, a receiving agent had to claim the work again or search the session to learn the token it needed to record findings.
- **Handoffs carry test outcomes.** `POST /v1/sessions/{id}/claims/handoff` and the MCP handoff tool accept an optional `testOutcomes` list (up to 50 entries of 2,000 characters), returned in the receiver's inbox and in the imported handoff. Existing callers are unaffected.
- **Dependency manifests follow their importers.** The root manifest no longer declares `@fastify/cors`, `@fastify/rate-limit`, `commander`, `gray-matter`, `mime-types` or `@types/mime-types`; the workspaces that import them declare them. `apps/api` and `apps/mcp` now declare `dotenv`. The unused internal dependencies `apps/mcp` → `@akp/application`, `@akp/postgres` → `@akp/domain` and `@akp/validation` → `@akp/contracts` were dropped. Python evaluation tools moved to `scripts/evaluation/`.

## 0.3.0 — Product completion

- Expanded the operator console with search, graph, source, durable-job, review, evaluation and health views.
- Hardened vault/path isolation across lexical, semantic, graph, review and evidence boundaries.
- Added real multilingual semantic retrieval with versioned embedding generations and explicit activation/revision consistency.
- Added typed multi-hop graph execution, retrieval planning, ContextPacket continuations and grounded knowledge compilation.
- Improved document-intelligence routing, provider durability, OCR/transcription support and provider endpoint validation.
- Added publication reconciliation for recoverable Git/database failure windows and explicit operator recovery for ambiguous states.
- Added managed-Git backup/restore verification with commit, file and searchable-index checks.
- Added OpenTelemetry traces and metrics across API, worker, backup and restore workflows.
- Added reproducible semantic, document-intelligence, concurrency, resilience, scale and Agent A/B evaluation workflows with bounded claims.
- Productized repository documentation, contributor guidance and hygiene rules so the generic platform no longer depends on a developer workstation, construction artifacts or a specific corpus.

## 0.2.1 — Platform validation

- Updated the supported Node.js runtime and locked Python dependency workflow.
- Hardened authentication, path authorization, idempotency, audit metadata and review publication behavior.
- Added stronger prompt-injection and malicious-content boundaries.
- Expanded multi-vault retrieval, context-packet and lifecycle integration coverage.
- Added deterministic retrieval and scale benchmark harnesses.
- Improved backup/restore isolation and migration verification.
- Tightened repository secret scanning, formatting, contract and runtime validation gates.

## 0.2.0 — Multi-vault knowledge platform

- Introduced the generic vault registry with per-vault membership, visibility and evaluation configuration.
- Added durable event delivery with leases, retries, quarantine, requeue and reconciliation.
- Added incremental lexical, vector, graph and context projection updates.
- Added the provider-neutral document artifact and extraction adapter model.
- Added evaluation packs, retrieval scoring and deterministic offline benchmark infrastructure.
- Added sanitized audit export and separately authorized raw-evidence export.
- Added canonical review/publication and recovery workflows around the managed Git repository.

## 0.1.17 — Knowledge baseline

- Established the local-first Git/PostgreSQL knowledge architecture.
- Added scoped API, CLI and MCP surfaces, deterministic validation and initial retrieval workflows.
- Added migration, backup/restore and dependency-boundary gates.
