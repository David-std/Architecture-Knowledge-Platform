# Runtime naming, legacy code and dependency inventory

This note is the architecture side of the S2 hygiene work (David-std/Architecture-Knowledge-Platform#127). It follows the [repository standards](repository-standards.md) and the removal protocol of the [core redesign specification](core-redesign-execution-spec.md) (C1–C3, S5.1–S5.4), measured against the [S0 inventory](s0-architecture-inventory.md). The per-module decisions are in [S2 technique disposition](s2-technique-disposition.md). The current retrieval and answer architecture is in [answer-pipeline.md](answer-pipeline.md).

## Reproduce

```powershell
node scripts/report-architecture-inventory.mjs > .work/inventory-current.json
node scripts/report-iteration-label-names.mjs > .work/iteration-label-names.json
```

Both reporters are read-only and only propose candidates. Neither decides that anything should be deleted or renamed.

## S5.1 comparison with the S0 baseline

| Indicator                               | S0 (`c2e1552e`) | Before the S2 sweep |     Now |
| --------------------------------------- | --------------: | ------------------: | ------: |
| Tracked JS/TS/Python files in apps/pkgs |             518 |                 696 |     672 |
| Approximate source lines                |         197,522 |             266,921 | 244,474 |
| Product files ≥ 650 lines               |              54 |                  57 |      57 |
| Identifier-only possible-unused exports |             566 |                 704 |     698 |
| `apps/api/src/routes/search.ts` lines   |           5,546 |               6,406 |     415 |

The S2 sweep removed about 22,000 source lines (the source-discovery lab, the reviewed-SOURCE stack and the modules only they used). It moved the answer Writer contract from `@akp/evaluation` to `@akp/retrieval`, which removed the product path's dependency on the evaluation package. It also split the Search route by responsibility. The largest file is now the retrieval engine, `apps/api/src/retrieval/query-knowledge.ts` (3,037 lines), followed by the files S0 already listed: `temporal-truth.ts`, the vault importer index, `assurance-worker.ts` and `reviews.ts`.

## 1. Names carrying evaluation or iteration labels

The reporter scans runtime source (`apps/*/src`, `apps/*/app`, `packages/*/src`, excluding tests and fixtures) for `S2`, `G<nn>`, `K42`, `SUFF`, `PR<n>` and `Issue<n>` when they appear as whole camel-case or snake-case segments.

| Measure                                     | Before | Now |
| ------------------------------------------- | -----: | --: |
| Labelled identifiers in runtime source      |    258 |   2 |
| Runtime files with a labelled file name     |     60 |   0 |
| Labelled string values                      |    321 |  55 |
| Comment lines with labels in runtime source |     25 |   0 |

The two remaining identifiers are the keys of the one-release guard in `apps/api/src/runtime-config.ts` that rejects the pre-0.4 names `AKP_S2_BGE_RERANK_ENABLED` and `AKP_S2_BGE_RERANK_MAX_CANDIDATES`. The guard is removed in the first release after 0.4. The remaining string values are `akp.s2.*` schema ids, `AKP:S2:*` hashing domains and Writer or transformer identifiers. Frozen receipts hash them, so they stay unchanged.

The renames used an AST-only pass: identifiers and import paths changed, strings and comments did not. The changelog upgrade notes list the public effects: removed routes and flags, the renamed BGE settings, the moved Writer exports and the error-code prefixes. Evaluation scripts under `scripts/` and `scripts/evaluation/` keep their `s2` names, because they reproduce S2-stage evidence that the ledger cites.

## 2. Unused legacy code and exports (S5.4)

Every `s2-*` module got a real reference check covering imports, package re-exports, scripts, live harnesses and routes. It was repeated after each removal until no module was left with only its own tests as consumers. That removed 40 modules in total, listed under `retiredModules` in the policy. The S0 reporter still lists 698 identifier-only candidates elsewhere. As S0 warned, most of them are exported types used inside their own package, or framework registration surfaces, so none was pruned in bulk.

## 3. Third-party providers and dependencies (S4)

Every optional provider still has runtime consumers, so none was removed:

| Provider                           | Runtime consumers                                                                                                      | Activation                                                       |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Marker (`marker-pdf`)              | `apps/extractor/app/adapters/marker_native.py`, `optional.py`, `registry.py`, `document_intelligence.py`               | `marker` extra + `AKP_DOCUMENT_INTELLIGENCE_SELECTION`           |
| Chunkr (`chunkr-ai`)               | `adapters/chunkr_async.py`, `chunkr_runtime.py`, `registry.py`, `main.py` (`AKP_CHUNKR_MODE`)                          | `chunkr` extra; cloud mode sends documents off-host              |
| Docling                            | `adapters/docling_native.py`, `registry.py`; benchmark workflow                                                        | `docling` / `docling-cpu` extras                                 |
| Tesseract OCR                      | `adapters/ocr_local.py`, `registry.py`; extractor Dockerfile                                                           | Installed in the image; deterministic fallback for scans         |
| Remote transcription (Whisper API) | `adapters/transcription.py`                                                                                            | `AKP_TRANSCRIPTION_ENDPOINT` / `_API_KEY`                        |
| Image descriptions (vision model)  | `adapters/vision.py`, `ocr_local.py`; `source-markdown-renderer.ts` labels output                                      | `AKP_VISION_ENDPOINT` / `_MODEL` (default off)                   |
| Visual page channel (SigLIP)       | `app/visual.py`; worker `visual-pages.ts`; API `retrieval/visual.ts`; table `visual_page_embeddings`                   | `AKP_VISUAL_PROVIDER` / `AKP_VISUAL_ENABLED` (default off)       |
| Graphify                           | `packages/project-adapter/src/graphify*.ts`, `apps/worker/src/code-graph-refresh.ts`                                   | CODE graph only                                                  |
| Local BGE reranker                 | `packages/retrieval/src/local-bge-reranker.ts`, `bounded-cross-encoder-rerank.ts`, `server.ts`                         | `AKP_BGE_RERANK_ENABLED` (default off)                           |
| Local E5 embeddings                | `local-semantic-embedding.ts`, `embedding-provider-registry.ts`                                                        | Embedding generation configuration                               |
| Local extractive QA                | `local-multilingual-qa-evidence.ts`                                                                                    | Evidence verifier configuration                                  |
| Jira / Linear connectors           | `apps/worker/src/source-connectors.ts`, `external-work-connectors.ts`, `apps/api/src/routes/source-connectors.ts`, MCP | Connector configuration; read-only until sandbox evidence (S4.7) |

Manifest changes made in this sweep:

- The root manifest no longer declares `@fastify/cors`, `@fastify/rate-limit`, `commander`, `gray-matter`, `mime-types` or `@types/mime-types`; the workspaces that import them declare them.
- `apps/api` and `apps/mcp` declare `dotenv`.
- The unused edges `apps/mcp` → `@akp/application`, `@akp/postgres` → `@akp/domain` and `@akp/validation` → `@akp/contracts` were removed.
- `@akp/evaluation` now declares `@akp/retrieval`, which owns the answer Writer contract.

`apps/web` declares `sharp` and `postcss` without importing them. Next.js may load them implicitly, and the web app is being rebuilt elsewhere, so they were left as they are.

## 4. `search.ts` decomposition (S5.2)

Done in the proposed order, one behaviour-preserving step per commit. The moves used the TypeScript language service, so every importer, test and benchmark script changed in the same commit. Each step passed the unit tests, the boundaries check and the answer, lexical BM25, source-to-tool security, principal and security integration suites on a disposable PostgreSQL.

| Responsibility                                                   | Module now                                           |
| ---------------------------------------------------------------- | ---------------------------------------------------- |
| Authorized retrieval scope and post-inference authority check    | `apps/api/src/retrieval/authorized-scope.ts`         |
| Graph and raw scope normalization, path checks, traversal bounds | `apps/api/src/retrieval/scope-policy.ts`             |
| Retrieval engine: channels, fusion, truth, query variants        | `apps/api/src/retrieval/query-knowledge.ts`          |
| Index and revision readiness, planner capabilities, warm-up      | `apps/api/src/retrieval/index-readiness.ts`          |
| Evidence locator sanitization                                    | `apps/api/src/retrieval/evidence-locator.ts`         |
| Answerability wiring shared by Search and Context                | `apps/api/src/retrieval/answerability-assessment.ts` |
| Persisted ContextPacket revalidation                             | `apps/api/src/retrieval/context-snapshot.ts`         |
| `POST /v1/search` adapter                                        | `apps/api/src/routes/search.ts` (415 lines)          |
| `POST /v1/context` and generated packet reads                    | `apps/api/src/routes/context.ts`                     |

### Channel SQL in `@akp/postgres`

Every query the retrieval engine issued now lives in `@akp/postgres`, behind typed functions that take one `KnowledgeRetrievalScope` (space, vaults, permitted paths, raw-source grants, search mode, trust floor). The engine keeps planning, query variants, truth filtering, graph path validation, PPR, fusion and admission wiring, and issues no SQL. It went from 3,136 to 2,221 lines.

| Queries                                                           | Module now                                                       |
| ----------------------------------------------------------------- | ---------------------------------------------------------------- |
| Scope predicates shared by every channel                          | `packages/postgres/src/knowledge-retrieval-scope.ts`             |
| Index revisions, query-variant trace, document and unit hydration | `packages/postgres/src/knowledge-retrieval-records.ts`           |
| Exact, lexical and BM25 channels                                  | `packages/postgres/src/knowledge-retrieval-lexical.ts`           |
| Embedding generations and the vector channel                      | `packages/postgres/src/knowledge-retrieval-vector.ts`            |
| Context-pack, raw-source and project-code channels                | `packages/postgres/src/knowledge-retrieval-document-channels.ts` |
| Typed graph traversal, path documents and community routing       | `packages/postgres/src/knowledge-retrieval-graph.ts`             |

The move was one channel group per commit. The SQL text is unchanged: a check compares every moved query with the one it replaced, and a capture of every query the engine sent during 19 Search, Context and retrieval integration suites (1,854 queries, 47 distinct texts) is identical before and after, with the same parameters apart from the random fixture names each run generates. The scope predicates now refuse a non-UUID vault id and the vector query a non-integer dimension, because both are inlined into SQL; the engine already rejected both earlier.

The rest of the retrieval layer followed the same way, and `apps/api/src/retrieval/` now issues no SQL:

| Queries                                                                                  | Module now                                               |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Warm-up configurations, community availability, vector generation readiness              | `packages/postgres/src/knowledge-retrieval-readiness.ts` |
| As-of lexical revisions, documents by path, historical embedding generations             | `packages/postgres/src/knowledge-retrieval-as-of.ts`     |
| Visual page match and page units                                                         | `packages/postgres/src/knowledge-retrieval-visual.ts`    |
| Stored ContextPacket and continuation reads, current documents for packet revalidation   | `packages/postgres/src/context-packets.ts`               |
| Index revisions with the active community revision (one function for three route copies) | `packages/postgres/src/knowledge-retrieval-records.ts`   |

Every moved query is byte-identical to the one it replaced, except the `search.ts` index read, which now calls the existing `readVaultIndexRevisions`, and two of the three `context.ts` index-with-community reads; those differ only in whitespace. The visual query now refuses a non-integer dimension or page limit, which are inlined into SQL. A capture of every query sent during 25 integration suites (6,642 queries, 2,505 of them from Search, Context and the retrieval modules) has the same texts and counts before and after once whitespace is collapsed, and the same parameters once random fixture ids, timestamps, timings and one token count over random fixture text are masked.

### Route SQL still in the API

`apps/api/src/routes/` issues SQL in one file only: `provider-tasks.ts` (13 `.query(` call sites and one pool connection), which leases ingest jobs and writes their events and is being replaced separately. The other 23 route files issued 267 call sites; they now call typed repository functions in `@akp/postgres`, one module per domain:

| Route files                                                     | Module now (`packages/postgres/src/`)                                                                    |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `reviews.ts`                                                    | `review-records.ts`: review reads and transitions, publication locks, compensation and rollback recovery |
| `operator.ts`                                                   | `operator-records.ts`                                                                                    |
| `knowledge.ts`                                                  | `knowledge-records.ts`, `knowledge-documents.ts`                                                         |
| `governance.ts`                                                 | `knowledge-governance.ts`                                                                                |
| `audit-export.ts`                                               | `audit-export-records.ts`                                                                                |
| `context.ts`                                                    | `context-packets.ts`                                                                                     |
| `ingest.ts`                                                     | `ingest-jobs.ts`                                                                                         |
| `schema-governance.ts`                                          | `schema-dry-runs.ts`                                                                                     |
| `code-knowledge-links.ts`                                       | `code-knowledge-links.ts`                                                                                |
| `sessions.ts`                                                   | `workspace-coordination.ts`                                                                              |
| `assurance.ts`, `source-connectors.ts`, `profile-governance.ts` | the existing `assurance.ts`, `source-connectors.ts`, `knowledge-profile-governance.ts`                   |
| `projects.ts`, `code-graph.ts`                                  | `projects.ts`                                                                                            |
| `evaluation.ts`                                                 | `evaluation-runs.ts`                                                                                     |
| `error-book.ts`                                                 | `error-book.ts`                                                                                          |
| `context-fabric.ts`                                             | `team-context-fabric.ts`                                                                                 |
| `interoperability.ts`                                           | `knowledge-export.ts`                                                                                    |
| `retrieval-settings.ts`                                         | `vault-retrieval-settings.ts`                                                                            |
| `web-auth.ts`                                                   | `web-sessions.ts`                                                                                        |
| `answer.ts`                                                     | `knowledge-documents.ts`                                                                                 |
| `source-original.ts`                                            | `source-objects.ts`                                                                                      |
| `audit.ts`                                                      | `audit-events.ts`                                                                                        |

Transactions keep their boundaries: a route either passes the transaction client to the repository function or the whole transaction moved into one function. The shared `withPostgresTransaction` in `transactions.ts` runs begin, commit, rollback and release; validation that ran inside a transaction (ContextPacket continuation, publication finalization, rollback lifecycle events) still runs inside it. Query text is byte-identical to the route copy it replaced, except where several route copies of one statement became one function (the publication lock insert, the vault revision advance and the publication-recovery update in `reviews.ts`); those differ only in whitespace.

A capture of every query sent during 54 API integration suites (all except `product-lifecycle` and `document-intelligence`, which need the extractor and object store) has 14,271 queries before and 14,271 after. Per suite, the same statements are sent the same number of times once whitespace is collapsed and the random fixture vault ids that retrieval inlines into SQL are masked. The parameters also match once random fixture ids, names, keys, temporary paths, timestamps and timings are masked. The remaining parameter differences come from the fixtures: community keys and ordinals derived from random ids, and the order of fixtures with random names. One Answer test sends two document ids to the post-inference revision check instead of three, because its citation set differs. That difference follows the checkout and not the code: the old route code gives two ids in this checkout, and the new code gives three in the baseline checkout.

Two error paths changed. A session promotion whose transaction cannot connect or roll back now rejects the unattached review and answers 409 instead of 500. A reconciliation whose finalization finds the review no longer PUBLISHING releases its connection before it reads the latest review state; the statements and their order are unchanged.
