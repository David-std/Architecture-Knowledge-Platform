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

Still in the API: index readiness and warm-up (`index-readiness.ts`), as-of reads (`as-of.ts`), persisted packet revalidation (`context-snapshot.ts`) and the visual page channel (`visual.ts`) issue their own queries, as do several routes.
