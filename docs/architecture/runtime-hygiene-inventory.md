# Runtime naming, legacy code and dependency inventory (2026-11-30)

This note is the architecture side of the S2 hygiene sweep
(David-std/Architecture-Knowledge-Platform#127). It follows
[repository standards](repository-standards.md) and the removal protocol in
the [core redesign specification](core-redesign-execution-spec.md) (C1–C3,
S5.1–S5.4), and is measured against the [S0 inventory](s0-architecture-inventory.md).
The module, flag and document dispositions are in
[S2 technique disposition](s2-technique-disposition.md).

## Reproduce

```powershell
node scripts/report-architecture-inventory.mjs > .work/inventory-current.json
node scripts/report-iteration-label-names.mjs > .work/iteration-label-names.json
```

Both reporters are read-only and only propose candidates. Neither one decides
that something should be deleted or renamed.

## S5.1 comparison with the S0 baseline

| Indicator                               | S0 (`c2e1552e`) | Now (this branch) |
| --------------------------------------- | --------------: | ----------------: |
| Tracked JS/TS/Python files in apps/pkgs |             518 |               696 |
| Approximate source lines                |         197,522 |           266,921 |
| Product files ≥ 650 lines               |              54 |                57 |
| Identifier-only possible-unused exports |             566 |               704 |
| `apps/api/src/routes/search.ts` lines   |           5,546 |             6,406 |

S2 grew the code and removed no deep coupling. In this branch, the only
coupling removed is the 15 retired S2 modules and their re-exports. The
answer path also gets role names (below). The largest files are still the S0
list, led by `search.ts`, `temporal-truth.ts`, the vault importer index,
`assurance-worker.ts` and `reviews.ts`.

## 1. Names carrying evaluation or iteration labels

The reporter scans runtime source (`apps/*/src`, `apps/*/app`,
`packages/*/src`, excluding tests and fixtures). It treats `S2`, `G<nn>`,
`K42`, `SUFF`, `PR<n>` and `Issue<n>` as labels only when they form a whole
camel-case or snake-case segment. Current result:

| Measure                                     | Count |
| ------------------------------------------- | ----: |
| Labelled identifiers in runtime source      |   258 |
| … with a mechanical label-free proposal     |   254 |
| … whose proposal collides with another name |     4 |
| Runtime files with a labelled file name     |    60 |
| Labelled string values (contracts)          |   321 |
| Comment lines with labels in runtime source |    25 |

The full per-identifier list, with the files that use each identifier and the
proposed name, is in the reporter output. The four collisions need a name
chosen by hand: `s2G25PrivateSink`, `s2G25SemanticReviewers` (server
dependencies), and `S2SourceDocument`, `S2SourceUnit`
(`s2-source-span.ts`).

### Renamed in this change

Every caller was migrated in the same commit. Typecheck and the unit suites
pass. No string value, schema id, error code, flag or route changed.

| Before                                                      | After                                                   |
| ----------------------------------------------------------- | ------------------------------------------------------- |
| `apps/api/src/s2-local-atomic-provider.ts`                  | `apps/api/src/answer-writer-ollama.ts`                  |
| `S2AtomicWriterProvider`                                    | `AnswerWriterProvider`                                  |
| `S2PinnedLocalOllamaWriter`                                 | `PinnedOllamaAnswerWriter`                              |
| `S2LocalWriterPhaseTiming`                                  | `OllamaWriterPhaseTiming`                               |
| `packages/evaluation/src/s2-atomic-native-writer.ts`        | `packages/evaluation/src/atomic-native-writer.ts`       |
| `freezeS2AtomicNativeWriter`, `observeS2AtomicNativeWriter` | `freezeAtomicNativeWriter`, `observeAtomicNativeWriter` |
| `packages/evaluation/src/s2-writer-passage-capture.ts`      | `packages/evaluation/src/writer-passage-capture.ts`     |
| `S2Passage`                                                 | `WriterPassage`                                         |

Six experiment labels (`G36`, `SUFF01`, `G130`, `G132`, `G122`, `G28`) were
also removed from comments in `answer.ts`, `search.ts`,
`source-passage-candidates.ts` and `evidence-reader.ts`, where they only cited
an experiment.

With this change, `/v1/answer` and its Writer providers have no labelled
identifier left. The labelled names still in product files belong to the
evaluation features gated behind them:

| File                                        | Identifiers                                                                                                                                                                                                      | Pending because                                             |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `apps/api/src/server.ts`                    | `registerS2*Routes` (4), `createS2ReviewedSourcePropositionPort`, `S2PrivateShadowReviewSink`, `S2G25SemanticModel`, `S2G25DualSemanticResult`, `s2G25SemanticReviewers`, `s2G25PrivateSink`, 8 `AKP_S2_*` flags | Owner decisions 1–2 (evaluation lab, reviewed-source stack) |
| `apps/api/src/routes/search.ts`             | `S2ContextPhase`, `S2ContextPhaseTiming`, `canDeferS2ContextSourceReader`, `S2AdmissionMode`, `S2AdmissionShadowObservation`, `notifyS2AdmissionShadow`, 5 `AKP_S2_*` flags                                      | Owner decision 1 (`/v1/context` evaluation knobs)           |
| `apps/api/src/source-passage-candidates.ts` | `buildS2PartialLexicalTsqueryParameter`, 4 `AKP_S2_SOURCE_*` flags                                                                                                                                               | Owner decision 1                                            |
| `apps/api/src/runtime-config.ts`            | `AKP_S2_BGE_RERANK_ENABLED`, `AKP_S2_BGE_RERANK_MAX_CANDIDATES` (string values)                                                                                                                                  | Configuration rename needs an upgrade note (decision 3)     |

The 60 runtime files with labelled names are all `s2-*` modules. Renaming them
follows their disposition: if a module is retired, its name goes with it, and
if it is promoted, it is renamed when it moves. Renaming them one at a time
now would only shuffle names inside code that is waiting on a decision.
Labelled test files (`apps/api/test/s2-*`, `packages/*/test/s2-*`) and
`scripts/s2-*` follow the same rule.

The labelled string values are contracts. They include the `/v1/s2/*` routes
in `contracts/openapi.yaml`, the `x-akp-s2-eval-reader-mode` header, error
codes such as `S2_ATOMIC_WRITER_REQUIRES_REVIEWED_SOURCE`, `AKP_S2_*` flag
names, and `akp.s2.*` schema ids. Some schema ids are hashed into frozen
receipts. They change only through a versioned contract change, never as
part of an identifier rename.

## 2. Unused legacy code and exports (S5.4)

The S0 reporter now lists 704 identifier-only candidates. As S0 warned, most
are exported types that the same package uses, or Fastify and MCP
registration surfaces, so they are not evidence of dead code. No candidate was
pruned in bulk.

A real reference check was run for every `s2-*` module. It covered imports,
package re-exports, scripts, live harnesses and routes. Fifteen modules had
no consumer except their own tests and were retired. The scan was repeated
after each removal until nothing else qualified. Two modules with no
consumer, `s2-esa-outcome` and `s2-pipeline-stage-ledger`, are held for the
owner. Before any other candidate is removed, it should get the same
per-symbol check, together with its callers, in one commit.

## 3. Third-party providers and dependencies (S4)

Inventory only. Nothing was removed, because every provider below still has
runtime consumers.

| Provider                           | Runtime consumers                                                                                                      | Activation                                                       |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Marker (`marker-pdf`)              | `apps/extractor/app/adapters/marker_native.py`, `optional.py`, `registry.py`, `document_intelligence.py`               | `marker` extra + `AKP_DOCUMENT_INTELLIGENCE_SELECTION`           |
| Chunkr (`chunkr-ai`)               | `adapters/chunkr_async.py`, `chunkr_runtime.py`, `registry.py`, `main.py` (`AKP_CHUNKR_MODE`)                          | `chunkr` extra; cloud mode sends documents off-host              |
| Docling                            | `adapters/docling_native.py`, `registry.py`; benchmark workflow                                                        | `docling` / `docling-cpu` extras                                 |
| Tesseract OCR                      | `adapters/ocr_local.py`, `registry.py`; extractor Dockerfile                                                           | Installed in the image; deterministic fallback for scans         |
| Remote transcription (Whisper API) | `adapters/transcription.py`                                                                                            | `AKP_TRANSCRIPTION_ENDPOINT`/`_API_KEY`; remote by default       |
| Graphify                           | `packages/project-adapter/src/graphify*.ts`, `apps/worker/src/code-graph-refresh.ts`                                   | CODE graph only                                                  |
| Local BGE reranker                 | `packages/retrieval/src/local-bge-reranker.ts`, `bounded-cross-encoder-rerank.ts`, `server.ts`                         | `AKP_S2_BGE_RERANK_ENABLED` (default off)                        |
| Local E5 embeddings                | `local-semantic-embedding.ts`, `embedding-provider-registry.ts`                                                        | Embedding generation configuration                               |
| Local NLI / extractive QA          | `local-multilingual-nli-evidence.ts`, `local-multilingual-qa-evidence.ts`                                              | Evidence verifier configuration                                  |
| Jira / Linear connectors           | `apps/worker/src/source-connectors.ts`, `external-work-connectors.ts`, `apps/api/src/routes/source-connectors.ts`, MCP | Connector configuration; read-only until sandbox evidence (S4.7) |

`scripts/s2_qdrant_*` and `scripts/s2_haystack_*` are offline benchmark
scripts. Qdrant and Haystack are not runtime dependencies.

Findings in the JavaScript manifests (candidates, not changed here):

- The root `package.json` declares runtime libraries used only by workspaces:
  `@fastify/cors` and `@fastify/rate-limit` (API), `commander` (CLI),
  `gray-matter` (indexing, validation, vault importer), and `mime-types` and
  `@types/mime-types` (worker). Each should move to the workspace that
  imports it.
- Three declared internal edges have no import: `apps/mcp` → `@akp/application`,
  `packages/postgres` → `@akp/domain` and `packages/validation` →
  `@akp/contracts`. Removing them changes the module graph that S0 counts.
- `apps/web` declares `sharp` and `postcss` without importing them. Next.js
  may load them implicitly, so check the production image before removing
  either one.

## 4. Decision to revisit: `search.ts` decomposition (S5.2)

`apps/api/src/routes/search.ts` has 6,406 lines and is imported by
`answer.ts`, `evaluation.ts`, `governance.ts`, `server.ts` and 18 test
files. This change does not refactor it. Measured layout:

| Lines     | Responsibility                                                                                | Proposed owner                                                                                                   |
| --------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1–510     | Graph/raw scope normalization, locator safety, retrieval telemetry                            | `packages/application` scope policy; telemetry stays in API                                                      |
| 510–870   | Answerability partitioning, verifier warnings, S2 evaluation hooks                            | `packages/retrieval` (pure); hooks leave with decision 1                                                         |
| 870–1070  | Persisted context-packet snapshot revalidation                                                | Context-packet use case next to `context-revision-set` in postgres                                               |
| 1070–1640 | Index/revision readiness, planner capabilities, channel selection, model warm-up              | Retrieval planning in `packages/retrieval`; SQL to `packages/postgres`                                           |
| 1640–1795 | Query transformation and lexical/vector row merging                                           | `packages/retrieval`                                                                                             |
| 1796–4330 | `queryKnowledge`: exact, BM25, vector, graph, community, code channels; fusion; answerability | One retrieval use case. SQL per channel in `packages/postgres`, fusion and answerability in `packages/retrieval` |
| 4330–4560 | Authorized retrieval scope resolution and post-inference authority check                      | Application authorization service used by Search, Context and Answer                                             |
| 4560–5015 | `POST /v1/search` and generated-packet `GET` routes                                           | Thin HTTP adapter                                                                                                |
| 5016–6405 | `POST /v1/context`: packet build, source discovery, Reader, revalidation, persistence         | Context-packet use case; HTTP adapter validates and delegates                                                    |

Recommended order: (1) extract the authorization scope and post-inference
check (4330–4560), because `/v1/answer` already depends on them; (2) move
channel SQL to `packages/postgres` one channel at a time, using the existing
lexical-ranking and semantic integration suites as the behavior freeze; (3)
make `/v1/search` and `/v1/context` thin adapters over the two use cases;
(4) delete the evaluation hooks with owner decision 1 rather than moving them.
Each step should be one cutover with no parallel facade (spec C2/C3).

## Pending owner decisions added by this inventory

These extend the list in [S2 technique disposition](s2-technique-disposition.md):

8. Choose names for the four colliding identifiers. Decide whether the 60
   `s2-*` runtime modules that survive their disposition are renamed in one
   pass when they move out of the evaluation track.
9. Version the labelled contract strings (`/v1/s2/*` routes, `AKP_S2_*`
   flags, error codes, `akp.s2.*` schema ids) with an upgrade note, keeping
   ids that frozen receipts hash.
10. Move root-declared runtime libraries to their workspaces and drop the
    three unused internal edges.
11. Approve the `search.ts` decomposition order above as the S5.2 plan.
