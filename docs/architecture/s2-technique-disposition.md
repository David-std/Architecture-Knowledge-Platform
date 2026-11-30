# S2 technique disposition (2026-11-30)

This note closes the classification step of the S2 hygiene issue
(David-std/Architecture-Knowledge-Platform#127). It records, for every S2
module, runtime flag and narrative document, whether it stays as a supported
module, stays as evaluation-only, should be archived, or is retired. The
machine-checked source of each module disposition is
[`policies/s2-technique-disposition.json`](../../policies/s2-technique-disposition.json),
validated by `pnpm s2:disposition:validate`. This note explains the reasoning;
the JSON stays authoritative.

- **Classified SHA:** `af75280541f276a3f07887522aed0512e8051c1f` (head of the
  S2 answer pipeline branch). Every retired file can be recovered from that
  commit, so historical ledger citations stay valid by commit.
- **Evidence that unblocked the disposition:** `POST /v1/answer` scored 95.3%
  on the never-used reserve holdout with zero false support (recorded in the
  [semantic experiment ledger](s2-semantic-experiments-and-integration-ledger.md)).
- **Preserved without change:** registered holdouts under `evals/registered/`,
  SHA-256 and UTF-16 provenance receipts, adjudication and review receipts,
  the pre-registration, the K42 baseline and everything in ignored
  `reports/local/` and `.work/`.

## Decision rules

| Outcome                | Rule                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Keep, supported        | On a production request path (`/v1/answer`, `/v1/search`, `/v1/context`) or opt-in product configuration exercised in CI.                        |
| Keep, evaluation-only  | Called by an operator script, an evaluation route or a live/integration harness that produced recorded S2 evidence. Never grants source support. |
| Archive (owner)        | Dated progress narrative or superseded plan. Moving it changes cited URLs, so it waits for the owner.                                            |
| Retire (done here)     | Imported by nothing except its own unit test: no route, script, harness or production module used it, so no recorded S2 result depends on it.    |
| Pending owner decision | Removal or rename is plausible but changes an HTTP surface, an export, a CI path or an active evaluation track.                                  |

The two `REJECTED` techniques (`gemma-full-proposition-mandatory-veto`,
`forced-writer-slot-prompt`) left no code behind: a repository-wide search for
a mandatory Gemma veto or forced slot prompt finds nothing to delete.

## Retired in this change

Fifteen modules and their unit tests were deleted, with their package index
re-exports. Ten had no consumer except their own unit test. Five more were
used only by one of those ten, so they were left with only their own test
once the first ten went; the scan was repeated until nothing else qualified.
Each appears under `retiredModules` in the policy with its former disposition
and `lastCommit`.

| Module                                                         | Former          | Consumer before removal                  |
| -------------------------------------------------------------- | --------------- | ---------------------------------------- |
| `packages/evaluation/src/s2-actor-binding.ts`                  | EVALUATION_ONLY | Own unit test only                       |
| `packages/evaluation/src/s2-discovery-review-plan.ts`          | EVALUATION_ONLY | Own unit test only                       |
| `packages/evaluation/src/s2-end-to-end-evidence-trace.ts`      | EVALUATION_ONLY | Own unit test only                       |
| `packages/evaluation/src/s2-temporal-source-scope-review.ts`   | EVALUATION_ONLY | Own unit test only                       |
| `packages/evaluation/src/s2-windowed-claim-diagnostics.ts`     | EVALUATION_ONLY | Own unit test only                       |
| `packages/evaluation/src/s2-evidence-portfolio.ts`             | EVALUATION_ONLY | Own two unit tests only                  |
| `packages/evaluation/src/s2-pre-admission-source-discovery.ts` | EVALUATION_ONLY | `s2-discovery-review-plan` (retired)     |
| `packages/evaluation/src/s2-semantic-pipeline-trace.ts`        | EVALUATION_ONLY | `s2-end-to-end-evidence-trace` (retired) |
| `packages/retrieval/src/s2-bilingual-candidate-shadow.ts`      | SHADOW_ONLY     | Own unit test only                       |
| `packages/retrieval/src/s2-composed-source-context.ts`         | SHADOW_ONLY     | Own unit test only                       |
| `packages/retrieval/src/s2-original-overlap-coalescer.ts`      | EVALUATION_ONLY | Own unit test only                       |
| `packages/retrieval/src/s2-original-slot-clause.ts`            | SHADOW_ONLY     | Own unit test only; not even exported    |
| `packages/retrieval/src/s2-source-record-scoped-section.ts`    | EVALUATION_ONLY | Own unit test only                       |
| `packages/retrieval/src/s2-adaptive-original-windows.ts`       | EVALUATION_ONLY | `s2-composed-source-context` (retired)   |
| `packages/retrieval/src/s2-original-clause-witness.ts`         | SHADOW_ONLY     | `s2-original-slot-clause` (retired)      |

`s2-semantic-probes` also has no consumer outside tests, but it is the probe
adapter for the `nli-diagnostic` technique and shares that technique's test,
so it stays with it.

One classification was corrected: `packages/evaluation/src/writer-passage-capture.ts`
moves from `EVALUATION_ONLY` to `RUNTIME_OPT_IN`, because
`atomic-native-writer` uses it to freeze and validate the exact Writer
request on the opt-in `/v1/answer` path.

Three answer-path modules were renamed by role, and all callers were migrated
in the same commit: `s2-local-atomic-provider` → `answer-writer-ollama`,
`s2-atomic-native-writer` → `atomic-native-writer` and
`s2-writer-passage-capture` → `writer-passage-capture`. The policy follows
their new paths. The
[runtime hygiene inventory](runtime-hygiene-inventory.md) lists the renamed
symbols, every remaining labelled name, and the provider and `search.ts`
findings.

No runtime flag was retired. No flag is tied to a `REJECTED` technique, and
every flag that no production path reads is still read by the evaluation
route or live harness that produced recorded G-series evidence. Retiring them
is the first pending owner decision below.

## Modules kept

### Supported (on a production or CI-exercised opt-in path)

| Module                                                                                          | Policy         | Path that uses it                                                     |
| ----------------------------------------------------------------------------------------------- | -------------- | --------------------------------------------------------------------- |
| `packages/evaluation/src/atomic-native-writer.ts`                                               | RUNTIME_OPT_IN | `/v1/answer` Writer freeze and observation.                           |
| `packages/evaluation/src/writer-passage-capture.ts`                                             | RUNTIME_OPT_IN | `/v1/answer` exact Writer request, via the writer above.              |
| `apps/api/src/answer-writer-ollama.ts`                                                          | RUNTIME_OPT_IN | `/v1/answer` Writer provider type and pinned Ollama Writer.           |
| `apps/api/src/s2-admission-shadow.ts`                                                           | RUNTIME_OPT_IN | Search route observation type; no admission authority.                |
| `apps/api/src/s2-reviewed-source-proposition-service.ts`                                        | RUNTIME_OPT_IN | Reviewed SOURCE routes; CI `s2-reviewed-source-live`.                 |
| `apps/api/src/s2-writer-context.ts`, `s2-writer-audit-core.ts`                                  | RUNTIME_OPT_IN | Native reviewed Writer route; CI-exercised.                           |
| `apps/api/src/s2-g25-source-read-revalidation.ts`                                               | RUNTIME_OPT_IN | Source-discovery route revalidation before reads.                     |
| `apps/api/src/routes/s2-writer-claims.ts`, `s2-native-writer.ts`, `s2-reviewed-propositions.ts` | RUNTIME_OPT_IN | `/v1/s2/*` routes in `contracts/openapi.yaml`.                        |
| `packages/retrieval/src/s2-native-lexical-window.ts`, `s2-partial-lexical-candidate-query.ts`   | SHADOW / EVAL  | Called by `source-passage-candidates.ts` only under evaluation flags. |

### Evaluation-only

All other S2 modules stay `EVALUATION_ONLY` or `SHADOW_ONLY` exactly as the
policy records them. They fall into four groups, each with a live consumer:

- **API evaluation routes and shadows** (`s2-projected-question-source-shadow`,
  `s2-source-composite-coverage`, `s2-source-native-lexical-shadow`,
  `s2-source-rebind`, route `s2-source-discovery-writer`): used by the
  source-discovery evaluation route, an operator script or a live harness.
- **Retrieval candidates** (`s2-question-candidate-transform`,
  `s2-source-bound-candidate-fusion`): exercised by the query-transform
  integration tests and the reviewed-source live harness.
- **Evaluation library** (the other 43 modules in `packages/evaluation/src`):
  scoring, freezing, review custody and replay used by `scripts/s2-*` or the
  live harnesses. Two of them have no consumer yet and are held for the owner
  (`s2-esa-outcome`, `s2-pipeline-stage-ledger`).
- **Operator scripts** (31 TypeScript/MJS, 34 Python, 28 Python tests and
  `scripts/s2-esa/`): produce or audit frozen evidence and stay runnable so the
  recorded results can be reproduced.

## Runtime flags

The ~60 `AKP_S2_DEV_G*`, `AKP_S2_LIVE_ROUTE_*`, `AKP_S2_G*_PRIVATE_*_REPORT`,
`AKP_S2_REAL_NATIVE_*` and similar names are **test gates**, read only by the
opt-in live harnesses in `apps/api/test/`, never by the server. Names such as
`AKP_S2_Z_177_*` or `AKP_S2_240_*` are evidence identifiers in documents, not
flags. The server reads 30 runtime flags:

| Flag(s)                                                                                                                                                                                                                                                                                                                                   | Read in                            | Disposition                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------- |
| `AKP_S2_BGE_RERANK_ENABLED`, `AKP_S2_BGE_RERANK_MAX_CANDIDATES`                                                                                                                                                                                                                                                                           | `runtime-config.ts`                | Keep, supported opt-in (`bge-order-only`); rename pending owner.     |
| `AKP_S2_REVIEWED_SOURCE_ENABLED`, `AKP_S2_ATOMIC_WRITER_EVAL_ENABLED`, `_MODEL`, `_DIGEST`                                                                                                                                                                                                                                                | `server.ts`                        | Keep, opt-in; enabled in CI for the reviewed-source suite.           |
| `AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED`, `AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED`                                                                                                                                                                                                                                                   | `server.ts`, `s2-native-writer`    | Keep, evaluation-only; fail-closed without governed Writer and sink. |
| `AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED`                                                                                                                                                                                                                                                                                                    | both Writer routes                 | Keep, evaluation-only.                                               |
| `AKP_S2_SOURCE_DISCOVERY_SHADOW_ENABLED`, `AKP_S2_G25_LIVE_SOURCE_SHADOW_ENABLED`                                                                                                                                                                                                                                                         | `server.ts`                        | Keep, evaluation-only; owner decision 1.                             |
| 13 `AKP_S2_SOURCE_*` arm flags (`HTML_ORIGINAL`, `ANCHOR_BRIDGE`, `NATIVE_LEXICAL_SHADOW`, `PRIVATE_REVIEW_CAPTURE`, `ORIGINAL_WINDOW`, `QUERY_WINDOW_EVAL`, `CLAIMS_ONLY_EVAL`, `COMPACT_CONTEXT_EVAL`, `ANSWERABILITY_GUIDANCE_EVAL`, `STATEMENTS_FIRST_EVAL`, `TWO_CLAUSE_COVERAGE_EVAL`, `CLAUSE_FIRST_EVAL`, `PARALLEL_READER_EVAL`) | `s2-source-discovery-writer.ts`    | Keep, evaluation-only; owner decision 1.                             |
| `AKP_S2_CONTEXT_PHASE_TIMING_EVAL_ENABLED`, `AKP_S2_CONTEXT_DEFER_SOURCE_READER_EVAL_ENABLED`                                                                                                                                                                                                                                             | `routes/search.ts` (`/v1/context`) | Evaluation knobs inside a production route; owner decision 1.        |
| `AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED`, `_CODE_REQUIRED_EVAL_`, `_PARTIAL_SQL_EVAL_`, `_ORIGINAL_BOUND_RECALL_`                                                                                                                                                                                                                 | `source-passage-candidates.ts`     | Evaluation knobs inside a production module; owner decision 1.       |

All of these default off, and none is read by `/v1/answer`.

## Narrative documents

| Document                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Disposition                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `s2-semantic-experiments-and-integration-ledger.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Keep frozen as the history ledger; the policy validator requires its sections.     |
| `s2-evaluation-protocol.md`, `s2-independent-vault-holdout-protocol.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Keep: protocols for registered holdouts checked in CI.                             |
| `s2-postcalibration-preregistration.md`, `s2-review-calibration-rubric.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Keep frozen: pre-registration and rubric are evidence.                             |
| `s2-owner-editorial-authority.md`, `s2-reviewed-original-source-service.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Keep: standing rules and opt-in service specification.                             |
| `s2-esa-external-review-continuity.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Keep while external review is open; archive with it.                               |
| `s2-native-core-and-composable-retrieval-plan.md`, `s2-retrieval-consolidation-plan.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Consolidate into one current answer-pipeline architecture note (owner decision 4). |
| `s2-adjudication-continuity-checkpoint.md`, `s2-authenticated-http-writer-development.md`, `s2-authorized-source-rebinding.md`, `s2-configurable-engine-consolidation-audit.md`, `s2-http-originals-evaluation.md`, `s2-independent-evaluation-readiness.md`, `s2-native-writer-diagnostics.md`, `s2-owner-controlled-evaluation.md`, `s2-pipeline-diagnosis-and-candidate-lab.md`, `s2-pipeline-stage-audit-G80-G87.md`, `s2-prospective-provider-and-live-custody-evaluation.md`, `s2-question-role-claim-relation-evaluation.md`, `s2-retrieved-writer-development.md`, `s2-section-parent-shadow.md`, `s2-source-e5-integrated-flow.md` | Archive: dated progress narratives (owner decision 4).                             |

## Pending owner decisions

1. **Retire the source-discovery evaluation lab.** The route
   `/v1/s2/source-discovery/generate-audit` (`routes/s2-source-discovery-writer.ts`,
   about 1,100 lines), its 15 flags, the six evaluation knobs in `/v1/context`
   and `source-passage-candidates.ts` (including the `x-akp-s2-eval-reader-mode`
   request header), and the G26 live harness (about 3,000 lines, ~32 DEV gates)
   are superseded by `/v1/answer`. They still carry the G25 dual-semantic
   shadow and ESA track, and the header is an HTTP surface. Recommended: retire
   together once the ESA track is closed or abandoned.
2. **Decide the reviewed-source governance stack.** `/v1/s2/proposition-reviews`,
   `/v1/s2/writer-claims/*` and the native reviewed Writer are opt-in, in the
   OpenAPI contract and in CI. Either promote them as a product feature under
   non-S2 names or retire them in favour of `/v1/answer`.
3. **Relocate the production answer modules.** `/v1/answer` still imports
   `atomic-native-writer` and `writer-passage-capture` from
   `@akp/evaluation`, so the product path depends on the evaluation package.
   Moving them into a product package, and renaming `s2-admission-shadow` and
   the `AKP_S2_BGE_RERANK_*` flags, changes package exports and
   configuration, so it needs an explicit compatibility decision.
4. **Archive and consolidate documents.** Move the dated narratives listed
   above to an archive folder and fold the two plans into one current
   architecture note. Moving files changes URLs cited in issues and PRs.
5. **Two unconsumed evaluation modules.** `s2-esa-outcome` (reserved for an
   opted-in ESA evaluation) and `s2-pipeline-stage-ledger` (named as
   intentional in an issue comment) have no consumer; keep or retire.
6. **`REQUIRES_CUTOVER` techniques.** `source-section-independent-selection`
   and `complete-atomic-answer-coverage` need either a production cutover plan
   or retirement.
7. **Python evaluation scripts.** The 34 scripts and 28 tests under `scripts/`
   reproduce frozen results; decide whether they move to an evaluation
   subfolder or stay where documents cite them.
