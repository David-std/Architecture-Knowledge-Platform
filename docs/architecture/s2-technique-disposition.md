# S2 technique disposition

This note records how every S2 technique, module, flag and document was settled, closing the hygiene work tracked in David-std/Architecture-Knowledge-Platform#127. The first pass (2026-11-30) retired modules with no consumer and listed eleven decisions for the owner. The second pass (2026-12-01) carried out all eleven. [`policies/s2-technique-disposition.json`](../../policies/s2-technique-disposition.json) stays the machine-checked source, validated by `pnpm s2:disposition:validate`. The current architecture is described in [Retrieval and source-cited answer pipeline](answer-pipeline.md).

- **Evidence that unblocked the decisions:** `POST /v1/answer` scored 95.3% on the never-used reserve holdout with zero false support ([ledger §140](s2-semantic-experiments-and-integration-ledger.md)).
- **Preserved without change:** registered holdouts under `evals/registered/`, SHA-256 and UTF-16 provenance receipts, review and adjudication receipts, the pre-registration, the experiment ledger, the K42 baseline, every `akp.s2.*` schema id and hashing domain that frozen receipts hash, and everything under ignored `reports/local/` and `.work/`.
- **Retired code stays recoverable.** Every removed module is listed under `retiredModules` in the policy with the last commit that contains it. The validator fails if a retired path reappears, and a `RETIRED` technique may not list live files.

## Decision rules

| Outcome         | Rule                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Supported       | On a production request path (`/v1/search`, `/v1/context`, `/v1/answer`) or opt-in product configuration, named by role, owned by the package the ownership map assigns. |
| Evaluation-only | Offline scoring, review custody or replay tooling with a live consumer (a script or another evaluation module). Never grants source support.                             |
| Retired         | No supported journey used it, it had no consumer, or `/v1/answer` superseded it. Removed with its flags, routes, tests and docs in one cutover.                          |
| Archived        | Dated progress narrative or planning diary, moved to [`archive/`](archive/README.md) with links preserved.                                                               |

## What was decided

| Decision                                   | Outcome                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Source-discovery evaluation lab         | **Retired.** The `/v1/s2/source-discovery/generate-audit` route, its 15 flags, the `/v1/context` phase-timing sink and `x-akp-s2-eval-reader-mode` deferral, the four SOURCE-candidate evaluation knobs, the G26/G203/G240/G245 live replays, the ESA lab scripts and the modules only they used.                                                                                                          |
| 2. Reviewed-SOURCE governance stack        | **Retired**, because no Web, CLI, MCP or guide journey used it. That covers the `/v1/s2/proposition-reviews` and `/v1/s2/writer-claims` routes, the native reviewed Writer, the proposition service, the governed proposition port in Search and LAYERED admission, `governed-writer-claims` and their flags and CI job. Rows in `s2_reviewed_source_propositions` are kept but no longer read or written. |
| 3. Answer Writer ownership and names       | **Moved** to `@akp/retrieval` as `answer-writer.ts` and `answer-writer-request.ts` (`freezeAnswerWriter`, `observeAnswerWriter`). `s2-admission-shadow` became `admission-observation`. `AKP_S2_BGE_RERANK_*` became `AKP_BGE_RERANK_*`, and the old names fail at start-up for one release.                                                                                                               |
| 4. Narrative documents                     | **19 archived**, and the two S2 plans were **merged** into [answer-pipeline.md](answer-pipeline.md).                                                                                                                                                                                                                                                                                                       |
| 5. Unconsumed ESA outcome and stage ledger | **Retired.**                                                                                                                                                                                                                                                                                                                                                                                               |
| 6. `REQUIRES_CUTOVER` techniques           | SECTION candidate selection **retired** (reachable only through a test sink). Complete atomic answer coverage **not cut over**: `/v1/answer` already enforces a cited span per statement, so it stays evaluation-only Writer review tooling.                                                                                                                                                               |
| 7. Python evaluation tools                 | **One home:** `scripts/evaluation/` (34 scripts, 28 tests, 2 WP-04 tools), run with `pnpm evaluation:python:test`.                                                                                                                                                                                                                                                                                         |
| 8. Labelled names                          | **Renamed** 31 runtime modules, 57 test files and 141 identifiers by role. The colliding pair became `SpanHoldoutDocument` and `SpanHoldoutUnit`.                                                                                                                                                                                                                                                          |
| 9. Labelled contract strings               | `/v1/s2/*` routes and `AKP_S2_*` flags are retired or renamed. Error codes dropped their `S2_` prefix (`ANSWER_WRITER_*`, `WRITER_REQUEST_*`, `ANSWER_WRITER_PROVIDER_*`, `ADMISSION_OBSERVATION_*`, others unprefixed). Schema ids, hashing domains and Writer identifiers are unchanged because frozen receipts hash them.                                                                               |
| 10. Dependency manifests                   | **Done.** Root-only declarations of `@fastify/cors`, `@fastify/rate-limit`, `commander`, `gray-matter` and `mime-types` were dropped (their importing workspaces declare them); `apps/api` and `apps/mcp` declare `dotenv`; the unused edges `apps/mcp` → `@akp/application`, `@akp/postgres` → `@akp/domain` and `@akp/validation` → `@akp/contracts` were removed.                                       |
| 11. `search.ts` decomposition              | **Done in three behaviour-preserving steps:** authorized scope and scope policy, the retrieval engine, then separate Search and Context route modules. `search.ts` went from 6,406 to 415 lines. Moving each channel's SQL into `@akp/postgres` is left for the owner (see the [runtime hygiene inventory](runtime-hygiene-inventory.md)).                                                                 |

The two `REJECTED` techniques (`gemma-full-proposition-mandatory-veto`, `forced-writer-slot-prompt`) left no code behind.

## Current technique dispositions

| Disposition        | Techniques                                                                                                                                                                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RUNTIME_DEFAULT    | `authorized-search-context`, `hybrid-pgvector-lexical-rrf`, `deterministic-support-guard`, `bm25-unit-lexical`                                                                                                                                                        |
| RUNTIME_OPT_IN     | `bounded-unit-lexical-recall`, `sibling-unit-depth`, `bge-order-only`, `query-translation`, `layered-admission`, `v5-reader-adaptive-shortlist`, `governed-qualified-proposition-matcher` (fed by the temporal proposition shadow), `answer-leading-document-context` |
| SHADOW_ONLY        | `e5-local-embedding`, `contextual-qa-diagnostic`                                                                                                                                                                                                                      |
| EVALUATION_ONLY    | 16 offline scoring, custody and review techniques, including `complete-atomic-answer-coverage`                                                                                                                                                                        |
| RETIRED            | `writer-claims-http-audit`, `reviewed-original-source-service`, `native-atomic-writer-existing-reviewed-audit`, `unseen-question-reviewed-source-anchor-shadow`, `actual-guarded-writer-http-latency-dev-diagnostic`, `source-section-independent-selection`          |
| REJECTED           | `gemma-full-proposition-mandatory-veto`, `forced-writer-slot-prompt`                                                                                                                                                                                                  |
| UNIMPLEMENTED_GATE | `independent-publisher-holdout`, `full-auth-provider-writer-atomic-audit`, `exact-token-paired-manual-baseline`                                                                                                                                                       |

Supplemental modules: 66 evaluation-only modules in `@akp/evaluation` and the evaluation scripts. Two runtime opt-in modules remain: `packages/retrieval/src/answer-writer-request.ts` and `apps/api/src/admission-observation.ts`. Forty modules are retired.

## Runtime flags

The server reads no `AKP_S2_*` flag. The one-release guard in `apps/api/src/runtime-config.ts` rejects the two pre-0.4 BGE names. Every removed flag is listed in the changelog upgrade notes. Opt-in test gates such as `AKP_OWNER_V3_*` belong to evaluation harnesses, not the server.

## Documents

| Document                                                                                                                                           | Status                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| [answer-pipeline.md](answer-pipeline.md)                                                                                                           | Current architecture of retrieval and source-cited answers.     |
| [s2-semantic-experiments-and-integration-ledger.md](s2-semantic-experiments-and-integration-ledger.md)                                             | Frozen history ledger; the policy validator reads its sections. |
| [s2-evaluation-protocol.md](s2-evaluation-protocol.md), [s2-independent-vault-holdout-protocol.md](s2-independent-vault-holdout-protocol.md)       | Protocols for registered holdouts checked in CI.                |
| [s2-postcalibration-preregistration.md](s2-postcalibration-preregistration.md), [s2-review-calibration-rubric.md](s2-review-calibration-rubric.md) | Frozen evidence.                                                |
| [s2-owner-editorial-authority.md](s2-owner-editorial-authority.md)                                                                                 | Standing rule for owner editorial changes.                      |
| [archive/](archive/README.md)                                                                                                                      | 19 dated narratives and the two merged plans.                   |

## Left open

- `s2_reviewed_source_propositions` keeps its rows. Dropping the table needs an owner-approved migration and a backup.
- The three `UNIMPLEMENTED_GATE` techniques remain release gates, not code to remove.
- The BGE rename guard is removed in the first release after 0.4.
- Each retrieval channel's SQL moved from `apps/api/src/retrieval/query-knowledge.ts` to `@akp/postgres` (S5.2); index readiness, as-of, packet revalidation and the visual channel followed, so the retrieval layer issues no SQL.
