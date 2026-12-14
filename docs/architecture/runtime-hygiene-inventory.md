# Runtime naming, legacy code and dependency inventory

This note is the architecture side of the S2 hygiene work (David-std/Architecture-Knowledge-Platform#127). It follows the [repository standards](repository-standards.md) and the removal protocol of the [core redesign specification](core-redesign-execution-spec.md) (C1–C3, S5.1–S5.4), measured against the [S0 inventory](s0-architecture-inventory.md). The per-module decisions are in [S2 technique disposition](s2-technique-disposition.md). The current retrieval and answer architecture is in [answer-pipeline.md](answer-pipeline.md).

## Reproduce

```powershell
node scripts/report-architecture-inventory.mjs > .work/inventory-current.json
node scripts/report-iteration-label-names.mjs > .work/iteration-label-names.json
```

Both reporters are read-only and only propose candidates. Neither decides that anything should be deleted or renamed.

## S5.1 comparison with the S0 baseline

The reporter was re-run on this branch and, for the baseline, on a checkout of `c2e1552e`; that run reproduces the S0 figures exactly.

| Indicator                               | S0 (`c2e1552e`) | Before the S2 sweep | After the S2 sweep | Now (2026-12-14) |
| --------------------------------------- | --------------: | ------------------: | -----------------: | ---------------: |
| Tracked JS/TS/Python files in apps/pkgs |             518 |                 696 |                672 |              805 |
| Approximate source lines                |         197,522 |             266,921 |            244,474 |          269,100 |
| Product files ≥ 650 lines               |              54 |                  57 |                 57 |               63 |
| Identifier-only possible-unused exports |             566 |                 704 |                698 |              781 |
| `apps/api/src/routes/search.ts` lines   |           5,546 |               6,406 |                415 |              683 |

Line and file counts grew with S3 and S4 work, so they say little about coupling. The comparison below uses what each S0 concern depended on, measured with `git grep` and the package manifests.

### Coupling removed since S0

| S0 concern                                        | Evidence now                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Search route mixes planning, retrieval and SQL    | `search.ts` is an HTTP adapter (5,546 to 683 lines). Ranking is in `@akp/retrieval` and `apps/api/src/retrieval/`, which issues no SQL; channel SQL is in `@akp/postgres` (S5.2).                                                                                                                                                         |
| Routes issue SQL                                  | `.query(` call sites in `apps/api/src` outside tests: 261 at S0, 16 now. Routes: 235 to 0. The 16 left are in `auth.ts` (3), `idempotency.ts` (5), `review-policy.ts` (7) and `review-draft.ts` (1).                                                                                                                                      |
| API owns projection maintenance                   | `apps/api/src/projections.ts` rebuilt knowledge units, the index revision marker and vector generations with its own SQL and wrapped two `@akp/indexing` functions. The rebuild moved to `@akp/indexing` (`space-projection-rebuild.ts`) and the wrappers were deleted (`e30cf008`).                                                      |
| Marker and Chunkr adapters                        | 18 files in `apps/` and `packages/` named them at S0. None does now apart from extractor tests asserting that neither is a candidate.                                                                                                                                                                                                     |
| Package graph                                     | 49 declared internal edges at S0, 44 now. `@akp/graph` and `@akp/policy` are gone; the edges `@akp/mcp` → `@akp/application`, `@akp/postgres` → `@akp/domain`, `@akp/git-store` → `@akp/domain` and `@akp/validation` → `@akp/contracts` were removed. `@akp/evaluation` now depends on `@akp/retrieval`, which owns the Writer contract. |
| Duplicate path-scope rule in temporal truth reads | The temporal truth store compared prefixes with its own `startsWith`, which let `security/../finance/plan.md` match `security`. It now uses `pathMatchesVaultPrefix`, the rule of every other retrieval hop (`ead4df7c`).                                                                                                                 |
| CLI is a database client                          | The `akp` client imports no database package (`e6b4d1d8`, S5.5). `@akp/postgres` and `@akp/vault-importer` are imported only by the three files of the separate `akp-operator` entry point in `apps/cli/src/operator/`.                                                                                                                   |

### Coupling that remains

| Concern                                          | Where                                                                                                                                                    | Owner          |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| Vault importer parses, stores and projects       | `packages/vault-importer/src/index.ts` (2,572 lines, 33 query call sites) writes documents and knowledge units; `@akp/indexing` imports its link parsers | S5.3 below     |
| Publication business flow in an HTTP route       | `apps/api/src/routes/reviews.ts` (2,004 lines); its SQL is in `@akp/postgres/review-records.ts`, the flow is not in `@akp/application`                   | S5.3 below     |
| Truth-state rules inside the persistence adapter | `packages/postgres/src/temporal-truth.ts` (2,687 lines)                                                                                                  | S5.3 below     |
| Retrieval engine wiring in the API app           | `apps/api/src/retrieval/query-knowledge.ts` (2,442 lines)                                                                                                | S5.2 follow-up |
| Worker issues SQL directly                       | 46 call sites in 9 files of `apps/worker/src` (35 at S0)                                                                                                 | not assigned   |
| Contract surface size                            | `packages/contracts/src/index.ts` (1,371 to 1,736 lines)                                                                                                 | S5.6           |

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

## 2. Large-module review against the owner map (S5.3)

Each S0 file was read against the module table of the [repository standards](repository-standards.md), and a scan compared every top-level function in these files with same-named functions elsewhere in `apps/*/src` and `packages/*/src`. Three findings were provable and fixed; the rest are recorded with the reason they stayed.

**Changed**

- **Projection rebuild in the API (`e30cf008`).** `apps/api/src/projections.ts` rebuilt knowledge units, the vault index revision marker and vector generations for the index rebuild and project scan routes, while `@akp/indexing` owns projection maintenance. It also re-exported `rebuildManagedRelations` and `synchronizeManagedPaths` through a lazy `import("@akp/indexing")` that the same file already imported statically, and kept its own copy of the vault scope guard. `rebuildSpaceProjections` moved to `packages/indexing/src/space-projection-rebuild.ts` with its queries unchanged; the scope guard and the index revision status rule are one module (`vault-index-revision.ts`) shared with the incremental indexer; the routes call `@akp/indexing` directly; the managed repository path checks moved next to `managedRepositoryPath`. The unit test and the vector-preservation integration test moved with the code. Evidence: `@akp/indexing` unit tests (23 passed), the projection, vector-preservation and incremental-index integration suites (7 passed), and the API retrieval-settings, project code graph, multi-vault publication, publication recovery and scoped reindex security suites (18 passed) on a disposable PostgreSQL.
- **Path scope in temporal truth reads (`ead4df7c`).** `PostgresTemporalTruthStore` checked authorization prefixes with its own `startsWith`, unlike every other retrieval hop, so a document path `security/../finance/plan.md` matched the prefix `security`. It now uses `pathMatchesVaultPrefix`. `packages/postgres/test/temporal-truth-path-scope.test.ts` fails on the old code for the traversal case and passes on the new; the temporal truth integration suites (store, query, retrieval, governed proposition) pass.

- **One knowledge-unit writer (`3e0212ae`).** `@akp/indexing` had two writers of `knowledge_units`. Compared with the incremental `rebuildChangedUnits`, the full rebuild (`space-projection-rebuild.ts`) dropped SUPERSEDED documents, so a rebuild removed the superseded editions that the embedding index and generation completeness count (migration 102); wrote empty `source_ids` and no `artifact_id`; read only `document_artifact_schema_version` instead of the frontmatter; and took the index marker lock only after writing. Permissions, locators, structural order, parent units, embedding eligibility and lexical context were computed the same way, and the lexical, BM25 vector and BM25 length columns are generated from those values. Both paths now call `writeKnowledgeUnits` (`knowledge-unit-writer.ts`) with the incremental semantics: superseded units are kept, attribution comes from the frontmatter artifact, then the event source of a single-document pass, and, in a rebuild that has no event, the attribution recorded at the advertised lexical revision (what an incremental pass keeps for documents it did not change). The rebuild locks the marker before writing. `knowledge-unit-writer-parity.integration.test.ts` indexes a fixture with a superseded edition, a frontmatter-attributed extract and an event-attributed note incrementally, rebuilds it, and asserts identical unit rows apart from ids, timestamps and the snapshot revision; it fails on the previous rebuild. The `@akp/indexing` integration suites, the project scan suite and the scoped reindex security test pass.

**Reviewed and left**

| File (lines)                                                                           | Owner per the map                                       | Finding                                                                                                                                                                                                                                                                                                                                    | Why it stayed                                                                                                                                          |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/vault-importer/src/index.ts` (2,572)                                         | IO adapter                                              | Parses Markdown, assigns identity, writes documents and knowledge units (33 query call sites). `@akp/indexing` imports its link parsers.                                                                                                                                                                                                   | One implementation each; moving unit writes to `@akp/indexing` would reverse the package edge and needs its own cutover with import integration tests. |
| `packages/postgres/src/temporal-truth.ts` (2,687)                                      | IO adapter                                              | Holds truth-state evaluation (`temporalFactTruthState`, support evaluation) next to persistence.                                                                                                                                                                                                                                           | No second copy exists. Moving the rules to `@akp/domain` changes the package edge and error ownership; no duplicate to remove.                         |
| `packages/postgres/src/federated-graph.ts` (2,163)                                     | IO adapter                                              | Mirrors the graph domain enums and `graphNodeIdentityKey` of `@akp/contracts` with persistence error codes. The file comment documents the mirror: the package is built with `rootDir=src` and imports no contract source.                                                                                                                 | Using the contract would change validation errors at the storage boundary. The copy is documented and tested on both sides.                            |
| `apps/worker/src/assurance-worker.ts` (2,379)                                          | `apps/worker`                                           | Detector jobs over `@akp/postgres` and `@akp/domain`; no SQL and no same-named function elsewhere.                                                                                                                                                                                                                                         | Splitting it would be file-size work without a boundary to fix.                                                                                        |
| `apps/api/src/routes/reviews.ts` (2,004)                                               | `apps/api` composes; `@akp/application` should own flow | SQL is in `@akp/postgres/review-records.ts`; the publication state machine is still in the route.                                                                                                                                                                                                                                          | Moving the flow into `@akp/application` needs ports for Git and indexing; that is a cutover of its own.                                                |
| `apps/api/src/routes/sessions.ts` (1,778), `context-fabric.ts`, `decision-workflow.ts` | `apps/api`                                              | Three copies of `authorizedSession`. They differ: an agent principal bound to another vault gets 403 in `context-fabric.ts` and 404 in `decision-workflow.ts`; `sessions.ts` checks the bound session but not its vault, and `context-fabric.ts` checks the resolved path prefix instead of the unrestricted-space list the other two use. | Unifying them changes response codes clients see. That belongs to the S5.6 API review with a changelog entry.                                          |
| `packages/postgres/src/workspace-coordination.ts` (1,808)                              | IO adapter                                              | Claims, fencing and events; no duplicate found.                                                                                                                                                                                                                                                                                            | Nothing to consolidate.                                                                                                                                |

## 3. Unused legacy code and exports (S5.4)

Every `s2-*` module got a real reference check covering imports, package re-exports, scripts, live harnesses and routes. It was repeated after each removal until no module was left with only its own tests as consumers. That removed 40 modules in total, listed under `retiredModules` in the policy.

The 566 S0 identifier-only candidates were then checked one by one. For each symbol the check looked for the identifier in every other tracked text file (source, tests, scripts, `contracts/`, docs and evaluation packs), counted its uses inside its own file, and read the declaration for reflection or type-conformance roles. All packages are private, so there are no consumers outside the repository. Every removal was typechecked per package, and the full build and unit tests ran afterwards.

| Classification of the 566 S0 candidates                             | Count | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------- | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| File already removed (`local-multilingual-nli-evidence.ts`)         |    10 | Gone with S2.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Export already removed by the Search decomposition                  |     5 | Gone with S5.2.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Referenced from source or tests now                                 |     6 | Keep.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Referenced only from scripts, `contracts/`, docs or eval packs      |    51 | Keep: 26 are knowledge-profile names that `contracts/knowledge-profile.schema.json` must match, 17 are used by benchmark and verification scripts, the rest are named in docs or eval packs.                                                                                                                                                                                                                                                                                                               |
| Not referenced anywhere, or only by another removed symbol: deleted |    19 | Deleted in `0c74e167`, `92a9d6e6`, `13ef15dd`, `fc3f974e` and `69ecaab7`, including all four S0 examples (`compileGroundedKnowledgeProposal`, `createEmbeddingIndexActivator`, `observationsFromGoldCases`, `currentContextRevisionSet`) `EmbeddingIndexActivator`, the response shapes `OpenAICompatibleEmbeddingData` and `OpenAICompatibleEmbeddingUsage`, and the compatibility aliases `OpenAICompatibleEmbeddingProvider`, `createOpenAICompatibleEmbeddingAdapter` and `OpenAICompatibleInputRole`. |
| Not referenced anywhere: kept                                       |     1 | `localGitSourceConnector` in `apps/worker/src/source-connectors.ts` is the compile-time check that the git-store connector conforms to `SourceConnectorPort`, as the git-store source documents.                                                                                                                                                                                                                                                                                                           |
| Used only in its own app module: export removed                     |     9 | `35ca9df8`; app modules have no package surface.                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Used only in its own file: types                                    |   426 | Keep. They name parameters and results of exported functions; removing the export would leave callers unable to name them.                                                                                                                                                                                                                                                                                                                                                                                 |
| Used only in its own file: values                                   |    39 | Keep for now: 37 are defaults, model ids, error classes and runtime factories of package entry points; 2 are `apps/web` helpers, left alone while the web app is rebuilt. Narrowing a package's surface belongs to the S5.6 API review.                                                                                                                                                                                                                                                                    |

## 4. Third-party providers and dependencies (S4)

Marker and Chunkr were retired on 2026-12-12 by the owner's decision: Docling is the one structured provider and Tesseract the deterministic OCR fallback. Every remaining optional provider has runtime consumers:

| Provider                           | Runtime consumers                                                                                                      | Activation                                                       |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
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

## 5. `search.ts` decomposition (S5.2)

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

`apps/api/src/routes/` issues no SQL. `provider-tasks.ts` (13 `.query(` call sites) left with the route when Marker and Chunkr were retired; the other 23 route files issued 267 call sites; they now call typed repository functions in `@akp/postgres`, one module per domain:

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
