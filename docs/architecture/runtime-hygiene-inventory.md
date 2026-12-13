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

Counted as `.query(` call sites per route file after the move (280 in total, from 290). Moved in this pass: the only `search.ts` query, five `context.ts` reads, the three `source-screening.ts` lookups and the `source-classification.ts` source lookup.

| Route file                | Queries | Why it stays for now                                                                                                                                                                                                                          |
| ------------------------- | ------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reviews.ts`              |      65 | Review, publication lock and ingest-job state transitions in transactions; needs a review repository module, not a mechanical move                                                                                                            |
| `operator.ts`             |      37 | Operator reads and repairs across connectors, principals, memberships and ingest jobs; belongs to the S5.5 administrative boundary                                                                                                            |
| `knowledge.ts`            |      30 | Document, source, artifact and relation reads with route-specific shapes; no knowledge document repository module exists                                                                                                                      |
| `governance.ts`           |      26 | Contradiction, downstream impact and lifecycle writes; no governance repository module exists                                                                                                                                                 |
| `audit-export.ts`         |      14 | Export sampling queries; candidates for `@akp/audit-export`, which owns the export format                                                                                                                                                     |
| `context.ts`              |      13 | Session and object-reference scope, principal state, reasoning trace write and verify, conflict members and counterparts, detail read, and the five statements of the packet persistence transaction, whose payload validation runs inside it |
| `provider-tasks.ts`       |      13 | Ingest job leasing and event writes; belongs with the worker job repository                                                                                                                                                                   |
| `ingest.ts`               |      10 | Ingest job creation and events; same owner as `provider-tasks.ts`                                                                                                                                                                             |
| `schema-governance.ts`    |       8 | Schema dry runs over documents and relations; `knowledge-profile-governance.ts` covers profiles, not schema dry runs                                                                                                                          |
| `code-knowledge-links.ts` |       8 | Link writes joined with reviews and projects; no code-link repository module exists                                                                                                                                                           |
| `sessions.ts`             |       7 | Session review and project reads; `workspace-coordination.ts` does not cover them                                                                                                                                                             |
| `assurance.ts`            |       7 | Run and finding reads; `assurance.ts` in `@akp/postgres` matches, but no API test exercises these routes, so the move waits for one                                                                                                           |
| `projects.ts`             |       6 | Project registration and reads; no project repository module exists                                                                                                                                                                           |
| `evaluation.ts`           |       6 | Evaluation run and case reads; `@akp/evaluation` owns the format, not the tables                                                                                                                                                              |
| `error-book.ts`           |       6 | Error-book reads and writes; no repository module exists                                                                                                                                                                                      |
| `context-fabric.ts`       |       5 | Organization, vault and connector checkpoint lookups; partly matched by `team-context-fabric.ts`, not covered by the capture suites                                                                                                           |
| `interoperability.ts`     |       4 | Export reads of documents, relations and evidence with export-specific shapes                                                                                                                                                                 |
| `retrieval-settings.ts`   |       3 | Vault retrieval settings read and write; no settings repository module exists                                                                                                                                                                 |
| `web-auth.ts`             |       2 | Web session reads and writes; belongs with authentication, not retrieval                                                                                                                                                                      |
| `source-connectors.ts`    |       2 | Connector registration reads for webhooks; `source-connectors.ts` in `@akp/postgres` matches, but no API test exercises these routes                                                                                                          |
| `profile-governance.ts`   |       2 | Profile revision and dry-run reads with a lateral join; small, not covered by the capture suites                                                                                                                                              |
| `code-graph.ts`           |       2 | Project metadata lookups; no project repository module exists                                                                                                                                                                                 |
| `answer.ts`               |       2 | Document spans and the post-inference revision re-check; both need a document read the Answer path shares with Search                                                                                                                         |
| `source-original.ts`      |       1 | Source object lookup for the original bytes; no source repository module exists                                                                                                                                                               |
| `audit.ts`                |       1 | Audit event listing; no audit repository module exists                                                                                                                                                                                        |
