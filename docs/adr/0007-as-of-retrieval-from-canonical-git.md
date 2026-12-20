# ADR 0007 — As-of retrieval from canonical Git

- **Status:** Accepted by the owner 2026-12-09 (option A of the temporal decision). Phases 1 and 2 implemented: Search, Context and Answer (and `akp_search`, `akp_build_context`, `akp_answer`) accept `asOf`; tests in `apps/api/test/as-of-search.integration.test.ts` and `packages/retrieval-engine/test/as-of.test.ts`. Context refuses `asOf` with a session or a reasoning plan. Phase 3 in progress: historical text is filtered by the caller's current path authority and trust floor, and a document superseded at the revision is left out (tests above); historical units are also ranked by the vault's active embedding generation (at most 256 per vault per request, stated as AS_OF_VECTOR_PARTIAL beyond it) and fused with their lexical ranks; graph expansion goes through the same path filter, so a neighbor changed or added after the revision cannot enter, but an integration test on a graph fixture remains. Phase 4 implemented: `--as-of` in the CLI, `asOf` on the MCP tools, a date on the Web's Preguntar and Buscar (feat/web-collaboration), and `GET /v1/documents/{id}?revision=` to show a cited earlier text.
- **Date:** 2026-12-09.
- **Closes when done:** S2.11 (temporal filters constrain expanded and continuation candidates).

## Context

Search, context and answer always read the current revision: the index holds one version of each managed document. History exists elsewhere — `knowledge_versions` keeps each document's body per Git commit, the temporal fact store answers "what was valid at T" for extracted facts, and the operator view and the `TEMPORAL_AT` plan operator read those facts — but no retrieval request can ask what the approved knowledge said on a date. Audits, incident reviews and dated documentation need exactly that: "on 2026-03-01 the retry budget was three attempts", with a citation to the text as it stood, rather than today's text or no answer.

Approved Markdown in the managed Git repository is canonical (ADR 0001). Every past state of the approved knowledge is therefore already preserved as a commit; it does not need a second, time-versioned copy of every index.

## Decision

1. **One as-of input.** `POST /v1/search`, `/v1/context` and `/v1/answer` (and the matching MCP tools and CLI flags) accept an optional `asOf` that is either a timestamp or a managed Git revision. A timestamp resolves to the last managed commit at or before it. The response states the requested value, the resolved revision and its commit time. Without `asOf`, behavior is unchanged.
2. **Pool at that revision.** For the resolved revision R, a managed document's text is its blob at R. Documents unchanged between R and the current projection reuse their current units, vectors and lexical vectors. Documents created, changed or deleted after R are read from Git at R and unitized with the same `parseKnowledgeUnits` rule; their units exist only for that request and are never written to the current projection. Documents created after R do not exist at R; documents deleted after R exist again.
3. **Same ranking, stated limits.** Historical units are scored by the lexical channel over the same pool, and by the vector channel when the configured embedding provider can embed them within a per-request bound; otherwise the response carries `AS_OF_VECTOR_PARTIAL` and the hits came from the lexical channel only. Corpus-wide lexical statistics are the current ones, stated in the response.
4. **Filters are evaluated at R, authority now.** Lifecycle (superseded, tombstoned) and trust follow each document's frontmatter and relations at R. Access is checked with the caller's **current** permissions: an as-of request never reaches a document the caller cannot read today. Graph expansion, aggregate and continuation candidates are drawn only from the as-of pool, so no current-only document or hidden node enters a historical answer (S2.11).
5. **Citations name the revision.** Every citation of an as-of answer carries R, and quote verification runs against the text at R.
6. **Scope.** Managed (published) knowledge only. Imported read-only vaults keep a single snapshot revision; an as-of request that includes one returns `AS_OF_UNSUPPORTED_VAULT` for it rather than silently mixing current text.

## Phases and evidence

| Phase | Delivers                                                                                                    | Evidence that closes it                                                                                                                                              |
| ----- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `asOf` on Search: revision resolution, the as-of pool, lexical scoring of historical units, response fields | Integration test: a document changed, a document added and a document deleted after R; search at R returns the old text, omits the new one and finds the deleted one |
| 2     | Context and Answer at R, citations with R, quote verification against R                                     | Integration test: an answer at R quotes the old value and cites R; the same question now quotes the new value                                                        |
| 3     | Vector channel for historical units within a bound; graph and continuation candidates limited to the pool   | S2.11 tests: a document readable now but superseded at R, a document the caller cannot read now, and a graph neighbor added after R never enter an as-of context     |
| 4     | MCP, CLI and Web (as-of picker on Ask and Search)                                                           | Contract validation, a browser step that asks the same question now and at an earlier date                                                                           |

## Consequences

As-of requests cost more than current ones in proportion to how much changed since R; the per-request bound and the stated partial-vector warning keep that visible. No historical index is stored, so storage does not grow with history, and the current projection keeps a single implementation.
