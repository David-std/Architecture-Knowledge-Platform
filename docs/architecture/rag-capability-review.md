# RAG capability review and improvement plan (2026-12-02)

This review checks AKP against eight well-known RAG failure modes and the eight common RAG architectures (naive, corrective, HyDE, graph, hybrid, adaptive, agentic, multimodal). For each item it records what AKP already has, what has been measured, the gap, and the evaluation that would prove a change. It is a plan for review, not a claim that any capability is proven.

## Evaluation rule: measure the product, not the test vault

The imported Markdown vaults used in earlier audits are **test data**. Their front matter, headings and wiki-link structure come from a personal knowledge graph and give AKP structure that an ordinary RAG deployment never receives. A real RAG system ingests PDFs, slides, spreadsheets, scans, images, audio and web pages, chunks them itself and answers from its own vector, lexical and graph indexes.

So every claim in this plan must be measured on **raw files ingested through the product's own pipeline** (`apps/extractor` → worker → chunking → embeddings, lexical vectors and graph projection), never on hand-structured vault Markdown. Vault-based numbers stay valid for Markdown ingestion only and must be labelled that way. Comparisons with other systems use the same raw files for both.

## Part 1 — Retrieval failure modes

The four failures below share one root cause: the model never received the right chunk. A stronger writer model only produces a better-worded wrong answer.

| #   | Failure                                                                                                                    | Fix                                                                                          | AKP today                                                                                                                                                                                                         | Gap and next step                                                                                                                                                                                                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | **Vocabulary mismatch.** "Company order" retrieves the 30-day consumer rule; the 14-day rule says "B2B".                   | Hybrid search (dense + exact lexical) and a reranker.                                        | Dense (E5) + lexical tsvector + OR assertion recall fused by RRF; optional bounded BGE cross-encoder rerank (`AKP_BGE_RERANK_ENABLED`, off by default); `synonyms` and `paraphrases` eval packs.                  | Reranker is not on by default and has no raw-file evidence. Measure R@k with and without rerank on the raw-file pack (Part 4); add synonym/acronym cases (B2B ↔ company) to the adversarial set, not to runtime heuristics.                                                            |
| F2  | **Entity loss.** A chunk says "penalty is 20%" but the supplier's name is on page 1, so the answer cites supplier B for A. | Contextual chunks: prepend document and section ("Supplier B contract, clause 7").           | `title-heading-v1` embedding input (`packages/retrieval/src/embedding-input.ts`); measured +0.053 R@10 on one vault (`retrieval-flow-audit.md`). Lexical vectors carry the heading path.                          | Opt-in `document-context-v1` adds the document lead and page/slide/sheet to title and section (see Status). On the raw-file dev pack it ranks about the same as `title-heading-v1`; the pack has no PDF case whose entity appears only on page 1, so that failure is still unmeasured. |
| F3  | **Split exception.** "Mon–Fri 9–18" and "except August 8–15" fall in different chunks; only the first arrives.             | Paragraph-respecting chunks, small overlap, sibling expansion.                               | Structural chunking by heading/paragraph/list/table (`chunking.ts`); siblings and section containers are kept; `structural-context.ts`. No overlap. Audit item 8 (split long units) and table-row units are open. | Add an `exception-continuity` adversarial pack: the qualifier sits in the next paragraph, the next page, or a footnote. Measure whether admission sends both units.                                                                                                                    |
| F4  | **Stale or duplicate versions.** Three versions of one policy; the old one is cited confidently.                           | Clean, deduplicate and decide which version governs before indexing.                         | Strong: Git revision pinning, lifecycle states, bi-temporal truth, supersession, `stale-data` eval pack, revision-scoped retrieval.                                                                               | Duplicate detection for **raw uploads** (near-identical PDFs with different names) is not measured. Add near-duplicate detection at ingestion with an explicit "which version governs" review step.                                                                                    |
| F5  | **Bad chunking cuts answers in half**; the model fills the rest by inventing.                                              | Semantic sections with overlap.                                                              | Covered by F3 work; extracted PDFs still lose headings (`ingestion-chunking-audit.md`).                                                                                                                           | Provider heading hierarchy (Docling) and layout-aware de-hyphenation are audit items 4–5.                                                                                                                                                                                              |
| F6  | **Retrieval is never evaluated**; teams grade only the final answer.                                                       | A question set that checks which chunks were retrieved.                                      | Strong: retrieval traces, R@k/MRR harnesses, held-out policy (`policies/retrieval-generality.md`).                                                                                                                | Extend the harness to report **retrieval and answer separately** on the raw-file pack, so a regression can be traced to a stage.                                                                                                                                                       |
| F7  | **No "I don't know".** The model answers anyway when nothing relevant was found.                                           | Instruct and enforce abstention.                                                             | Strong and deterministic: answerability gates, evidence admission, `no-answer` pack, `NO_CANDIDATES`/`EXPLORATORY_ONLY` outcomes. Abstention is a runtime decision, not a prompt request.                         | Report false-abstention rate next to hallucination rate; over-abstention is the usual cost.                                                                                                                                                                                            |
| F8  | **Image-only answers.** The answer is a figure; text RAG returns "see figure 7".                                           | Vision captions, multimodal embeddings, page-as-image retrieval, page and figure provenance. | Extractor has OCR, Docling and transcription adapters (Marker and Chunkr retired 2026-12-12); optional generated image descriptions (`AKP_VISION_*`, see Status). Locators exist per block.                       | See Part 3.                                                                                                                                                                                                                                                                            |

## Part 2 — The eight RAG architectures

| Architecture | What it adds                                                                                    | AKP today                                                                                                                                                                                                                                                                                                                                                                                                                                              | Verdict and work                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Naive        | Embed question, top-k, generate.                                                                | Not the default; kept only as an evaluation baseline arm.                                                                                                                                                                                                                                                                                                                                                                                              | Keep as the A/B floor in every benchmark.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Corrective   | Grade retrieved chunks before answering; retry or widen the search when they do not support it. | Evidence admission, support verifier, local NLI/QA evidence and answerability already grade evidence and abstain. One narrow corrective step exists: when the Writer abstains over mixed passages, `answer.focusedRetry` (on by default) retries once on the leading document alone. Search can run one corrective second pass with transformed queries when the first pass admits nothing (`AKP_QUERY_TRANSFORM_MODE=on-weak-retrieval`, see Status). | Add a bounded corrective loop: when admission rejects all evidence, re-query once with a transformed query (decomposition or HyDE) and a wider pool, then grade again. The web-search fallback of the original pattern is **out of scope by default**: external content is untrusted and outside the governed corpus. If ever added, it must be an opt-in connector whose results are labelled `UNVERIFIED`, flagged by screening and never cited as approved. |
| HyDE         | Search with a generated hypothetical answer, which looks more like a document than a question.  | `query-transform.ts` defines `HYDE`, `DECOMPOSITION` and `MULTI_QUERY` transformation kinds with validation.                                                                                                                                                                                                                                                                                                                                           | Measure HyDE as one corrective-loop strategy, not as the default path; it costs one writer call and can inject the model's prior.                                                                                                                                                                                                                                                                                                                              |
| Graph        | Store relations between entities (customers, contracts, suppliers).                             | Federated multi-graph (epistemic, catalog, code, runtime, temporal, work, community), PPR, community and DRIFT strategies, typed multi-hop graph execution.                                                                                                                                                                                                                                                                                            | Graph extraction for **raw files** (entities and relations from an ingested PDF contract) is the gap; today graph edges come mostly from structured Markdown and code. Evaluate on the raw-file pack with relation questions ("which suppliers share the 20% penalty clause?").                                                                                                                                                                                |
| Hybrid       | Combine graph and vectors (and lexical).                                                        | RRF over dense, lexical, assertion recall and graph/PPR channels; query planner chooses channels.                                                                                                                                                                                                                                                                                                                                                      | Evaluate the **whole function** end to end, not each channel in isolation: one pack, one score, channel ablations reported against it.                                                                                                                                                                                                                                                                                                                         |
| Adaptive     | Decide per query whether it is a simple lookup or needs multi-step reasoning.                   | `classifyQueryShape` and `planQuery` (`query-planner.ts`) route by intent to `LOCAL`, `GLOBAL`, `DRIFT` or `ASSOCIATIVE`; bounded typed reasoning plans. Routing now only adds channels: every retrieval intent keeps exact, lexical and an available vector channel (see Status).                                                                                                                                                                     | Score the router itself: label a mixed set of lookup, comparison, global-synthesis and multi-hop questions and report routing accuracy, cost per class and answer accuracy per class. Routing must never remove a channel that held-out data shows is needed.                                                                                                                                                                                                  |
| Agentic      | Agents with memory and planning call tools on their own.                                        | Agent principals, MCP server, work claims with lease/fencing, handoffs, revision pinning, governed proposals, reasoning executor; W2 source-to-tool benchmark (`docs/security/source-to-tool-evaluation.md`).                                                                                                                                                                                                                                          | The platform is the governed tool and context layer; it does not need to embed an orchestration framework. Orchestrators such as LangGraph should be **clients**: document a LangGraph (and plain function-calling) reference agent that uses AKP through MCP or HTTP, and measure task utility and safety with the W2 harness. Tool coverage gaps found by that harness become MCP tools.                                                                     |
| Multimodal   | Read images and figures as well as text.                                                        | See Part 3.                                                                                                                                                                                                                                                                                                                                                                                                                                            | Highest-value gap.                                                                                                                                                                                                                                                                                                                                                                                                                                             |

### Hybrid weighting (alpha)

Vector databases such as Weaviate, Qdrant, Milvus, Pinecone and Chroma ship hybrid search natively and expose one weight, usually called alpha, that moves the score between dense similarity (meaning) and sparse/BM25 matching (exact words). AKP does hybrid search inside PostgreSQL (pgvector and `tsvector`) and fuses channels with weighted RRF (`packages/retrieval/src/rrf.ts`, one `channelWeight` per channel). The retrieval audit already showed the weight matters: lowering the lexical weight from 1.5 to 0.5 moved R@1 from .442 to .516 on one vault.

Gaps against that practice:

1. **The weight is an operator setting (done).** `hybrid: { fusion, weights: { exact, lexical, vector, graph } }` in a knowledge base's retrieval settings, applied alike by Search, Context and Answer, editable in the web console, and reported in every Search response and Context packet (`fusion`). Context previously ignored the knowledge base's lexical and rerank settings; it now applies them.
2. **Fusion method is fixed.** RRF uses only ranks; alpha-style engines combine normalized scores. Evaluate both on the raw-file pack (RRF, convex combination with min-max or z-score normalization, and distribution-based score fusion) and keep RRF unless another wins on held-out data.
3. **Per-query alpha (done, opt-in).** Identifier-heavy questions (codes, references, "B2B") benefit from more lexical weight; paraphrased questions from more vector weight. `hybrid.adaptiveAlpha` scales the exact and lexical weights against the vector weight per question, only from character shapes (identifier tokens, quoted phrases, numbers, question length), following the retrieval generality policy. Measured in Status.
4. **Swappable store.** PostgreSQL stays the default because it keeps revision, trust and path scope in the same transaction as the indexes. An external vector database would be a retrieval provider option only if it can enforce the same vault, space and path filters at query time and pass the same isolation tests; otherwise filtering after retrieval leaks counts and loses recall.

The target is not one of the eight; it is a **governed composition**: hybrid retrieval with graph channels, an adaptive router that only adds channels, a corrective grade-and-retry loop that ends in honest abstention, multimodal ingestion, and an agent-facing tool surface with server-enforced trust floors. Each part is a configuration option with its own provider role, like the existing rerank, ingestion, judge and writer roles.

## Part 3 — Multimodal ingestion and retrieval

Three failure examples define the target: an assembly manual that is only drawings ("see figure 7"); a warning light the user can describe but not name; a router port that a diagram explains in one second and a paragraph does not.

| Option                                                      | How                                                                                       | Cost and risk                                                             | AKP plan                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1 Vision captions                                          | A vision model describes each figure in text; the caption is indexed with the page text.  | Cheap at query time. A wrong caption is stored and retrieved confidently. | Add a `vision` provider role to the extractor registry (local first, hosted optional). Captions are units of type `IMAGE` with `MACHINE_SUPPORTED` trust, the figure's page and bounding box, the caption model and digest. They never outrank reviewed text by trust. |
| M2 Multimodal embeddings                                    | Images and text share one vector space; a photo of the warning light finds its page.      | New embedding generation; image queries need an upload path.              | Add as a separate embedding generation and an optional query-by-image Search input. Off by default until measured.                                                                                                                                                     |
| M3 Page-as-image retrieval (ColPali-style late interaction) | Each page is indexed as an image without OCR or chunking; drawing and text stay together. | Most storage and compute; needs a late-interaction index.                 | Research arm only, behind a provider flag, evaluated against M1+M2 on the same pack.                                                                                                                                                                                   |
| M4 Page and figure provenance                               | Every answer says which page and figure it came from and can return the figure.           | Storage for crops.                                                        | AKP already keeps block locators. Make citations carry `page`, `figureId` and a crop reference, and let the Web console and MCP return the crop. This is the cheapest high-value step and should come first.                                                           |

Order: M4 → M1 → M2 → M3, each gated by the raw-file benchmark below.

## Part 4 — Raw-file benchmark (W3 evaluation)

A generic, redistributable pack under `evals/generic/multimodal-ingestion/`, built only from synthetic or openly licensed files, ingested through the extractor and worker:

- **File types:** born-digital PDF, scanned PDF, DOCX, PPTX, XLSX/CSV, HTML, PNG/JPEG figures, an image-only manual, an audio clip with transcription, and Markdown as the control.
- **Question classes:** vocabulary mismatch (F1), entity carried from another page (F2), exception in the next paragraph or page (F3), conflicting versions (F4), unanswerable (F7), figure-only answers (F8), description-of-image queries ("orange horseshoe light"), table cell lookups, and relation questions for graph retrieval.
- **Metrics per stage:** extraction completeness (characters, tables, figures recovered against a manifest), retrieval R@k and MRR per class, admission precision, answer accuracy, citation page/figure accuracy, false-abstention rate, latency and storage.
- **Arms:** naive dense baseline; current hybrid; + rerank; + contextual extracted-document header; + vision captions; + multimodal embeddings; + corrective retry; adaptive routing on/off.
- **Discipline:** dev and frozen held-out splits with SHA-256 manifests, as in the source-to-tool protocol; no runtime rule may mention a pack's entities (retrieval generality policy).

## Part 5 — RAG, LoRA and full fine-tuning

RAG controls **what the model knows** and is the right tool for changing, governed knowledge with citations. LoRA trains a small adapter on a frozen model and changes **how it behaves**: tone, format, domain style, tool-call discipline. Full fine-tuning is rarely worth its cost.

Where LoRA could help AKP, as measured options rather than defaults:

1. **Local agent tool discipline.** The W2 runs show small local models stop after answering, invent optional parameters and claim success without calling tools. A LoRA trained on correct AKP MCP trajectories could close part of the gap to hosted models. Training data must come from the dev split only; the held-out split stays untouched.
2. **Writer format.** A writer adapter for the citation-and-abstention format reduces format failures, not factual ones.
3. **Never for facts.** Knowledge stays in Git and the indexes; an adapter that memorizes corpus content breaks revision pinning and access control.

Adapters are a provider option (base model, adapter id, digest) recorded with every answer like the existing writer digest, and they need the same held-out evidence as any other provider change.

## Priorities

1. Raw-file benchmark pack and per-stage report (Part 4) — without it nothing below is provable.
2. Page/figure provenance in citations (M4).
3. Rerank, contextual extracted-document headers and a configurable hybrid weight (alpha) measured on raw files (F1, F2).
4. Exception-continuity and near-duplicate packs (F3, F4).
5. Vision caption provider role (M1).
6. Bounded corrective retry loop and router accuracy report (corrective, adaptive).
7. Raw-file graph extraction (graph).
8. Reference orchestrator clients (LangGraph, plain function calling) through MCP, scored by the W2 harness (agentic).
9. Multimodal embeddings, then page-as-image research arm (M2, M3).
10. LoRA tool-discipline adapter for local agents, only if hosted-model comparisons show the gap is behavioral.

## Status and measured results (2026-12-02)

Implemented since this review, each off by default unless stated:

- **M4 page provenance.** Search hits and Answer citations carry `sourceLocation` (page, slide, sheet, table, row, column) from extraction locators.
- **Hybrid weights.** Per knowledge base, as described above.
- **Corrective retrieval.** `AKP_QUERY_TRANSFORM_MODE=on-weak-retrieval` runs the configured transformer only when the original query admits nothing, and reports `correctiveRetrieval`.
- **M1 vision descriptions.** An administrator-configured OpenAI-compatible vision model describes each image and OCR-routed page, anchored on that page's OCR text. Unlike the plan above, descriptions are not separate `IMAGE` units with their own trust tier: they are figure items in the review draft, labelled `Generated image description`, so the reviewer approves or removes them with the document. Once approved they carry the document's trust.
- **F4 versions.** Compilation proposes `supersedes` / `superseded_by` between editions of one document when the titles share a family and an edition order and the bodies share most of their text (word 3-shingle Jaccard with figures masked: at least 0.5 for a bare year or date, 0.3 for an explicit version marker; the review reason states the share). A title year alone is not edition evidence: it often names the subject, and different events or seasons such as "2014 elections" and "2018 elections" stay independent. the index derives `SUPERSEDED` from the approved relation. A superseded edition stays embedded and retrievable at its own rank, is never admitted evidence, and reaches the Writer labelled `superseded edition`, so a question about either edition (for example 2024 and 2025) is answerable and the answer says which edition was replaced.
- **Extraction fixes found by the pack.** Image-only PDF pages route to OCR by content rather than file name; slide items use the shared item kinds; the vector revision advances only with an active embedding generation.

Raw-file pack (12 files, 16 questions, 2 unanswerable), dense E5 + lexical hybrid, local models only (`gemma3:4b` vision, `qwen2.5:7b-instruct` writer and translator, BGE v2-m3 reranker). Each arm adds to the one above it. These are development-split numbers on a small synthetic pack, one run each; they show direction, not a held-out result.

| Arm                                         | Fact recall | Candidate R@10 | Admitted R@10 | Page accuracy | Correct answers | False abstention | Forbidden fact stated |
| ------------------------------------------- | ----------: | -------------: | ------------: | ------------: | --------------- | ---------------: | --------------------: |
| Hybrid, no vision (retrieval only)          |       0.867 |          0.929 |         0.714 |           0.5 | —               |                — |                     — |
| + vision descriptions, first prompt         |       0.933 |            1.0 |         0.714 |           0.5 | 0.688           |            0.286 |                     0 |
| + descriptions anchored on OCR, ingest lang |         1.0 |            1.0 |         0.714 |           0.5 | 0.813 (one 503) |            0.214 |                     0 |
| + corrective query translation              |         1.0 |            1.0 |         0.714 |           0.5 | 0.875           |            0.143 |                     0 |
| + BGE cross-encoder rerank                  |         1.0 |            1.0 |         0.714 |          0.75 | 0.813 (one 503) |            0.214 |                     0 |

Both unanswerable questions were abstained in every answer arm. A 503 is the Writer timing out on a local model server shared with another benchmark, and it counts as a wrong answer above. **Excluding 503s, the last three arms answer the same questions correctly**: their differences in correct answers are timeouts, not effects of translation or rerank. The vision prompt was revised after reading this pack's misses, so its gain is tuned on this pack, which has no held-out split yet.

What the per-stage report shows:

1. **Remaining misses are Writer abstentions, not retrieval.** With rerank, the gold document reaches the Writer for every answerable question that got a Writer response. `qwen2.5:7b-instruct` still abstains when the source says "B2B" and the question says "business customers", and when the question says "horseshoe-shaped light" and the description says "tyre symbol". Both follow the instruction not to borrow an adjacent fact; a stronger Writer is the next arm, not a looser prompt.
2. **Rerank corrected one page of four.** For the English B2B question the top gold passage is now the B2B page; for the Spanish one it is still the consumer page. Page accuracy has only four scored questions.
3. **Corrective translation changed no answer.** The English question's Spanish variant ("clientes de negocios") still does not match "Pedidos B2B".
4. **Description language matters.** Without a language, the 4B vision model wrote some descriptions in English for Spanish images; the ingest `language` option and OCR anchoring fixed it.
5. **Admitted R@10 stays at 0.714.** Retrieval-only admission does not admit figure descriptions or the cross-lingual match; Answer still reads them as ranked context. Admission is deliberately conservative and is not changed for this pack.

### F2 contextual passage headers (2026-12-03)

`AKP_EMBEDDING_PASSAGE_CONTEXT=document-context-v1` (off by default) prefixes each embedded passage with the document title, its first paragraph (`About:`, at most 200 code points), the unit's page, slide or sheet (`Location:`) and its section. The header is deterministic: no model writes it. It is a new input strategy, so it builds a new embedding generation. Existing generations keep their vectors and fingerprints. Migration 103 recomputes the same text in PostgreSQL. Vectors are therefore validated against the exact lead, locator, heading and body, and editing a document's first paragraph re-embeds that document. The lexical channel is unchanged. A generated summary as the `About` line would need its own opt-in provider role. It is not implemented or measured.

Raw-file dev pack (24 files, 54 answerable questions), dense E5 + lexical hybrid, no rerank, vision off, retrieval and Answer context only (no Writer). Each arm was ingested into its own fresh database, one run each:

| Passage context       | Recall@1 | Recall@10 | Admitted | Gold in context |
| --------------------- | -------: | --------: | -------: | --------------: |
| `body-v1` (default)   |    35/54 |     48/54 |    17/54 |           36/54 |
| `title-heading-v1`    |    37/54 |     49/54 |    17/54 |           39/54 |
| `document-context-v1` |    38/54 |     49/54 |    17/54 |           40/54 |

| Class (R@1 / R@10 / admitted / in context) | `body-v1`      | `title-heading-v1` | `document-context-v1` |
| ------------------------------------------ | -------------- | ------------------ | --------------------- |
| entity-carry (5)                           | 4 / 5 / 2 / 4  | 4 / 5 / 2 / 5      | 4 / 5 / 2 / 5         |
| multi-fact (5)                             | 5 / 5 / 3 / 5  | 5 / 5 / 3 / 5      | 5 / 5 / 3 / 5         |
| vocabulary-mismatch (10)                   | 8 / 10 / 1 / 8 | 9 / 10 / 1 / 9     | 8 / 10 / 1 / 8        |
| table-cell (5)                             | 3 / 5 / 4 / 3  | 4 / 5 / 4 / 4      | 4 / 5 / 4 / 4         |

What it shows:

1. **Most of the gain comes from title and section, which `title-heading-v1` already had.** The one entity-carry question that moved (the detector panel, rank 3 to 2, now in context) moved with both headers. In this pack, most entity-carry documents are DOCX, HTML or Markdown files whose heading names the entity. The extracted PDF case was already at rank 1.
2. **`document-context-v1` against `title-heading-v1`: +1 R@1, +1 in context, within noise.** Thirteen questions changed rank between arms, mostly cross-lingual ones (better: q12, q16; worse: q09, q11, q13, q18). With 54 questions and one run, a one-question difference is not evidence.
3. **Table rows already carry their column names.** In both header arms the `Section` line of a spreadsheet row includes the renderer heading `Table columns: …`, with the sheet name on `Location`. That is why one table question moved from rank 2 to rank 1. The row body still lists bare values, so a question about one column of a wide sheet depends on the embedding matching across the whole header line.
4. **Admission does not move.** Admitted is decided by the deterministic support gate, not by ranking, so it is the same in every arm.
5. **The lexical channel is not changed.** The dense result gives no reason to add the lead to BM25: that would need a new generated column and its own measurement.

The option stays off. Before promoting it, the pack needs F2 cases where the entity is named only in the first page of a multi-page PDF or slide deck, with an adversarial twin (two documents of the same template for different parties), measured on the held-out split.

Next measurements: Writer comparison (`qwen3.5:9b`, a hosted model) on the same arms; three repeats per arm for variance; the frozen held-out split once the arms are fixed.

### Adaptive routing and per-query alpha (2026-12-03)

**Router accuracy.** `scripts/query-routing-evaluation.ts` scores `planQuery` on `evals/generic/query-routing/development.json`: 84 labelled questions, 7 English and 7 Spanish per class, in neutral domains. Accuracy counts an accepted intent per class; cost is planned channels plus graph hops plus one for a community strategy, with every optional capability available.

| Class            | Correct route | Intents chosen                                                            | Cost | Plans missing a base channel, before → after |
| ---------------- | ------------: | ------------------------------------------------------------------------- | ---: | -------------------------------------------- |
| lookup           |          7/14 | CONCEPTUAL 7, SOURCE_VERIFICATION 3, IMPACT 2, PROJECT_CODE 1, WORKFLOW 1 | 5.21 | 2 (lexical) → 0                              |
| paraphrased      |         14/14 | CONCEPTUAL 14                                                             |    4 | 0 → 0                                        |
| identifier-heavy |          8/14 | EXACT_LOOKUP 6, CONCEPTUAL 6, PROJECT_CODE 2                              |    4 | 0 → 0                                        |
| comparison       |          5/14 | CONCEPTUAL 7, COMPARISON 5, PROJECT_CODE 1, WORKFLOW 1                    | 4.21 | 0 → 0                                        |
| global-synthesis |          4/14 | CONCEPTUAL 10, GLOBAL_SYNTHESIS 4                                         | 4.57 | 4 (exact) → 0                                |
| multi-hop        |          5/14 | CONCEPTUAL 9, IMPACT 5                                                    | 5.43 | 5 (lexical) → 0                              |

Overall 43/84. Misroutes come from single words with a second meaning ("affect", "file", "cita", "fuente", "pasos") and from comparison, global and multi-hop wording the intent rules do not list. The router no longer drops a base channel: `IMPACT_ANALYSIS` lost lexical and `GLOBAL_SYNTHESIS` lost exact, so the 11 plans above (and any misrouted lookup) fell back to fewer retrievers. Accuracy is unchanged: adding vocabulary to the router is barred by the generality policy, and a misroute now costs extra channels rather than recall. The intent rules and the shape classifier disagree (the shape classifier already accepts "síntesis", "trace", "difference"); deriving intent from shape is the next routing change to measure.

**Intent derived from shape (2026-12-13).** `planQuery` no longer has intent keywords of its own. It classifies the text's `QueryShape` and takes the first signal in a fixed structural order: literal identifier → `EXACT_LOOKUP`, relation chain (`multiHop`) → `IMPACT_ANALYSIS`, `comparison`, `corpusGlobalSynthesis`, code symbol or path → `PROJECT_CODE`, `sourceVerification`, work process → `WORKFLOW_EXECUTION`, otherwise `CONCEPTUAL`. Code, source and work-process cues come last because their words ("file", "source", "cita", "proceso") also occur in ordinary lookups. Runtime-supplied shape signals still add context to a plan but do not select its intent. The four intent-only patterns were deleted from the generality baseline; the two impact patterns were moved, unchanged, into the `multiHop` signal so there is one vocabulary. No word was added.

Development on `development.json` chose between pure shape derivation (47/84; multi-hop fell to 4/14 because the shape signal lacked "affected", "downstream", "dependen") and the variant with the impact patterns moved into `multiHop` (49/84). The second was selected on development only, then run once on `evals/generic/query-routing/holdout.json`: 84 new questions, 7 English and 7 Spanish per class, in domains absent from the development pack (swimming pool, veterinary clinic, hotel, recycling centre, community garden, museum, bicycle workshop), committed before the new router was run on them and not used for tuning.

| Class            | Development before | Development after | Held-out before | Held-out after |
| ---------------- | -----------------: | ----------------: | --------------: | -------------: |
| lookup           |               7/14 |              8/14 |           14/14 |          13/14 |
| paraphrased      |              14/14 |             14/14 |           14/14 |          14/14 |
| identifier-heavy |               8/14 |              8/14 |            8/14 |           8/14 |
| comparison       |               5/14 |              6/14 |            5/14 |           6/14 |
| global-synthesis |               4/14 |              6/14 |            3/14 |           5/14 |
| multi-hop        |               5/14 |              7/14 |            5/14 |           7/14 |
| **Overall**      |          **43/84** |         **49/84** |       **49/84** |      **53/84** |

Plans missing a base channel (exact, lexical, vector): 0 in every column. The one held-out regression is a lookup about a bicycle chain that "cadena" (already a `multiHop` cue) sends to `IMPACT_ANALYSIS`; it keeps every base channel and gains the graph. Accuracy stays limited by vocabulary the policy does not allow adding: identifier questions whose identifiers are lowercase, dotted or quoted, comparisons phrased as "or"/"stricter", global requests phrased as "overview"/"summarize"/"across all", and multi-hop questions phrased as a nested relative clause. These need a structural signal (for example a learned or parse-based classifier measured on both packs), not more words. A routing-accuracy gain is a planning measure; it is not an answer-quality result until a retrieval run shows it.

**Raw-file pack.** `evals/generic/raw-file-qa/development.json` (24 files, 60 questions, 54 answerable), ingested once with E5 vectors and vision off; Search only through `scripts/raw-file-qa-evaluation.ts`, no rerank, recorded-writer mode. "Forced" arms send an explicit intent to Search, which is what a misroute does; they and "router off" (every question as `CONCEPTUAL`) skip Answer, so their gold-in-context is not measured. Development split, one run each; no held-out result.

| Arm                                           |   R@1 |  R@10 | MRR@10 | Admitted | Gold in context |
| --------------------------------------------- | ----: | ----: | -----: | -------: | --------------: |
| Router, before                                | 37/54 | 49/54 |  0.755 |    18/54 |           37/54 |
| Router off (all `CONCEPTUAL`)                 | 37/54 | 49/54 |  0.755 |    18/54 |               — |
| Router, after (only adds channels)            | 37/54 | 49/54 |  0.755 |    18/54 |           37/54 |
| Forced `IMPACT_ANALYSIS`, before (no lexical) | 39/54 | 51/54 |  0.807 |    18/54 |               — |
| Forced `IMPACT_ANALYSIS`, after               | 37/54 | 49/54 |  0.755 |    18/54 |               — |
| Forced `GLOBAL_SYNTHESIS`, before (no exact)  | 37/54 | 49/54 |  0.755 |    18/54 |               — |
| Forced `GLOBAL_SYNTHESIS`, after              | 37/54 | 49/54 |  0.755 |    18/54 |               — |
| Router after + adaptive alpha                 | 38/54 | 49/54 |  0.771 |    18/54 |           39/54 |
| Router off + adaptive alpha                   | 38/54 | 49/54 |  0.771 |    18/54 |               — |

What it shows:

1. **The router changes nothing on this pack.** The pack's questions route to `CONCEPTUAL` or `EXACT_LOOKUP` (one to `PROJECT_CODE`), and with no graph, code or context-pack index they all run exact, lexical and vector.
2. **Dropping lexical helped here, so "routing only adds" is a safety rule, not a measured gain.** The old `IMPACT_ANALYSIS` plan without lexical scored R@1 +2 and R@10 +2, almost all on English questions over Spanish documents (cross-lingual R@10 5 → 7), and lost one vocabulary-mismatch, one entity and one table question at rank 1. Lexical matching in the wrong language adds noise; that is a weight question, not a reason to let a misroute delete a channel whose loss depends on the corpus.
3. **Adaptive alpha is a small gain in the same direction.** It moved 8 gold documents up and 1 down (the number in "above 2000" pushed a cross-lingual question toward lexical); no identifier question moved. R@1 +1, MRR +0.016, gold in context +2. The features were fixed before this run and not tuned on it. It stays off by default until a held-out run and a pack with more identifier questions.

Admitted stays at 18/54 in every arm: admission is not affected by channel weights.

### Development pack v2 (2026-12-04)

`evals/generic/raw-file-qa/development.json`: 24 raw files (PDF, scanned PDF, DOCX, XLSX, PPTX, images, drawings; Spanish and English), 60 questions in 12 classes, 6 unanswerable. A sealed held-out pack with different documents exists and has not been read or run. `scripts/raw-file-qa-evaluation.ts` reports retrieval and answer separately, and records every Writer prompt so the same contexts can be answered once by a hosted Writer and replayed. Two independent model judges then grade each answer against the reference and each claim against only the passage it cites. One run per arm; development numbers.

| Arm (each adds to the one above)                                | R@1   | R@10  | Gold in Writer context | Correct (judged) | False abstention | Wrong | Unanswerable answered | Claims supported |
| --------------------------------------------------------------- | ----- | ----- | ---------------------- | ---------------- | ---------------- | ----- | --------------------- | ---------------- |
| Hybrid + OCR layout pass + page-safe citations                  | 38/54 | 49/54 | 44/54                  | 39 + 2 partial   | 13               | 0     | 0/6                   | 47/47            |
| + query translation (`always`, es↔en)                           | 43/54 | 54/54 | 49/54                  | —                | 9                | —     | 0/6                   | —                |
| + superseded editions embedded and kept at their retrieval rank | 45/54 | 53/54 | 51/54                  | 45 + 1 partial   | 7                | 0     | 0/6                   | 50/55, 5 partial |

What changed and why:

1. **Translation fixes the cross-lingual class** (2/8 → 7/8 correct) and costs one English question: its Spanish variant pulls Spanish passages above the English answer, which drops from rank 1 to rank 12 (max-score merge of variant rows). Weighting variant rows below the original query is the next candidate, measured on held-out data before any change.
2. **Superseded editions had no vectors.** The embedding index and the generation completeness check counted only `ACTIVE`/`DISPUTED` units, so an earlier edition matched only lexically. Migration 102 embeds them; the conflicting-versions class goes from 2/4 to 4/4, and each answer about the earlier edition says it was replaced.
3. **No answer states a false fact.** The five partial claims add the edition name or year from the context label, or a paraphrase, not a fact absent from the source.
4. **Remaining losses**: seven false abstentions — two table cells whose rows have no header, two vocabulary mismatches (one is the translation side effect above), one cross-lingual question, one entity carried from an earlier sentence, one figure — and one partial multi-fact answer that never states the total. Rerank (BGE v2-m3) moved R@1 by two and changed no context, so it stays off.

**Combined options (2026-12-06).** With relation extraction, the routing fix, adaptive alpha and document-context embeddings on the same branch, the last arm above reproduces exactly (R@1 45/54, R@10 53/54, gold in context 51/54, 46 correct). Adding the opt-in options on top of it, retrieval only (their changed contexts have no recorded answers yet):

| Arm                                       | R@1   | R@10  | Gold in Writer context |
| ----------------------------------------- | ----- | ----- | ---------------------- |
| Translation + superseded editions (final) | 45/54 | 53/54 | 51/54                  |
| + adaptive alpha                          | 43/54 | 53/54 | 52/54                  |
| + document-context embeddings             | 45/54 | 53/54 | 52/54                  |
| + both                                    | 45/54 | 53/54 | 52/54                  |

Alpha costs two questions at rank 1 once translation already brings the other language's wording, and document context adds one question to the context. Neither difference is larger than one or two questions on one development run, so both stay opt-in and off, and the held-out run below uses the first row.

### Held-out pack (2026-12-06)

`evals/generic/raw-file-qa/holdout.json` was written before the development runs, with different documents (24 raw files, 60 questions, 6 unanswerable, Spanish and English), and stayed unread until the configuration above was fixed. It was ingested and asked once with that configuration (query translation `always` es↔en, superseded editions embedded and kept at their rank, rerank, alpha and document context off). The recorded Writer prompts were answered once by a hosted Writer and replayed; two independent model judges graded the answers and claims with the development protocol. Only aggregates were read.

| Arm                                                            | R@1   | R@10  | Gold in Writer context | Correct (judged)    | False abstention | Wrong | Unanswerable answered | Claims unsupported |
| -------------------------------------------------------------- | ----- | ----- | ---------------------- | ------------------- | ---------------- | ----- | --------------------- | ------------------ |
| Hybrid + OCR layout pass + page-safe citations, no translation | 35/54 | 48/54 | 48/54                  | —                   | —                | —     | —                     | —                  |
| Final configuration                                            | 38/54 | 53/54 | 51/54                  | 42/54 (both judges) | 9                | 3     | 0/6 or 4/6, see below | 0/60               |

What it shows:

1. **Retrieval holds on new documents.** Translation adds R@10 +5 and gold in context +3 over the same pipeline without it, the same direction and size as on development. R@1 is lower than on development (38 against 45), so ranking is the larger remaining gap.
2. **Answers are slightly worse than on development and fail mostly by abstaining.** 42/54 correct against 45/54; 9 false abstentions against 7; 3 wrong answers against 0. The judges agree on every answerable grade.
3. **No claim states a fact its passage does not.** 0 unsupported claims; 7 (judge A) or 11 (judge B) partial, which add a detail such as an edition label or a paraphrase.
4. **Unanswerable questions need a stricter status.** For 4 of the 6 the Writer did not abstain: it wrote a cited statement that the documents do not give the requested fact. No false fact was stated, but the response status is `ANSWERED`, so a client that trusts the status alone sees an answer. Judge B counts these as abstentions, judge A as answered. A statement that only reports absence should end as an abstention in the product, not depend on the Writer; that rule has to be measured on a new pack, since this one is now spent.

The pack was run as SHA-256 `3a2b2ce4…4c1`; since then one word in one document and its reference was reworded ("fire detectors"), with the same meaning, and the file was formatted. Evidence: ignored `reports/local/rawqa-holdout/` (results, recorded Writer completions and both judges' outputs).

### Context size with a real tokenizer (S2.8, 2026-12-09)

On the raw-file development pack (24 documents, 60 questions) with the final configuration, every Writer prompt was recorded with its question (`writer-prompts.jsonl`) and counted with the Qwen2.5 tokenizer, the family of the local Writer. The full-vault arm gives the same Writer instructions all 24 documents as sections; a separate model instance answered it once, and two independent judges graded it with the development protocol.

| Context per question                       | Tokens, mean (p95) | Correct (both judges) | Unanswerable abstained | Claims unsupported |
| ------------------------------------------ | ------------------ | --------------------- | ---------------------- | ------------------ |
| Compact (retrieved sections, first prompt) | 1,481 (1,695)      | 46/54                 | 6/6                    | 0                  |
| Compact including retries                  | 1,753 (2,701)      |                       |                        |                    |
| Full vault                                 | 13,651             | 53/54                 | 6/6                    | 0                  |

The `char/4` estimate is about 8% below the real count (ratio 0.917), so it stays labelled approximate.

What it shows: on a vault this small, compact context uses about nine times fewer tokens but answers seven fewer questions correctly; the losses are the retrieval and table misses listed above, which the full vault does not have. Compact context is needed when a vault exceeds the Writer's context; when the whole authorized vault fits, sending it is more accurate. Choosing between them by the authorized vault's real token size is the next candidate, to be measured on a new held-out pack and a larger vault before it changes any default. Evidence: ignored `reports/local/rawqa-dev3/s2-8-tokens.json` and the judge outputs kept with it.

### Manual-search baseline (S2.3, 2026-12-09)

The same 60 development questions were answered without AKP, the way someone works in a plain file vault: a separate model instance opened the 24 original files (PDF, DOCX, PPTX, XLSX, PNG, HTML, Markdown), extracted text where needed, searched it with plain text search and answered with the file and quote behind each fact. Two independent judges graded it with the development protocol.

| Arm                                   | Context the answerer read               | Correct (both judges) | Unanswerable abstained | Claims unsupported | Claims partial |
| ------------------------------------- | --------------------------------------- | --------------------- | ---------------------- | ------------------ | -------------- |
| AKP compact context                   | 1,481 tokens per question               | 46/54                 | 6/6                    | 0                  | 5              |
| Full vault in the Writer prompt       | 13,651 tokens per question              | 53/54                 | 6/6                    | 0                  | 0              |
| Manual search over the original files | every file opened once (24), 7 searches | 54/54                 | 6/6                    | 0                  | 13 and 21      |

What it shows: on a 24-document corpus a careful reader who opens every file answers everything, and the full vault in one prompt nearly does too; AKP's retrieved context answers fewer questions here. The manual arm's partial claims paraphrase its quotes instead of citing an exact span, which AKP's citations do by construction. The comparison does not show AKP's value on a corpus this small: it shows that retrieval quality, not the Writer, is what separates the arms, and that the manual and full-vault strategies stop working once a vault no longer fits in one reading or one prompt, which this pack does not test. A paired run on a larger vault, with the same questions for all three arms, is what decides between them.

### Expanding the first documents in the Writer context (2026-12-09)

Diagnosis of the eight development questions that AKP missed and the full vault answered: in three the gold document never reached the context (ranks 3, 7 and 12); in five it was retrieved at rank 1 to 3 but reached the Writer only as an excerpt, without the table header, the entity named earlier, the exception on another page or the figure description the answer needed. Until now only the leading document was expanded. `AKP_ANSWER_EXPANDED_DOCUMENTS` and `AKP_ANSWER_CONTEXT_CHARS` (off by default; default output unchanged) expand the first N retrieved documents whole, or by their sections around the hits, within a shared character budget and the Writer's 16-section limit. Same pack, same retrieval, Writer prompts answered once by a hosted Writer and graded by two independent judges:

| Writer context                       | Correct (both judges) | False abstention | Wrong | Unanswerable answered                            | Claims unsupported |
| ------------------------------------ | --------------------- | ---------------- | ----- | ------------------------------------------------ | ------------------ |
| Leading document expanded (default)  | 46/54                 | 7                | 0     | 0/6                                              | 0                  |
| First 4 documents, 48,000 characters | 50/54                 | 4                | 0     | 1/6 (states the number is absent; no false fact) | 0                  |
| Full vault (reference)               | 53/54                 | 1                | 0     | 0/6                                              | 0                  |

The four recovered answers are exactly the excerpt cases (a table header, an entity named in an earlier paragraph, an exception on another page, a cross-lingual answer in the second document). The remaining four are the three retrieval misses and one figure. Development evidence only: the option stays off until a held-out run, the large-vault experiment below being the next one.

### A vault larger than one prompt (2026-12-09)

The repository's own tracked documentation (80 Markdown files, about 564,000 tokens, one file alone about 234,000) was built into a raw-file pack by `scripts/build-repository-docs-pack.ts` and ingested once with E5 vectors. Forty development questions (12 lookup, 11 cross-lingual, 7 table-cell, 6 vocabulary-mismatch, 4 unanswerable) were written before any run; a separate sealed held-out set of 40 is kept for the frozen configuration. Placing the whole vault in a prompt is not possible here, so the reference arm is manual search: an agent with only file listing, text search and partial reads. Writer prompts were answered once by a hosted Writer and every arm was graded by two independent judges.

| Arm                              | Correct (both judges) | Partial | Wrong | False abstention | Unanswerable answered | Effort                                        |
| -------------------------------- | --------------------- | ------- | ----- | ---------------- | --------------------- | --------------------------------------------- |
| Manual search                    | 34–35/36              | 1–2     | 0     | 0                | 0/4                   | 53 searches, 19 files, about 1,100 lines read |
| AKP, default context             | 19/36                 | 1       | 0     | 16               | 0/4                   | one request per question                      |
| AKP, first 4 documents expanded  | 21/36                 | 0       | 0     | 15               | 0/4                   | one request per question                      |
| AKP, default, excerpt fix        | 22/36                 | 1       | 0     | 13               | 0/4                   | one request per question                      |
| AKP, default, excerpt fix, cap 4 | 24/36                 | 4       | 1     | 7                | 0/4                   | one request per question                      |
| Agent with AKP Search            | 36/36                 | 0       | 0     | 0                | 0/4                   | 46 searches, 19 documents opened              |

AKP made no wrong statement and no unsupported claim, but abstained far more than a person searching by hand. By stage, of the 16 default false abstentions: in 8 the gold passage was in the top 10 of retrieval but never reached the Writer, in 5 it was not in the top 10, and in 3 it was in the context and the Writer still abstained. Raising `answer.contextPassages` to 8 moved gold-in-context only from 23 to 25 of 36, which exposed the cause: Search excerpts of long units are windows marked with a leading and trailing ellipsis, and Answer looked for the marked text verbatim, so it silently dropped 86 of 320 top-10 hits on this vault (22 of 480 on the smaller raw-file pack). Fixed by ignoring the markers. Running the large vault also exposed two defects in the expansion option (passages over the Writer's 20,000-character limit, and contexts over its 16,384-token prompt), both fixed. Expanding whole documents does not help on a large vault: whole documents use the budget that lower-ranked documents with the answer needed.

After the excerpt fix gold-in-context rose from 23 to 28 of 36 and single-request Answer from 19 to 22 correct, still with no wrong statement. Of the remaining false abstentions, six have the answer outside the top 20 of retrieval: one 1,888-unit document (a quarter of all units in the vault) filled 13 to 19 of the top 20 places, so the vector and unit BM25 channels now accept an optional per-document cap (`AKP_RETRIEVAL_MAX_UNITS_PER_DOCUMENT`, off by default) under measurement.

The product is meant for agents, so the decisive arm is an agent that may call AKP Search as often as it likes and open the documents a hit names, with no file access. It is the most accurate arm: all 36 answerable questions correct and the 4 unanswerable ones abstained (both judges), against 34–35 for manual search. Cost is a separate axis to tune without giving up that accuracy: the agent's final context was about 182,500 tokens against 129,500 for manual search, because a Search hit carried every ranking trace and the only way to see a hit's context was the whole document. Search now has a BRIEF view (identity, title, section, trust, screening, excerpt; 15.7 KB instead of 68 KB for ten hits on this vault), the default of the `akp_search` MCP tool, and `GET /v1/documents/{id}/units/{unitId}/window` with the `akp_read_passage` MCP tool returns a bounded passage around a hit. The agent arm is being measured again with both; the target is the same accuracy at a third of manual search's context.

With a per-document cap of 4, single-request Answer rose from 22 to 24 correct and gold-in-context from 28 to 30 of 36 on this vault, with no change on the smaller raw-file pack (a cap of 2 lowered its gold-in-context from 51 to 42 of 54), but both judges found one wrong answer (an answer that omitted the main fact). The cap stays off by default pending the held-out run.

### Measured agent cost on the large vault (2026-12-09)

**Correction (same day).** Every AKP arm in this section and in the sealed held-out section below ran with the vector channel off: the benchmark server lacked `AKP_VECTOR_ENABLED=true`, so Search used only the exact and lexical channels although the vault had an active E5 generation, and nothing in the responses said so (fixed: Search and Context now report `VECTOR_CHANNEL_DISABLED_BY_CONFIGURATION`). The manual arms also read the live repository files, some edited after ingestion. These rows therefore compare manual search with lexical-only AKP; the comparison is repeated on a new sealed set with vectors on and both arms reading the same frozen snapshot of the ingested documents.

Final-context tokens mix the agent's own reasoning with what it read, so each arm was run again with a single command-line tool that logs every character it prints: a manual tool (file list, regular-expression search with context, line-range reads) and an AKP tool (BRIEF Search, a bounded passage around a hit, a document line range). Same 40 development questions, same answer format with exact quotes, two judges per arm.

| Arm                                                       | Correct (both judges) | Wrong | Characters read | Tool calls | Final context tokens |
| --------------------------------------------------------- | --------------------- | ----- | --------------- | ---------- | -------------------- |
| Manual search                                             | 31–32/36              | 0     | 175,828         | 84         | 119,212              |
| AKP, BRIEF Search and passages                            | 34–35/36              | 1     | 253,565         | 60         | 156,974              |
| AKP, query-focused BRIEF excerpts                         | 36/36                 | 0     | 211,133         | 63         | 147,558              |
| AKP, excerpts, template sections out, exploratory limited | 36/36                 | 0     | 155,160         | 67         | 126,268              |
| AKP, as above, repeated passages once, text rendering     | 31–32/36              | 0     | 124,768         | 76         | 109,781              |

Every arm abstained on the 4 unanswerable questions. The changes between AKP rows: BRIEF excerpts are the ~480 characters around the sentence that shares most terms with the query and its translated variants; the worker's document-artifact template sections (provenance identifiers and a fixed uncertainty note, 24% of the hits the agent was shown) are no longer indexed as knowledge units; and exploratory hits only fill what supported hits leave of the requested limit. The last row adds two changes: BRIEF shows a passage once when a document, its section and its paragraph repeat it, and results are rendered as the text lines the `akp_search` MCP tool now returns (20% fewer characters than JSON for the same hits). That run's 4–5 partial answers each give the main fact and omit a secondary one the reference includes; its agent was also interrupted once by a usage limit and resumed.

Across runs AKP made no wrong answer and read 12% to 29% fewer characters than manual search, with accuracy between equal to manual (31–32) and complete (36/36). Agent runs vary in how far each agent reads before answering, so one run per configuration does not separate the last two rows; it is not yet the third of the cost targeted. The remaining cost is mostly Search output; the sealed held-out set comes next, with the configuration frozen.

### Sealed held-out set on the large vault (2026-12-09)

The configuration was frozen first: BRIEF Search with query-focused excerpts, template sections out of the index, exploratory hits within the limit, repeated passages shown once, and the per-document cap off. Then the sealed set of 40 questions (SHA-256 `f41e85ea…`, written with the development set and unread until this run) was answered once by each arm under the same measured-tool protocol. The agents saw only each question's id, language and text.

| Arm           | Asked fact correct | Every reference detail | Wrong | Unanswerable abstained | Characters read | Tool calls |
| ------------- | ------------------ | ---------------------- | ----- | ---------------------- | --------------- | ---------- |
| Manual search | 36/36              | 30/36                  | 0     | 4/4                    | 101,337         | 72         |
| AKP           | 36/36              | 30/36                  | 0     | 4/4                    | 102,008         | 83         |

On held-out questions the two arms tie: the same accuracy, no wrong answer, and the same characters read. The six answers that miss a secondary detail are nearly the same questions in both arms (five shared; manual search also omitted a cap's direction, and AKP a license). The development-set gains in cost (12–29% fewer characters) did not carry over, so they were partly specific to those questions or to run-to-run variation.

The grading itself had to be corrected. Several judge subagents across these runs labeled every answer they did not single out as correct with one generic reason, so it is unclear whether each was compared with its reference; their PARTIAL and WRONG labels name specific facts and stand. For this set, judges were re-run with a reason required on every line, and the two arms' answers to the disputed questions were then compared directly under one criterion. The table reflects that comparison; the judges had reported 30 against 36 in both directions depending on how strictly each applied the same rule. Development-set numbers above come from the earlier judging and are less certain in the same way.

### Second sealed set, vector channel on (2026-12-09)

A new set of 40 questions (12 English lookups, 10 Spanish questions about English documents, 6 numeric, 6 two-fact, 6 unanswerable; 26 gold documents) was written by a separate author from a frozen export of the ingested documents and sealed (SHA-256 `3dc561b9…`) before any run. Both arms read that same export: manual search through file tools, AKP through Search (BRIEF, E5-small vectors and lexical, query translation) and passages. Four judges wrote a specific reason for every line.

| Arm           | Correct | Partial | Wrong | Unanswerable abstained | Tool calls | Characters read | Final context tokens |
| ------------- | ------- | ------- | ----- | ---------------------- | ---------- | --------------- | -------------------- |
| Manual search | 33/34   | 1       | 0     | 6/6                    | 76         | 113,149         | 103,188              |
| AKP           | 34/34   | 0       | 0     | 6/6                    | 56         | 101,697         | 93,249               |

With the vector channel on, AKP is ahead on every axis, by small margins: one more complete answer, 26% fewer calls, 10% fewer characters read. A single search contains the answer for about 55–58% of development questions; Spanish questions over English text and natural-language phrasings that long logs match lexically are the main misses, which is where the next measured changes aim (a stronger multilingual embedding model first).

### Where the first search loses the answer (S2.4, 2026-12-09)

Agents search several times because one search often misses the answer. On the 36 answerable development questions of the large vault, one BRIEF search (limit 4) was scored by whether its text already contains every expected fact, and the answer-bearing unit's rank was traced per channel (top 20, FULL view).

| Configuration                                      | First search contains the answer              | Cross-lingual |
| -------------------------------------------------- | --------------------------------------------- | ------------- |
| Lexical only (vector channel off by configuration) | 18/36                                         | 3/11          |
| E5-small vectors, default weights (lexical 1.5)    | 20/36                                         | 5/11          |
| E5-small, per-document cap 4                       | 21/36                                         | 5/11          |
| BGE-M3 vectors (Ollama), default weights           | 21/36                                         | 4/11          |
| E5-small, weights lexical 1.0 / vector 1.5         | 22/36                                         | 5/11          |
| BGE-M3, weights lexical 1.0 / vector 1.5           | 25/36                                         | 5/11          |
| Cross-encoder rerank over 20 candidates            | not usable: over 300 s per search on this CPU |               |

Stage findings:

- **Fused rank displacement** is the largest single loss. In four questions the vector channel ranked the answer first while the lexical channel ranked it 43rd–52nd, and the default lexical weight (1.5 against 1.0) pushed it to 2nd–5th; very long log documents share many generic words with natural-language questions and win lexically. Raising the vector weight recovers these, and a stronger embedding model only pays off when the fusion lets it.
- **Index miss** (not in the top 20 of any channel) remains for about a quarter of the questions, most of them Spanish questions over English text; query translation works (its variant is correct) but does not bring the passage into the top 20, so cross-lingual stays at 5/11 in every configuration.
- **Wrong window**: in about two questions the unit is retrieved but the focused BRIEF excerpt leaves the fact out.
- The embedding model alone barely matters (E5-small 20, BGE-M3 21); the reranker only reorders the candidates it is given (4 by default), so it cannot recover a passage ranked lower.

Per-knowledge-base weights and embedding models are already settings; no default changes until the best configuration is confirmed on a new sealed set.

### Third sealed set: a mixed-format vault (2026-12-09)

A vault of 20 files built for this test: six digital PDFs (some with tables), four DOCX files, a scanned PDF and three scanned page images (rendered at 150 DPI with slight rotation and noise), and six diagrams drawn from the product's real flows (ingestion states, publication, claim handoff, search pipeline, as-of, deployment). A separate author wrote 34 questions (7 PDF, 5 DOCX, 6 scan, 7 diagram-only, 5 unanswerable; 13 in Spanish) and sealed them (SHA-256 `22ce6229…`). The manual arm is an agent that opens PDFs and images directly and reads DOCX with python-docx; the AKP arm sees the ingested vault only through Search and passages (default configuration: deterministic and OCR extraction, E5 vectors, query translation; no image descriptions, visual channel off). Four judges wrote a specific reason for every line.

| Arm            | Correct | Wrong | False abstention | Unanswerable abstained | Final context tokens |
| -------------- | ------- | ----- | ---------------- | ---------------------- | -------------------- |
| Manual (files) | 29/29   | 0     | 0                | 5/5                    | 88,284               |
| AKP            | 27/29   | 0     | 2                | 5/5                    | 77,229               |

Manual search is more accurate here. Both AKP misses are diagram questions whose answer is an arrow (where a released job goes; what follows a lost publication lock): OCR recovers a diagram's labels but not which box an arrow joins, so AKP's text never states the transition, while an agent viewing the image sees it. Three supported answers about diagrams also cited the wrong label fragment for the same reason. AKP read 12% fewer context tokens. On 20 files an agent can afford to open nearly everything; the measured gap is diagram structure, which the optional vision descriptions (`AKP_VISION_ENDPOINT`) and the visual channel (ADR 0008) address. They are measured next on this vault as development, and any claim needs a new sealed set.

#### Development rerun with diagram descriptions (not a sealed result)

After the sealed run the same vault was re-ingested with generated image descriptions on (a local 9B vision model, `AKP_VISION_REASONING_EFFORT=none`, and a diagram instruction that lists each arrow as `source -> target (label)`). Two defects found on the way are fixed: a reasoning vision model returned empty content, so every image silently kept only OCR, and a multi-document indexing pass attributed every document to the first event's source, so "view original" and visual page hits pointed at the wrong file. The questions were known by then, so this is development evidence only.

| Arm (same 34 questions)                       | Correct | False abstention | Final context tokens         |
| --------------------------------------------- | ------- | ---------------- | ---------------------------- |
| Manual (files, sealed run)                    | 29/29   | 0                | 88,284                       |
| AKP, OCR only (sealed run)                    | 27/29   | 2                | 77,229                       |
| AKP + diagram descriptions                    | 29/29   | 0                | 74,547                       |
| AKP + descriptions + original page on request | 29/29   | 0                | 92,301 (inflated, see below) |

The descriptions close the diagram gap but are not reliable on arrow direction: the description of the ingestion-state diagram drew the decisive arrow backwards, and the answer was right only because the agent noticed the inconsistency. The arm that can open the original page read both diagrams correctly; its token count is inflated because a shared helper script made it repeat its first eight calls, so it measures accuracy, not cost. A sealed set over a larger mixed vault decides whether either variant beats manual search.

### Fourth sealed set: text vault, and the fusion-weight candidate (2026-12-10)

A separate author wrote 36 questions (10 English lookups, 9 Spanish over English text, 6 numeric, 5 two-fact, 6 unanswerable) whose answers lie only in the 38 documents no earlier question used, and sealed them (SHA-256 `1c1b0fdd…`). Three arms answered through measured tools; two judges graded every line with a specific reason.

| Arm                                              | Correct (judge A / B) | Partial | Wrong | Unanswerable abstained | Calls | Characters read | Final context tokens |
| ------------------------------------------------ | --------------------- | ------- | ----- | ---------------------- | ----- | --------------- | -------------------- |
| Manual (grep and read files)                     | 29 / 27               | 1 / 3   | 0     | 6/6                    | 68    | 199,820         | 132,675              |
| AKP default (E5-small, lexical 1.5 / vector 1.0) | 28 / 28               | 2 / 2   | 0     | 6/6                    | 58    | 109,237         | 99,732               |
| AKP candidate (BGE-M3, lexical 1.0 / vector 1.5) | 25 / 25               | 5 / 5   | 0     | 6/6                    | 54    | 106,668         | 100,770              |

AKP matches manual search on precision (no wrong answers, no false abstentions; the partials are omitted secondary facts, two of them shared by every arm) with 45% fewer characters read and 25% less final context. The development candidate that raised first-search coverage from 21/36 to 25/36 does not hold on held-out questions: it is no better, costs the same and takes twice the time on CPU. The default stays; BGE-M3 and the weights remain per-knowledge-base settings.

### Fifth sealed set: a larger mixed-format vault (2026-12-12)

A builder converted 64 product documents into 24 digital PDFs (17 with tables), 16 DOCX files, 4 image-only scanned PDFs, 8 scanned page images and 12 diagrams whose flows appear nowhere else in the vault. A separate author wrote 40 questions over 34 files (15 in Spanish, 9 diagram-only, 9 from scans, 5 unanswerable) and sealed them (SHA-256 `9777852e…`). The AKP vault was ingested with generated image descriptions (local 9B vision model) on; two judges graded every line.

| Arm                                              | Correct (judge A / B) | Partial | Wrong | Unanswerable abstained | Final context tokens |
| ------------------------------------------------ | --------------------- | ------- | ----- | ---------------------- | -------------------- |
| Manual (opens PDFs and images, reads DOCX)       | 33 / 33               | 2 / 2   | 0     | 5/5                    | 153,848              |
| AKP with image descriptions                      | 32 / 34               | 3 / 1   | 0     | 5/5                    | 116,164              |
| AKP with descriptions and `akp_view_source_page` | 34 / 34               | 1 / 1   | 0     | 5/5                    | 121,819              |

With the original page on request, AKP answered one more question fully than manual search, with no wrong answer, and used 21% less final context; its agent opened 10 page images in 75 calls. Descriptions alone match manual search at 24% less context, but one diagram answer cited a label that did not show the order it claimed. Partials on every arm are omitted secondary facts. This is the first sealed set on which AKP is both at least as accurate and cheaper than manual search across PDFs, DOCX, scans and diagrams; the margin (one question) is small, and the ingestion cost is real: describing 24 images took most of a 40-minute CPU ingestion.

### Sixth sealed set: reranking, Reader admission and query-variant fusion (S2.5, S2.6, 2026-12-13)

A separate author wrote 40 questions over the same 80-document text vault (10 English lookups, 6 Spanish over English text, 6 numeric, 4 two-fact, and 14 near-miss questions whose topic one document covers but whose asked fact no file states) and sealed them (SHA-256 `0c603bed…`). Each arm sent the same questions to Search with ten hits; retrieval is scored on the gold document's rank, admission on whether an admitted hit comes from the gold document. Two agent subagent judges, blind to the arm, graded every distinct admitted passage (agreement 26/28, a specific reason per verdict).

| Arm (one change at a time)             | R@1   | R@10  | MRR  | Gold admitted | Near-miss admitted | Admitted passages that answer (both judges) | Mean / p95 latency |
| -------------------------------------- | ----- | ----- | ---- | ------------- | ------------------ | ------------------------------------------- | ------------------ |
| Default                                | 8/26  | 16/26 | 0.44 | 3/26          | 0/14               | not graded                                  | 6.1 / 7.6 s        |
| BGE rerank                             | 10/26 | 16/26 | 0.47 | 3/26          | 0/14               | not graded                                  | 15.8 / 24.0 s      |
| Variants merged by rank                | 13/26 | 22/26 | 0.64 | 3/26          | 0/14               | not graded                                  | 5.0 / 6.9 s        |
| Layered Reader (local 7B, 60 s window) | 12/26 | 16/26 | 0.53 | 11/26         | 0/14               | 19/27 (70%)                                 | 41.6 / 53.7 s      |
| Layered Reader with quote confirmation | 13/26 | 16/26 | 0.55 | 11/26         | 0/14               | 18/22 (82%)                                 | 38.7 / 51.3 s      |

- **Reranking (S2.5)** reorders the same pool: one more answer at rank 1, none more in the first ten, 2.6 times the latency. It stays off.
- **The pool, not the order, was the limit.** On the spent sets used as development questions, the gold document of an English question was often missing because the Spanish translation of the question matched a long Spanish document whose BM25 scores, which are not comparable across query texts, outranked every hit of the original question. Lexical rows of the question and its variants are now merged by their rank within their own query (commit `d83157db`); on 66 development questions this raised the gold document at rank 1 from 33 to 42 and the distinct documents per query from 14 to 25. The sealed set, never used for that change, confirms it: gold in the first ten rose from 16 to 22 of 26 at no latency cost.
- **Quote sufficiency (S2.6).** With a configured Reader, rereading only the cited quote before admitting it kept the gold admissions (11/26) and the 0/14 near-miss admissions, and raised the share of admitted passages that answer the question from 70% to 82%: it dropped four unsupported or partial passages and two valid ones, and admitted one valid passage the single pass missed. It is now the default whenever a Reader is configured (`AKP_EVIDENCE_READER_CONFIRM_QUOTE=false` turns it off). 18/22 passes the gate's 0.80 point precision, but its Wilson lower bound (about 0.61) does not reach 0.70 on so few passages, and the Reader's p95 latency (51 s on this machine's local 7B model; a 25 s admission window degraded 35 of 40 queries) misses the 25 s criterion, so Reader admission itself stays opt-in.
- These Reader arms ran before the rank merge; the merge changes which candidates reach the Reader, not how it judges them.

### Seventh sealed set: the document graph and communities (S4.8, 2026-12-13)

**The graph was empty.** The index related documents only through `[[wikilinks]]`. Vaults built from ordinary repositories link with standard Markdown links, so the 80-document repository vault had one relation and 79 one-document communities, and the graph and community channels could not contribute. The index now also relates documents through local Markdown links, resolved against the folder an ingested source came from: 1 → 167 relations, 91 communities (largest 5). A local 7B model running the product's relation extraction prompt over every document added 485 grounded entity relations, which joined 24 more document pairs through shared entities (102 communities, largest 10).

**The graph voted against strong matches.** Graph neighbours formed their own ranked list in reciprocal rank fusion, where any second vote outweighs a first place in one channel, so every neighbour of a weak match outranked a strong direct match: development R@1 fell from 42/66 to 38/66 once the graph was populated. Weighting graph seeds by their rank did not help (37/66). Graph relevance is now propagated instead: a neighbour gains the channel weight times the path score times the fused direct score of its best seed, and DRIFT community members are treated as one hop from each retrieved member. That restored development R@1 to 42/66 (R@10 62 → 63). Communities, as a ranked list or propagated, changed no ranking on the 66 development lookups or on 10 development synthesis questions.

A separate author then wrote 48 questions over the same vault (20 lookups, 10 two-document questions whose documents link to each other, 10 synthesis questions over 3–6 documents, 8 near-miss questions; English and Spanish) and sealed them (SHA-256 `9b3e6d70…`). One run per arm, deterministic admission, no Reader:

| Arm                             | Lookup R@1 / R@10 | Lookup MRR | Two-document: both in first 10 | Synthesis recall@10 | Near-miss admitted | Mean latency |
| ------------------------------- | ----------------- | ---------- | ------------------------------ | ------------------- | ------------------ | ------------ |
| No document graph (1 relation)  | 6/20 / 15/20      | 0.489      | 7/10                           | 0.725               | 2/8                | 6.9 s        |
| Link graph, propagated          | 6/20 / 14/20      | 0.434      | 7/10                           | 0.705               | 2/8                | 8.3 s        |
| + extracted entity relations    | 6/20 / 14/20      | 0.436      | 6/10                           | 0.725               | 2/8                | 9.4 s        |
| + DRIFT communities, propagated | 6/20 / 14/20      | 0.435      | 6/10                           | 0.725               | 2/8                | 10.6 s       |

- **The document graph does not help retrieval on this vault.** Direct retrieval already reaches the answer document of 9 of the 10 two-document questions, and expanding to linked documents lowers lookup MRR and adds latency.
- **Communities change nothing** in any of three designs (ranked list, ranked list over the populated graph, propagation) or with extracted relations.
- **Why:** every graph mode here starts from documents lexical and vector retrieval already found; it has no entry point of its own, so it can only reorder their neighbours. The next measurement is an entity graph with its own entry point (query entities linked to extracted entities, personalized PageRank over entity–passage edges) on a public multi-hop set whose bridging entity never appears in the question. Retiring the document communities, PPR and GLOBAL/DRIFT depends on that result.

### Eighth sealed set: the document length prior (2026-12-14)

**One long document took rank 1 from unrelated questions.** A candidate document is ranked by its best unit, and the best of many units looks strong by chance alone. In the 80-document repository vault one experiment ledger has 1,886 units against a median of 46; it was the wrong first document in 11 of the 24 development misses and in 8 of the 14 misses of the seventh sealed set. The retrieval policy's `documentLengthPrior` keeps `1 / (1 + strength × ln(units / m))` of a document's fused score, where `m` is the median unit count of the candidate documents; documents at or below the median are unchanged. A knowledge base sets it as `hybrid.documentLengthPrior` (0 turns it off).

Development (66 questions, and the spent seventh sealed set as development data): strength 0.2 moved development R@5 from 57 to 63 and R@10 from 62 to 64 (R@1 42 → 41; 14 better, 6 worse), and the spent set's lookups from R@1 6/20 to 10/20 (MRR 0.489 → 0.624). Strength 0.4 was similar with more development regressions (9), so 0.2 was chosen before the held-out run, with a written rule: adopt it if lookup MRR rises, R@1 does not fall and near-miss admissions do not rise.

A separate author wrote 40 new questions over the same vault (32 lookups over 30 distinct gold documents, at most two of them on the long ledger; 8 near-miss; English and Spanish) and sealed them (SHA-256 `b46cefaa…`):

| Arm       | Lookup R@1 | R@10  | MRR   | Near-miss admitted | Better / worse |
| --------- | ---------- | ----- | ----- | ------------------ | -------------- |
| No prior  | 17/32      | 28/32 | 0.669 | 1/8                | —              |
| Prior 0.2 | 20/32      | 28/32 | 0.727 | 1/8                | 9 / 4          |

It met the rule in both languages (English R@1 8 → 9, Spanish 9 → 11), so the default is 0.2. The extra cost is one grouped count over the candidate documents' units per query.

### Ninth sealed set: the entity graph on multi-document questions (S4.8, 2026-12-20)

**Set.** The answerable development split of MuSiQue v1.0 (CC BY 4.0; nothing from it is committed): 4,125 paragraphs ingested through the product, and 300 questions, 100 each of 2, 3 and 4 hops, split into 150 development and 150 sealed questions that share no supporting paragraph. A local 7B model extracted the entities and relations: 19,958 entities, 16,710 facts and 56,978 mentions. English only, no query translation, first 20 hits, one run per arm.

**Development.** The first version walked the graph only from entities the question names, and failed. On 117 questions, 49 of the 102 gold passages that no channel found were one rare shared entity away from a gold passage already found. The walk now also starts from the entities of the first retrieved passages.

| Development arm (150 questions)         | Passage recall@10 | All supporting passages in the first 10 | Answer passage in the first 5 |
| --------------------------------------- | ----------------- | --------------------------------------- | ----------------------------- |
| No entity graph                         | 0.509             | 0.160                                   | 0.227                         |
| Seeded from the question's entities     | 0.512             | 0.153                                   | 0.260                         |
| Also seeded from the retrieved passages | 0.572             | 0.220                                   | 0.253                         |

**Sealed.** The rule was written before the run: recall@10 rises with a two-sided sign test p < 0.05 and the other two measures do not fall.

| Sealed measure (150 questions)          | No entity graph | Entity graph | Better / worse | Two-sided sign test |
| --------------------------------------- | --------------- | ------------ | -------------- | ------------------- |
| Passage recall@10                       | 0.507           | 0.538        | 20 / 8         | p = 0.036           |
| All supporting passages in the first 10 | 0.140           | 0.153        | 4 / 2          | Not significant     |
| Answer passage in the first 5           | 0.293           | 0.313        | 5 / 2          | Not significant     |

The rule is met, with about half the development effect.

**Limits.** This measures finding the passages of questions that chain several documents, in English, with one extraction model. It was not measured on ordinary lookups in the repository vault, nor in Spanish, nor for answer correctness.

**Decisions (owner, 2026-12-20).**

- **Entity graph:** a beta option per knowledge base, off by default, with the measured parameters (seeded from retrieved passages at weight 0.5). Beta is a label, not a separate code path.
- **Document link graph:** kept for navigation, lineage, supersession, conflicts and impact analysis, and out of ordinary ranking, where the seventh sealed set showed lookup MRR 0.489 without it and 0.434 with it. Questions planned as impact analysis still traverse it, because there the relations are the answer.
- **Federation:** kept, off unless configured. It is a reach feature: it extends a question to other nodes, and its effect on ranking has not been measured.
- **Document communities, PageRank over documents and GLOBAL/DRIFT:** retired from retrieval, on the seventh sealed set and the [separate measurement below](#document-level-graph-modes-measured-on-their-own-s48-2026-12-20).

### Overview answers from entity themes (S4.13, 2026-12-20)

The OVERVIEW mode (beta) against the ordinary answer (STANDARD) on a copy of the multi-document public benchmark database: unrelated encyclopedia paragraphs with a built entity graph. The decision rule was written and hashed before any theme report or answer existed. Every model call was answered by an agent model through the batch export of `scripts/overview-measure.ts`, the same model for both modes: 199 theme reports, then 72 answers and 3 STANDARD retries.

Questions: 36, generated from the entity graph before any report existed: 6 about the whole collection and 30 about one entity (the 15 most connected and 15 sampled by a seeded hash, at most one per broad theme), 8 of them asked in Spanish, chosen by a seeded hash.

|                                               | OVERVIEW          | STANDARD     |
| --------------------------------------------- | ----------------- | ------------ |
| Abstained                                     | 17 of 36          | 1 of 36      |
| Answer input tokens, estimated (36 questions) | 126,525           | 60,044       |
| Model calls besides the answers               | 199 theme reports | 0            |
| Median latency excluding the model            | about 1.25 s      | about 1.25 s |

- **Verdict: not recommended.** Item 1 of the rule (OVERVIEW more comprehensive, sign test p < 0.05) cannot be met once an abstention loses on comprehensiveness, so the blind judges were not run: they could not change the outcome. Answer quality was therefore not judged. S4.13 stays a beta, off by default.
- **Access (item 4) passed.** The access check read 71 OVERVIEW citations and 396 report statements and found 0 documents the caller could not read.
- **Cause.** In 16 of the 17 abstentions OVERVIEW found no theme: the anchor entity is in no theme, because a theme needs facts from at least two documents, or only in themes beyond the cap of 200 reports per knowledge base.
- **Where it answered.** 5 of 6 whole-collection questions, 12 of the 15 most connected anchors and 2 of the 15 sampled anchors.
- **Limits.** One synthetic corpus of unrelated encyclopedia paragraphs, 36 questions, and anchored questions that deliberately test coverage.

### Document-level graph modes measured on their own (S4.8, 2026-12-20)

**Why.** The seventh sealed set covered the link graph and DRIFT communities. GLOBAL communities and PageRank over documents had not been measured separately, so they were run before removing them.

**Set.** 300 MuSiQue questions that chain several documents: the 150 development questions and the 150 sealed ones already spent by the ninth set, so this is not a new sealed set. In-process retrieval, first 20 hits, channel weight 1.1, rule written before the run. Better and worse count questions by recall@10 against the base, with a two-sided sign test.

| Arm                                   | Passage recall@10 | All supporting passages in the first 10 | Answer passage in the first 5 | Better / worse | Sign test     |
| ------------------------------------- | ----------------- | --------------------------------------- | ----------------------------- | -------------- | ------------- |
| Base                                  | 0.521             | 0.173                                   | 0.260                         |                |               |
| GLOBAL communities                    | 0.391             | 0.103                                   | 0.160                         | 10 / 107       | p < 0.001     |
| DRIFT communities                     | 0.520             | 0.180                                   | 0.260                         | 2 / 3          | p = 1         |
| PageRank over documents (ASSOCIATIVE) | 0.517             | 0.173                                   | 0.260                         | 0 / 4          | p = 0.125     |
| Link graph out of ranking             | 0.521             | 0.173                                   | 0.263                         | 0 / 0          | No difference |

GLOBAL communities are harmful. DRIFT communities had no measurable effect. PageRank over documents changed the first 10 of only 7 questions, and leaving the link graph out changed only 6, without any change in recall@10.

**Limits.** One corpus, in English; retrieval only, not answer correctness; and PageRank and the link graph reached so few questions that these arms say little about a corpus with denser links.

### Reader-informed ranking (2026-12-20)

**Result.** A strong Reader that only promotes the passages it confirms puts the right document first more often. It reached 93% on held-out questions, below the 95% target. It stays off by default because of its cost, latency and data residency.

The strong Reader was an agent subagent standing in for a hosted model: it read ten passages per question with the production Reader contract, and a confirmation counted only when its quote was verbatim. The new order was computed offline from its verdicts over the candidates Search returned, so no hosted provider's latency or cost was measured. The local Reader was `qwen2.5:7b-instruct` reading four passages.

Development, 66 questions on the repository vault:

| Arm                                      | R@1      | R@10 |
| ---------------------------------------- | -------- | ---- |
| Default                                  | 40 (61%) | 61   |
| Local 7B, promote (computed from traces) | 44 (67%) | 61   |
| Local 7B, promote and demote             | 41 (62%) | 53   |
| Strong Reader, promote, 4 passages       | 49 (74%) | —    |
| Strong Reader, promote, 10 passages      | 55 (83%) | 61   |

The local model rejected 28 passages that held the answer, which is why demotion lowers R@10. The strong Reader confirmed a passage for 1 of 8 near-miss questions.

Held-out set, 80 new questions by a separate author, with the decision rule written and hashed before the questions existed:

| Arm                                 | R@1 (60 answerable) | R@10 | Near-miss confirmed (20) |
| ----------------------------------- | ------------------- | ---- | ------------------------ |
| Default                             | 49 (82%)            | 59   | —                        |
| Strong Reader, promote, 10 passages | 56 (93%)            | 59   | 0                        |

Seven questions improved and none got worse (exact two-sided sign test, p = 0.016). In three of the four misses the passage read was a list's introduction whose items were in the next chunk or beyond the 2,000 characters given to the Reader; in the fourth the right document was ranked 13th, outside the passages read. The questions and per-question outputs of this set were not kept in the repository.

**Goal.** Document correct at rank 1 and admitted-passage precision at 95% on the repository vault, like answers. Today the lookup R@1 of the eighth sealed set is 20/32 while the quote-confirmed Reader admits the gold document for 11/26 sixth-set questions at 82% admitted-passage precision; the Reader decides admission but never reorders the pool.

**Change.** With ranking on, the Reader's admission verdicts reorder the candidate pool (one implementation, `rankByReaderVerdicts` in the retrieval engine): confirmed passages first, fused order within each group, deterministic ties by fused position, no extra model calls, fused order unchanged with `READER_RANKING_DEGRADED:VERIFIER_ERROR` on any Reader error or timeout. Library and benchmark callers pass `readerRanking` to `queryKnowledge`; Search and Context apply the same function to their assessed pool. It is off by default.

**Arms** (Search with `AKP_EVIDENCE_VERIFIER_PROVIDER=cross-encoder-reader`, `AKP_EVIDENCE_VERIFIER_MODE=LAYERED`, quote confirmation on, the same Reader model in every arm):

| Arm              | Switches                                                                  |
| ---------------- | ------------------------------------------------------------------------- |
| Admission only   | `AKP_EVIDENCE_READER_RANKING_MODE=OFF` (current behaviour)                |
| Promote          | `AKP_EVIDENCE_READER_RANKING_MODE=PROMOTE_CONFIRMED`                      |
| Promote + demote | `AKP_EVIDENCE_READER_RANKING_MODE=PROMOTE_AND_DEMOTE`                     |
| Wider Reader (N) | one of the above with `AKP_EVIDENCE_READER_SHORTLIST=N` (1–16, default 4) |
| Wider window     | `AKP_EVIDENCE_VERIFIER_MAX_CANDIDATES=W` (1–64, default 16)               |
| Stronger Reader  | a space `EVIDENCE_READER` model role, or `AKP_EVIDENCE_READER_MODEL`      |

`AKP_EVIDENCE_READER_ADAPTIVE_MAX_CANDIDATES` must be at least N. A knowledge base's `reader.rankingMode` and `reader.readPassages` override the first two switches per knowledge base. Cost: ranking adds nothing beyond admission; each extra passage read is one more Reader call (two with quote confirmation), so N = 8 roughly doubles Reader latency against N = 4, and a wider window W only costs cross-encoder shortlist scoring.

**Scoring.** Rank 1 is the first hit of the response's candidate order (admitted hits, then exploratory hits); report lookup R@1, R@10, MRR, gold admitted, near-miss admitted and admitted passages that answer (blind judges, a reason per verdict), with mean and p95 latency. Adoption rule, written before the run: adopt a ranking mode as a knowledge-base default only if R@1 rises, near-miss admissions do not rise and admitted-passage precision does not fall.

### Tenth sealed set: reading the first passages (2026-12-24)

**Goal.** The passage that answers among the first five for 95% of the questions, and fewer confirmations where there is no answer. The previous sealed set on the same corpus gave 50 of 54 (93%) and wrong confirmations in 2 or 3 of 10 questions.

**Corpus.** A real university course: about 155 documents and 6,700 passages of slides, scanned pages, photographs, spreadsheets, code and exams, in Spanish and English.

**Change.** The ten best placed passages are read with the question by the extractive question-answering model already pinned for the evidence verifier (`xlm-roberta-base-squad2-distilled`, int8, on the processor). Its margin, the best answer span against "no answer", gives each passage a second place; both places count alike (reciprocal rank, constant 20). A confirmation of the support rules is kept only at a margin of -8 or more. The model confirms nothing by itself.

**Development set** (130 questions already used, 109 with an answer), with the final code and the question in both languages:

| Arm         | First | First 3 | First 5 | First 10 | Wrong confirmations (21) | Right passage confirmed |
| ----------- | ----- | ------- | ------- | -------- | ------------------------ | ----------------------- |
| Without it  | 81    | 96      | 99      | 105      | 7                        | 50                      |
| Reading ten | 77    | 99      | 105     | 105      | 1                        | 43                      |

**Sealed set.** 145 passages drawn at random, none used before; 104 questions written from them (the rest were footers, licences or unreadable photographs) and 25 questions whose answer is not in the course. The questions and their keys were hashed before the run (SHA-256 `5d0b46d5…88d2ffb2`) and the set was run once.

| Question sent      | First    | First 3  | First 5       | First 10  | Nothing confirmed without an answer |
| ------------------ | -------- | -------- | ------------- | --------- | ----------------------------------- |
| In one language    | 76 (73%) | 93 (89%) | 93 (89%)      | 94 (90%)  | 23 of 25                            |
| In both (`alsoAs`) | 79 (76%) | 98 (94%) | **100 (96%)** | 102 (98%) | 23 of 25                            |

The 95% interval of the 96% is 91% to 98%. Of the 18 questions in English about Spanish documents, 12 were answered in the first five when asked in one language and 17 in both, so assistants are told to send both.

**Limits.** The same person wrote the questions and the change, from passages drawn at random. One corpus. The set measures whether the passage is found, not the written answer. The support rules confirm little: something was confirmed for 36 of the 104 questions with an answer, and what is not confirmed is still returned, in its place, as not confirmed. The right passage is first a little less often than without the reading on the development set. Reading costs 2.0 to 2.8 seconds per search on a laptop processor.

### Entity graph retrieval channel (design, beta, 2026-12-14)

The document graph only expands from documents lexical or vector search already found (typed relations, shared-entity edges, DRIFT/GLOBAL communities, PPR over documents), and on the development and sealed sets it added nothing. `ENTITY_GRAPH` is a separate channel with its own entry point, in the style of HippoRAG: the question is linked to graph nodes by name, and Personalized PageRank from those nodes ranks passages. It enters reciprocal-rank fusion as an independent ranked list next to lexical and vector. **It is a beta option, off by default, measured on multi-document questions only** ([ninth sealed set](#ninth-sealed-set-the-entity-graph-on-multi-document-questions-s48-2026-12-20)); it is enabled per knowledge base (`hybrid.entityGraph` in the retrieval settings) or, for benchmarks, by `AKP_ENTITY_GRAPH_ENABLED=true` (an explicit `false` in the settings wins).

- **Nodes and facts.** Nodes come from approved `entity_relations` frontmatter (`"subject | relation | object"`): one node per normalized name in a vault (Unicode NFC, case folding, Unicode letter/number tokens). A node is a named thing (`ENTITY`) or a defined idea, method, theory or principle (`CONCEPT`, from `entity_concepts`). A document's own aliases become aliases of a node only when the node names that document (its title or identifier). Facts keep their relation and their provenance document.
- **Extractor (`entity-relations-v2`).** The domain-neutral relation set gained conceptual types (`defines`, `is_a`, `depends_on`, `causes`, `supports`, `contradicts`, `example_of`, with the existing `part_of`). Both ends of a relation must still occur verbatim in the source; a concept mark is kept only for a relation end, and a definition only when its term is a relation end and its quote, a sentence of the source, is copied verbatim.
- **Definitions are quotes, not text.** A definition is shown only when the projection locates the quote in a unit of the document that states it; the node stores that unit. It is navigation, citable only through its source passage, never model-written evidence.
- **Mentions.** Each node is linked to the leaf units of the graph revision whose text contains its name or an alias as a whole token sequence. A bare number or amount and a name longer than eight tokens are never matched in text. At most 1,000 mentions are stored per node beyond those in documents that state a fact about it; the mention count stays exact for specificity.
- **Projection.** `rebuildEntityGraph` (`@akp/indexing`) rebuilds the vault's graph whole, in one transaction, in both the incremental and the full projection path, so removing a relation in review removes its facts. Rows (migration `121_entity_graph_projection.sql`) are `DERIVED_INDEX`, keyed by vault and graph revision.
- **Linking.** Candidate nodes share a name token or five-character stem with the question (array overlap on a GIN index; `pg_trgm` stays disabled). A node links when the question contains at least 60% of a name's tokens (a stem-only match counts 0.75); its seed weight is that coverage times `1/ln(e + mentions)`, so rarer nodes count more. At most eight nodes seed. Entity-name embeddings were not added: they would need their own generation lifecycle tied to the embedding provider, and the vector channel is itself off by default, so linking is lexical only until a measurement asks for more.
- **Ranking.** PPR (`ppr.ts`, restart 0.5) runs over the authorized neighborhood: facts up to two hops from the seeds (at most 200 nodes and 600 facts) and up to 20 mentions per node, preferring units of documents that state a fact about it. Facts and mentions are undirected edges; only passage nodes are ranked. The walk also starts from the first ten direct passages, alternating vector and lexical, and from up to 24 entities they mention; `AKP_ENTITY_GRAPH_PASSAGE_SEED_WEIGHT` (0 to 1, default 0.5, the measured value) sets their share.
- **Scope at every hop.** A node is a candidate only through a fact whose provenance document, or a mention whose unit and document, the caller may read (vault, path prefix, lifecycle, trust floor, mode and raw grants, the same predicates as every channel). Traversal follows only such facts, only such units are returned, and every node carries its vault so PPR fails closed on an edge between vaults. Residual: a name surface form contributed by a document the caller cannot read can still link a node that the caller reaches through another, authorized document; only authorized passages are returned.
- **Navigation.** `GET /v1/vaults/{vaultId}/entity-graph/nodes?q=` finds nodes by name and `GET /v1/vaults/{vaultId}/entity-graph/nodes/{nodeId}` returns one node with its kind, located definition quote, neighbours by relation and source passages with their locators, all through the same scope plus an agent's trust and screening floor (MCP `akp_find_graph_nodes`, `akp_get_graph_node`). A Web view is a follow-up.
- **Measuring it.** `scripts/entity-graph-relation-bench.ts` runs the extractor prompt with a local model over every managed document of a copy of a bench database and rebuilds the projections there; the comparison is the hybrid default against the same configuration with `AKP_ENTITY_GRAPH_ENABLED=true`, on development and sealed sets, under the retrieval generality policy. The result is the [ninth sealed set](#ninth-sealed-set-the-entity-graph-on-multi-document-questions-s48-2026-12-20).
