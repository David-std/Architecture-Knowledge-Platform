# Retrieval and Context Engineering Guide

## What this feature is

AKP retrieval combines bounded exact, lexical, optional vector, graph, code, community/PPR and reasoning-assisted channels into source-backed search results and `ContextPacket` outputs.

The system separates candidate generation, policy filtering, ranking/fusion and context assembly. Citations, revision metadata, gaps, conflicts and degradation warnings travel with the result so callers can distinguish evidence from ranking signals.

## Correctness before ranking

```text
principal + authorized scopes
            │
            ▼
temporal / profile / revision constraints
            │
            ▼
query shape + intent
            │
            ▼
permitted candidate channels
            │
            ▼
exact · lexical · vector · code · graph · temporal · raw
            │
            ▼
support / truth / freshness validation
            │
            ▼
fusion → optional rerank → dedupe/diversity/conflict coverage
            │
            ▼
bounded Evidence-aware ContextPacket
            │
            ▼
final revision-set verification
```

Similarity and ranking answer relevance questions; they do not override authorization, lifecycle, temporal validity or support.

## Structured ingestion and atomic identity

The Markdown parser retains document and multi-block section containers for
parent context. Single-block sections do not need a second copy of the same
body. Long prose, list and code blocks have bounded structural fragments;
their source remains available through the parent unit. A character budget
does not establish compliance with a model's token window: measure the actual
tokenizer input, including any title/heading prefix, before claiming complete
vector coverage.

Markdown tables produce a table parent, source rows and source cells with
one-based table/row/column coordinates. Nonempty rows own retrieval; cells
retain source identity and are not separately embedded. Headers travel as
heading context. Portable artifact page, slide, sheet and table coordinates
are inherited from extraction provenance. A row or header is ranking context,
and cannot donate answer bytes from another selected cell. Unparsed tables
retain their original fallback representation.

Available table and figure captions are source material too. Artifact rendering
preserves each caption in reading order with the item's inherited page or table
locator. A no-grid table keeps its existing text fallback, and a distinct
caption is retained beside that text; equal caption and text are emitted once.
When a caption is rendered as its own unit, it remains bound to that unit's
provenance and cannot authorize an answer from another row, cell or neighboring
unit. Citation spans use exact UTF-16 offsets in the bound Markdown source
frame. Fidelity to the original binary is measured separately.

OCR recovers text printed in an image but not what the image shows: which side
a connector is on, or the shape and colour of a symbol. When an administrator
sets `AKP_VISION_ENDPOINT` and `AKP_VISION_MODEL` (an OpenAI-compatible chat
completions endpoint that accepts images), each image and OCR-routed page also
receives a generated description, bounded by `AKP_VISION_MAX_IMAGES` per
document (default 20) and `AKP_VISION_TIMEOUT_SECONDS` (default 120). A
reasoning model can spend its whole reply budget thinking and return nothing;
`AKP_VISION_REASONING_EFFORT` (`none`, `minimal`, `low`, `medium` or `high`)
is then sent as `reasoning_effort`, and is omitted when unset. The
description is a figure item with `derivation=generated-description`, rendered
as `> Generated image description:` with the page locator, so a reviewer sees
model output separately from source text and can remove it before approval.
`AKP_VISION_MODE` defaults to `remote`, which requires HTTPS on a non-loopback
host; a remote provider is never used for a `LOCAL_ONLY` or `NO_PAID` request.
A failed description adds the warning `VISION_DESCRIPTION_FAILED` and keeps
the OCR result. The capability is off when the variables are unset.

A generated description can still get a figure wrong; in measured diagrams a
local model sometimes drew an arrow backwards. An agent that can see images
checks the original instead: `akp_view_source_page` (MCP) returns one page of
the PDF, scan or image a document was extracted from as a PNG of at most 2000
pixels, through `GET /v1/sources/{id}/pages/{page}/image`, with the same
`source:read` access as the original. The extractor renders PDF pages with
`pdftoppm`. A search hit's `sourceLocation.page` names the page; an image page
costs more context than its text, so use it when the text does not settle the
answer.

A separate visual channel (ADR 0008) finds a page by what it shows. When the
extractor has the `visual` extra and `AKP_VISUAL_PROVIDER=siglip`, and the
worker and API run with `AKP_VISUAL_ENABLED=true`, every PDF page (rendered at
150 DPI) and image source is embedded with a SigLIP-family encoder
(`AKP_VISUAL_MODEL`, default `google/siglip2-base-patch16-224`, pinned by
`AKP_VISUAL_MODEL_REVISION`); page images go to the object store and vectors
to `visual_page_embeddings`. Search embeds the query with the same model's
text tower, ranks pages by image similarity and returns each match as a hit
on the document extracted from that source, with that page's extracted text,
fused with the other channels by rank. Hits carry
`VISUAL_PAGE_MATCH:<source>:<page>`; the channel is skipped for as-of
requests and reports `VISUAL_CHANNEL_UNAVAILABLE` when the encoder fails. A
failure while embedding at ingestion records `VISUAL_PAGES_FAILED` and leaves
the source searchable by its text. Off by default until the evaluation in
ADR 0008 shows a gain.

Fusion preserves each document/unit pair as a separate identity. Document-only
signals attach to a leaf only when the observed leaf channels agree on exactly
one unit; otherwise they remain document-scoped. Reranking uses that same atomic
identity. Retrieving the right document therefore does not substitute for
retrieving the unit containing the answer.

## Document editions and supersession

Editions of one document, such as "Travel policy (version 1)" and
`travel-policy-v2.docx`, are recognised during compilation from the source
title: the family is the title with version, ISO date and year markers removed
(case and accents folded, at least six characters), and editions are ordered by
an explicit version number, else by date. A year and a full date of that same
year are not ordered. Comparison is limited to approved managed documents and
pending drafts in the same vault and path scope.

Compilation only proposes the relation. The draft gains `supersedes` for older
editions and `superseded_by` for newer ones, with a review reason and, for
approved documents, an impact conflict. A relation the draft already declares
is kept as written. The reviewer can remove the proposed relation before
approval.

Lifecycle is derived from canonical Markdown, not set by the compiler. When the
relation index is rebuilt after publication, a managed document targeted by a
live `supersedes` relation (or declaring `superseded_by`) becomes `SUPERSEDED`
with its units, and retrieval excludes it. Removing the relation in a later
publication returns the document and its units to `ACTIVE` without
re-indexing them. A relation that names a draft is inert until that draft is
published.

## Entity relations from ingested sources

A space can assign a model to the `RELATION_EXTRACTOR` role (Settings → models).
Without an assignment the stage is off. During compilation the model lists the
relations each source states between the things it names, using a small
domain-neutral set of relation types. A relation is kept only when both of its
ends occur verbatim in the first 12,000 characters of the source text, and the
model never names a document. Failures and a missing model leave the draft
unchanged; the job records the outcome in `compilation.relationExtraction`. A
hosted model is not used when the source, space or organization requires local
processing.

The relations are added to the source's review draft as `entity_relations`
frontmatter (`"subject | relation | object"`), so the reviewer can remove wrong
ones. After approval, the relation index links two managed documents with a
`related_to` edge when they name the same entity (as a subject in at least one
of them) or state the same relation to the same object. A shared bare value such
as "20%" does not link them, and a name found in more than eight documents is
ignored. Removing a relation in a later publication removes its edge.

The extractor also marks which relation ends are concepts (defined ideas,
methods, theories, principles) in `entity_concepts`, and may add a definition
quote copied verbatim from the source in `entity_definitions`
(`"term | sentence"`). The index projects all three into the entity graph:
nodes of kind `ENTITY` or `CONCEPT`, fact edges with their provenance, and
mentions of each node in passages. The `ENTITY_GRAPH` retrieval channel (beta, off by default)
and the read-only node navigation routes use it; a definition is shown only
when it is located in a source passage and is cited through that passage. See
the [RAG capability review](../architecture/rag-capability-review.md#entity-graph-retrieval-channel-design-beta-2026-12-14).

## When to use it

Use `/v1/search` for ranked evidence/document lookup. Use `/v1/context` or the agent façade when a task needs a bounded packet that combines evidence, policy context, conflicts, required actions and continuation handles.

Use temporal, code or impact-specific actions when the question has those semantics rather than relying on a broad conceptual query.

## Configuration

Search requests define query/intent, authorized space/vault scope, minimum trust, mode, limit and optional channel requirements.

`AKP_VECTOR_ENABLED` controls optional vector retrieval. Embedding generations are versioned; a query uses the compatible active generation or degrades explicitly.

`AKP_EMBEDDING_PASSAGE_CONTEXT=body-v1` preserves the original embedding input.
The explicit experimental option `title-heading-v1` prepends the document title
(first 160 Unicode code points) and nearest heading context (last 320 code points)
to each complete passage. It creates a different generation descriptor and
configuration hash; query model, role and prefix stay unchanged. Managed indexing
and read-only vault import use the same recipe. Vector rows retain the canonical
body hash and a separate SHA-256 of the exact prepared input. Metadata changes
invalidate contextual cache reuse and stale contextual vectors cannot appear in
search. No source or approved Markdown is rewritten to add this context.

The explicit experimental option `document-context-v1` is meant for documents
extracted from raw files, whose passages often lack a heading that names the
party, product or site they are about. Each passage is prefixed with up to four
lines, each omitted when empty:

```text
Document: <title, first 160 code points>
About: <first embeddable paragraph of the document, whitespace folded, first 200 code points>
Location: <page N | slide N | sheet NAME, table N, row N, from the unit locator>
Section: <heading path without a leading copy of the title, last 240 code points>
```

The unit that supplies the `About` line does not repeat it. The recipe is
deterministic: no model writes it. `akp_embedding_unit_input_text` (migration 103) computes the same text in PostgreSQL, so vector rows, cache reuse and
query-time filtering are bound to the exact title, lead paragraph, locator,
heading path and body. Editing a document's first paragraph re-embeds every
passage of that document. The lexical channel is unchanged.

Run `pnpm benchmark:embedding-context` to compare both recipes with fresh E5
inference on the synthetic domain-disjoint pack. The option remains off by default;
use normal projection regeneration to build it and benchmark before activation.
The provider token limit still applies: this recipe does not repair overlong chunks.
Metadata improves retrieval scope, not answer authority. This experiment does not
establish general source/span precision or precision for unseen question families.

### Cross-lingual query translation

When questions and sources use different languages, the optional `openai-compatible-translation` query transform asks any OpenAI-compatible chat endpoint for one faithful translation of the query into each listed corpus language. Each translation is an additional lexical and vector retrieval variant, merged by best score; the original query always runs first, every variant is persisted in the query trace, and admission still judges candidates against the original query. Translations never grant evidence support. An unknown language, an empty or oversized variant, or a copy of the original query is dropped; a malformed reply, HTTP error or timeout skips translation with `QUERY_TRANSFORM_SKIPPED` and retrieval continues with the original query.

```dotenv
AKP_QUERY_TRANSFORM_PROVIDER=openai-compatible-translation
AKP_QUERY_TRANSLATION_BASE_URL=http://127.0.0.1:11434
AKP_QUERY_TRANSLATION_MODEL=qwen2.5:7b-instruct
# ISO 639-1 codes of the corpus languages.
AKP_QUERY_TRANSLATION_LANGUAGES=es,en
# Optional
AKP_QUERY_TRANSLATION_TIMEOUT_MS=10000
AKP_QUERY_TRANSLATION_API_KEY=
AKP_QUERY_TRANSLATION_JSON_RESPONSE_FORMAT=true
```

`AKP_QUERY_TRANSFORM_MODE` decides when Search uses the configured transformer. `always` (the default) transforms every query. `on-weak-retrieval` is corrective: the original query runs alone first, and only when it admits no evidence does Search run a second pass with the transformed variants. The response then carries `correctiveRetrieval` with the trigger (`NO_ADMITTED_EVIDENCE` or `NO_CANDIDATES`) and whether the second pass admitted evidence, plus a `CORRECTIVE_RETRIEVAL_APPLIED` warning. Supported queries pay no transformer latency. Answer inherits this behaviour through Search; Context still transforms every query when a transformer is configured. A knowledge base's `queryTransform` setting (`OFF`, `ALWAYS`, `ON_WEAK_RETRIEVAL`) overrides the mode for its one-vault requests; `OFF` also applies to Context.

`AKP_QUERY_TRANSFORM_ENABLED=true` without a provider still selects the deterministic decomposer. The endpoint receives the query text, so a hosted endpoint is appropriate only where sending queries to that provider is acceptable.

Document relations are traversed only for questions planned as impact analysis; ordinary questions never read them. Graph traversal is bounded by hops, fanout, candidates and time. Community/PPR policies bound nodes, iterations, allowed domains/relations, score threshold and per-scope caps. DRIFT uses exact/lexical/vector seeds to orient the active community index, excludes those seed documents from the community expansion, and contributes only the additional truth-valid members through normal fusion. GLOBAL community routing remains a separate corpus-wide mode.

The registered retrieval arena measures DRIFT as its own feature-on configuration alongside GLOBAL community routing and PPR. Those results are comparative evidence only; they do not select a production default, and community summaries remain non-citable derived indexes.

Vector access-path selection is also evidence-gated. AKP has dimension-specific HNSW indexes and a filtered ANN fixture that measures exact-vs-HNSW recall, latency and leakage under vault/path predicates, but the registered real product corpus is still too small to select a production index policy. Production queries therefore provide the authorized/truth-valid filters plus `ORDER BY <=> LIMIT` and leave the physical access path to the PostgreSQL planner. AKP does not label that path `EXACT_SCAN`, `HNSW` or `IVFFlat` unless an observed plan and a representative benchmark justify doing so.

Context packets enforce token/budget constraints and support compact/full modes plus continuation rather than unbounded vault loading.

## Normal workflow

1. Resolve the caller's authorized vault/path scope.
2. Plan the query from intent and available capabilities.
3. Run enabled candidate channels independently.
4. Filter by lifecycle, trust, authorization, freshness and temporal support.
5. Fuse/rerank bounded candidates.
6. Assemble a context packet with citations, conflicts, gaps, actions and revision metadata.
7. Revalidate captured truth/context revision when strict consistency requires it.

Query transformations and reasoning plans may improve retrieval, but their output is validated before execution and cannot introduce arbitrary SQL/Cypher operators.

### Stage diagnostics and evaluation boundaries

`queryKnowledge` exposes an optional application diagnostic sink after scope,
trust and truth filtering. It records the authorized channel units, the full
fused pool, the bounded pool before/after reranking and the returned unit
identities. The context assembler exposes a separate selection sink identifying
token-budget omissions, per-document section limits and missing evidence.
These sinks contain identities, ranks, scores, generation and policy metadata;
they exclude queries, titles, paths, passages and citation text. They are
out-of-band and do not change support policy or packet budgets.

`diagnoseEvidencePipeline` compares those observations with explicit gold
document/unit/span labels. It distinguishes missing source bytes, missing units,
channel/fusion losses, shortlist and rerank losses, admission errors, invalid
spans, context omissions and observed generation failures. A sibling unit cannot
stand in for a gold unit. Missing observations remain unmeasured; incomplete
labels cannot produce admitted-unit precision. An absent or unannotated gold
span cannot produce an exact citation precision claim.

The generalization admission report includes per-unit loss attribution and a
breakdown by failure stage. Its candidates are supplied, so ingestion, retrieval,
ContextPacket and generation remain explicitly unmeasured. The runtime and
registered public matrices capture actual channel/fusion/rerank snapshots, but
their main matrices still seed one unit per source document and lack exhaustive
exact span labels. The registered report additionally rebuilds parsed atomic
units for separate fusion-identity and frozen-pool BGE studies. Their small
product-document slice cannot establish arbitrary-vault retrieval quality,
fresh private E2E, an untouched family-disjoint holdout or 20K/100K distractor
quality. Candidate-depth and assertion-recall measurements remain separate
variables; they do not increase production context budgets.

`pnpm audit:retrieval-unitization` inspects a specified space/vault's current
projection and reports aggregate unit types, table coordinates, character
budgets and generation parity. It requires `DATABASE_URL`, `AKP_AUDIT_SPACE_ID`
and `AKP_AUDIT_VAULT_ID`; `AKP_RETRIEVAL_UNITIZATION_REPORT` optionally saves the
aggregate report. It does not measure exact tokenizer lengths, extraction
fidelity, query recall or source-span precision. Source-to-document fidelity
must be checked separately: an indexed revision cannot prove that every input
file or every distinct source body survived ingestion.

## Evidence admission boundaries and insufficiency

Evidence admission is intentionally separate from relevance ranking. The target architecture has three bounded responsibilities:

1. `StructuralEvidenceGuard` owns hard invariants that a semantic model must not override: authorization, truth/lifecycle state, visible-source span integrity, hidden-comment exclusion, selected table-cell scope, explicitly requested year/number/unit constraints, exact identifier identity, and rejection of question-only or otherwise non-assertive source text.
2. `StructuredPropositionMatcher` owns typed claim/rule/decision matching when a canonical proposition projection exists.
3. `SemanticEvidenceReader` owns ordinary prose and ambiguous semantic support. `ANSWERS` and `CONTRADICTS` require an exact visible source span (or the selected table cells); malformed output, timeout or an unmappable quote fails closed.

These boundaries do not make a relevance score evidence authority. The cross-encoder and other rerankers may order or shortlist candidates, but only admission can return a unit as supported evidence.

The default deterministic path still retains legacy prose authority through `PASSAGE_TEXT_SUPPORT` and `PASSAGE_CUE_SUPPORT`. Structural-only removal collapses ordinary-prose recall, so the replacement is the layered composition rather than deletion. The explicitly configured [`LAYERED` admission mode](#layered-admission-layered) withdraws that legacy authority; it is not the default while its precision over unreviewed units remains unadjudicated and its fresh family-disjoint holdout is pending. Do not add query- or corpus-specific cue dictionaries to work around an experiment failure.

The source-bound reader contract is available only when explicitly configured. Optional semantic verifier/reranker providers remain disabled by default and must fail safely; a provider error cannot silently enable a different authority path.

### Bounded missing-slot follow-up

AKP also contains a reusable **shadow-only** requested-answer follow-up primitive. It is not a production retrieval-quality default or route behavior.

When the governed answerability result is unsupported, the helper may perform at most one retrieval-only follow-up if the original query has a safe bounded `RequestedAnswerSlot` projection. The follow-up query is built only from the projected relation anchor and bound argument anchors. The slot projection itself never grants support.

After that retrieval, AKP reassesses the returned candidates against the **original user query**, through the normal authorization/truth/admission path. There is no recursive second follow-up. Unsupported why/how/when or free-form prose queries that cannot be projected safely do not trigger this helper. If the bounded second pass still lacks support, the orchestration result is `INSUFFICIENT_KNOWLEDGE`.

The frozen shadow contract achieved perfect contract accuracy, but the later normal-pipeline public experiment produced no correct recoveries and was rejected for no measured advantage. Therefore the helper remains a safe orchestration primitive only: it is not wired as a production route-level recovery policy and must not be presented as a demonstrated retrieval-quality improvement.

## Contextual evidence verifier

Admission decides whether a retrieved unit answers the query, so it can be returned as `SUPPORTED` evidence rather than an exploratory candidate. The current deterministic path still contains semantic cue logic as well as structural guards. The supplied-candidate pack in `evals/generic/evidence-admission` measures admission precision and coverage separately from retrieval; it has source/domain-disjoint splits with overlapping question families. Its results cannot establish a reader default for unseen families.

The contextual cross-encoder scores each unit under its title and heading path,
with link targets removed and table rows restated with their headers. The pinned
multilingual BGE model records an experimental relevance judgment. That score
cannot establish whether the requested relation, value or period is supported,
and cannot admit evidence in the API. The separate registered reranking study
compares the same frozen authorized hybrid pools before and after BGE ordering;
it records gold loss, ranking quality and scoring cost without enabling a
production reranker default.

Enable it explicitly:

```dotenv
AKP_EVIDENCE_VERIFIER_PROVIDER=contextual-cross-encoder
AKP_EVIDENCE_VERIFIER_MODE=SHADOW
# Optional experimental diagnostic threshold; default 0.2.
AKP_EVIDENCE_VERIFIER_MIN_SCORE=0.2
AKP_EVIDENCE_VERIFIER_MAX_CANDIDATES=32
```

`SHADOW` records the verifier decision beside the deterministic one without changing results. `ENFORCE` admits exactly the candidates the verifier supports, after authorization, trust, lifecycle and temporal filtering; quantity and year requirements of the query remain hard gates, and exact identifier lookups keep their deterministic path. Candidates beyond `AKP_EVIDENCE_VERIFIER_MAX_CANDIDATES` stay exploratory. Only `cross-encoder-reader` may run in `ENFORCE`; relevance-only cross-encoder and extractive QA providers remain diagnostics. The API rejects relevance-only enforcement rather than silently accepting it or downgrading the configured mode.

The pinned model is cached in `AKP_MODEL_CACHE_DIR` and scores on CPU. Measure
load and scoring latency on the intended hardware; the candidate limit bounds
work. A provider failure records `VERIFIER_ERROR`. Shadow mode retains the
deterministic decision; enforced reader mode leaves an unsupported natural
language candidate exploratory. Base retrieval works without a paid provider.

The pack includes adversaries with missing rows/columns, wrong entities or
periods and reversed relations. High relevance on those units is a ranking
signal, not an admission result. Evaluate false acceptance and exact source
spans independently of any threshold sweep.

### Reader stage

The `cross-encoder-reader` provider adds the stage that a relevance model cannot provide. The cross-encoder shortlists the highest-scoring candidates, and a language model behind any OpenAI-compatible chat endpoint, such as a local Ollama, llama.cpp or LM Studio server, judges each shortlisted unit: does the passage itself state the requested information, and which exact passage text says so? A judgment counts only when its quote is verbatim body text; the quote is mapped back to its exact original prose characters or original table row, which becomes the inspectable evidence span. A paraphrased or invented quote, or a quote taken from the heading, leaves the candidate exploratory. The passage is sent as delimited data with an instruction to ignore instructions inside it, and decoding is greedy.

```dotenv
AKP_EVIDENCE_VERIFIER_PROVIDER=cross-encoder-reader
AKP_EVIDENCE_VERIFIER_MODE=ENFORCE
AKP_EVIDENCE_READER_BASE_URL=http://127.0.0.1:11434
AKP_EVIDENCE_READER_MODEL=<model name served by the endpoint>
# Optional
AKP_EVIDENCE_READER_API_KEY=
AKP_EVIDENCE_READER_SHORTLIST=4
AKP_EVIDENCE_READER_TIMEOUT_MS=30000
# Optional: defaults to 256 tokens. Set only after an independent benchmark.
# AKP_EVIDENCE_READER_MAX_OUTPUT_TOKENS=1024
# Optional: omitted by default; host/model may reject unsupported values.
# AKP_EVIDENCE_READER_REASONING_EFFORT=low
```

The reader sends passage text to the configured endpoint. Use a local endpoint, or a remote one only where sending the vault content is acceptable. Its admission quality depends on the model and must be measured on the admission pack before it is enforced.

### Layered admission (`LAYERED`)

`LAYERED` makes `LayeredEvidenceAdmissionPipeline` the only admission authority for search and context requests. The structural guard keeps lifecycle, truth, exact-identifier, visible-span and explicit year/number/unit authority; structured propositions and the `cross-encoder-reader` semantic layer own support. The deterministic passage reasons, including `PASSAGE_TEXT_SUPPORT` and `PASSAGE_CUE_SUPPORT`, are still computed as diagnostics but never admit. Only an `ANSWERS` verdict with an exact visible source span admits a unit; `CONTRADICTS` and `RELATED_NOT_ANSWERING` stay exploratory. Candidates beyond `AKP_EVIDENCE_VERIFIER_MAX_CANDIDATES`, in fused pool order, are not read and stay exploratory. A reader timeout, error or malformed batch admits nothing, records `VERIFIER_ERROR` and adds `EVIDENCE_VERIFIER_DEGRADED:VERIFIER_ERROR`; it never falls back to legacy authority.

```dotenv
AKP_EVIDENCE_VERIFIER_PROVIDER=cross-encoder-reader
AKP_EVIDENCE_VERIFIER_MODE=LAYERED
AKP_EVIDENCE_READER_BASE_URL=http://127.0.0.1:11434
AKP_EVIDENCE_READER_MODEL=qwen2.5:7b-instruct
# Optional
# Leading pool candidates the shortlist may read, 1..64.
AKP_EVIDENCE_VERIFIER_MAX_CANDIDATES=16
# Fail-closed bound for one admission batch, 10..60000 ms; below the 30 s request timeout.
AKP_EVIDENCE_ADMISSION_TIMEOUT_MS=25000
# Hosted OpenAI-compatible endpoints only.
AKP_EVIDENCE_READER_API_KEY=
# Set to false for hosts that reject `response_format`.
AKP_EVIDENCE_READER_JSON_RESPONSE_FORMAT=true
```

Measured evidence, aggregate only: on identical fresh `queryKnowledge` pools for a private vault (113 questions: 95 answerable, 18 unanswerable), the frozen layered composition with `qwen2.5:7b-instruct` Q4_K_M, `evidence-reader-v4` and an order-only BGE v2-m3 top-4 shortlist over the whole pool admitted an exactly bound gold atomic unit for 43/90 questions, against 19/90 for the default deterministic gate, and admitted on 1/18 unanswerable questions against 4/18. Its remaining misses were candidate retrieval (17), the reading shortlist (15) and the reader (15). Admissions outside the reviewed gold documents were not adjudicated, so admitted-unit precision is not measured and the mode is not a default. In that run the first 16 pool candidates contained 40 of the 43 admitted gold units; a wider window trades shortlist latency for recall.

A hosted model is configured the same way, with its OpenAI-compatible base URL, model name and `AKP_EVIDENCE_READER_API_KEY`. For example, the Gemini compatibility base URL is `https://generativelanguage.googleapis.com/v1beta/openai/`. It receives every shortlisted passage and the query, so use it only where sending that vault content to the provider is acceptable, and compare it with the local reader on the same pools before enforcing it.

**Hosted plan terms decide where vault content may go.** The Gemini API's unpaid tier (free quota, including keys created in Google AI Studio without billing) lets Google use submitted content and generated responses to provide, improve and develop its products, and lets human reviewers read them ([Gemini API Additional Terms](https://ai.google.dev/gemini-api/terms)). Send private vault content only to a paid tier whose terms exclude training on customer content, or to a local model. AKP cannot tell the tier from the endpoint, which is the same for both, so this is an operator decision: configure a hosted key only from a billed project, and keep spaces that hold private sources on `LOCAL_ONLY` residency unless such a key is in place. The same applies to every hosted model role (evidence reader, answer Writer, source screening, query translation, vision, transcription).

The optional `AKP_EVIDENCE_READER_MAX_OUTPUT_TOKENS` sets the `max_tokens` request field (16–16,384, default 256). The optional `AKP_EVIDENCE_READER_REASONING_EFFORT` sends `reasoning_effort` (`none`, `minimal`, `low`, `medium`, `high`); it is **omitted** without explicit configuration. Provider/model support varies. Gemini compatibility maps `reasoning_effort` to model-specific thinking settings and may reject `none`. Increasing either setting can change latency, cost and exact source-quote behavior, so require a separately pre-registered A/B against the same frozen pools. Default model behavior and prompt remain unchanged, and malformed/unfinished replies still fail closed. Reader IDs distinguish nondefault token/reasoning configurations to prevent trace collisions.

#### Reader-informed ranking and per-space Reader

By default the Reader only decides admission. With ranking on, its verdicts also reorder the candidate pool before Search and Context split it into admitted and exploratory hits: `PROMOTE_CONFIRMED` moves passages the Reader confirmed (a source-bound `ANSWERS`, after quote confirmation when that is on) ahead of every other candidate; `PROMOTE_AND_DEMOTE` also moves passages it read and judged not to answer (`READER_FOUND_NO_ANSWER`, `READER_QUOTE_SUFFICIENCY_NOT_DEMONSTRATED`) behind the unjudged ones. Fused order is kept inside each group, so ties break by the earlier fused position. Candidates outside the admission window, not shortlisted, withheld or contradicting are unjudged and keep their place. The ranking never calls the Reader again: it reuses the admission verdicts, so it adds no model calls, and a Reader error or timeout keeps the fused order with `READER_RANKING_DEGRADED:VERIFIER_ERROR`. Each moved hit records `retrievalTrace.readerRanking` (verdict, pre- and post-rank) and `reader:<verdict>` in its selection reason. It applies only where Reader verdicts carry admission authority (`LAYERED` or `ENFORCE`), never to a shadow verifier.

```dotenv
# Deployment default, OFF until measured; a knowledge base's reader.rankingMode overrides it.
AKP_EVIDENCE_READER_RANKING_MODE=OFF
# Hosted chat-completions endpoints a space may choose for its Reader (https, exact match).
AKP_EVIDENCE_READER_ALLOWED_ENDPOINTS=
```

A knowledge base sets `reader: { rankingMode, readPassages }` in its retrieval settings. `readPassages` (1–16, default `AKP_EVIDENCE_READER_SHORTLIST`) is how many shortlisted passages the Reader reads per question: each costs one model call, two with quote confirmation, so 8 passages roughly double the Reader latency of the default 4. Under `LAYERED`, a space can choose its Reader model with the `EVIDENCE_READER` model role: a loopback Ollama pinned by digest, or an `OPENAI_COMPATIBLE` endpoint listed in `AKP_EVIDENCE_READER_ALLOWED_ENDPOINTS` with the name of an `AKP_*_API_KEY` variable. A Reader that is not on this machine (a hosted role, or a deployment Reader whose base URL is not loopback) never receives a passage whose space residency or any source of its document is `LOCAL_ONLY` or `ORG_APPROVED`, or whose source is `NO_PAID`: such candidates get `STRUCTURAL_READER_RESIDENCY_WITHHELD` and stay exploratory. A chosen Reader that cannot run (credential missing, endpoint not allowed) admits nothing (`STRUCTURAL_READER_UNAVAILABLE`) rather than falling back to another model.

Measure a change with:

```powershell
pnpm benchmark:evidence-admission:generalization
$env:AKP_EVIDENCE_ADMISSION_VERIFIER = "contextual-cross-encoder"
$env:AKP_EVIDENCE_VERIFIER_MIN_SCORE = "0.2"
pnpm benchmark:evidence-admission:generalization
```

## Optional extractive evidence reader

The local multilingual QA adapter remains optional and `SHADOW` only. It extracts a span from the authorized atomic passage; an extraction score does not establish that a proposition follows from that span.

The pinned SQuAD2 reader retains its CLS no-answer outcome and compares it with bounded context spans. Question, padding and special tokens cannot become answers. This follows the [Transformers null-answer decoder](https://github.com/huggingface/transformers/blob/v4.57.1/src/transformers/pipelines/question_answering.py). The installed Transformers.js reader discards that outcome after computing its probability, so AKP decodes the model logits explicitly.

Input exceeding the model token window fails explicitly instead of silently truncating a question or evidence. Citation offsets must match the original UTF-16 passage. Without model offsets, a decoded answer must occur exactly once; ambiguous repetitions or Unicode case-folded matches cannot fabricate a locator.

`benchmark:evidence-verifier-shadow` records decisions, reasons, spans and threshold sweeps. Its synthetic examples are development regressions, not independent calibration. A model that returns a thematic span, misses a supported relation, or cannot handle a table remains in shadow until document- and question-family-disjoint evaluation supports promotion.

The BGE reranker/binary-entailment comparison is also a development experiment. Its `HOLDOUT` has disjoint synthetic sources but reuses question families; it cannot establish generalization to unseen families. Reports mark that boundary explicitly. A precision denominator of zero is [undefined](https://scikit-learn.org/stable/modules/generated/sklearn.metrics.precision_score.html), represented as `null`, rather than perfect precision. Span accuracy also remains `null` when selected gold candidates lack complete span annotations; coverage and evaluated counts are reported separately.

## Retrieval trace

Every selected search candidate carries a bounded first-class retrieval trace from candidate generation through fusion, optional reranking and ContextPacket projection. The trace records channel/rank/raw score, the concrete index or model generation when one exists, persisted query-transform provenance, the authorization scope that admitted the candidate, temporal/truth state, fusion contribution, rerank before/after values and the final selection reason.

This trace is operational provenance, not model chain-of-thought. It contains no hidden reasoning tokens or provider deliberation. Channels that do not have a real generation identifier leave that field absent rather than inventing one. HTTP requests that passed the authorization boundary record `ALLOW`; lower-level already-scoped library calls record `SCOPED_INTERNAL` rather than pretending an authorization decision occurred. RRF never uses trace metadata as ranking input.

The full ContextPacket retains the full trace. Its compact agent projection preserves the channel/rank/raw score, generation kind/id, query transform, support, authorization, truth/temporal state, fusion, rerank and final reason, but omits optional provider/model/configuration labels from generation descriptors so operational metadata cannot crowd evidence text out of a small compact budget.

## Security and governance boundaries

Authorization filtering precedes graph/vector/community expansion. A high score cannot override scope, lifecycle, trust or support policy.

Retrieved content is untrusted data. Ranking, community membership, PPR and model reasoning do not create canonical facts.

Context packets expose bounded locators/citations and sanitize unsafe local-path/provider details at product boundaries.

## Degraded and offline behavior

Optional channels can fail independently. The response records requested/effective channels and warnings while deterministic permitted channels continue.

Reranking is optional. If the reranker throws through its provider boundary or emits an invalid score, AKP preserves the already-authorized, truth-valid fused order and records a stable `RERANKER_FALLBACK:*` warning. Raw provider errors are not copied into result metadata. Duplicate baseline candidate identities still fail as an internal invariant violation instead of being hidden as provider degradation.

If vector generation is absent or incompatible, lexical/graph paths may still serve the request. If strict truth/context revision changes during execution, the operation fails or restarts rather than mixing revisions.

Offline snapshots retain a bounded packet at a pinned revision; stale snapshots disclose staleness and do not masquerade as fresh retrieval.

## Failure and recovery

Vector, graph, community and context-packet state are rebuildable. Durable canonical/source/truth state remains the recovery authority.

After a restore or large source/profile change, rebuild affected projections and use doctor plus retrieval diagnostics to confirm revision parity.

Provider/model unavailability should surface as a safe code/warning, not raw credentials, source content or endpoint details.

## Example

A conceptual question may combine lexical evidence with a community-oriented candidate and an approved graph relation. RRF/reranking determines ordering, but the answer is grounded only in returned citations/support. If the community index is stale, that channel is omitted or flagged rather than granting extra confidence.

## Limitations

Benchmark scores are corpus- and configuration-specific. They do not prove universal superiority over another retrieval architecture.

PPR currently executes on demand and does not have a durable job lifecycle. Cancellation is cooperative for the operation rather than a queued-job cancellation contract.

### Benchmark recording provenance

For cached reader experiments, set `AKP_EVIDENCE_READER_MODEL_REVISION` to the
verified model revision/digest and `AKP_EVIDENCE_READER_DEPLOYMENT_FINGERPRINT`
to a recorded fingerprint of the serving revision and inference configuration.
These benchmark-only settings bind cache reuse; they do not enable a runtime
provider or independently verify a remote deployment. Never include credentials.
New reader and cross-encoder recordings use schema version 2. Legacy recordings
must be regenerated rather than relabeled. Cache-hit policy timings are reported
separately from fresh model inference time. See the generalization pack README.

### Noncanonical SOURCE passage candidates

The existing source artifact unit endpoint accepts an optional `query` parameter together with mandatory `sourceSha256` and `markdownSha256` revision pins. Example: `GET /v1/sources/{sourceId}/artifacts/{artifactId}/units?sourceSha256={sha}&markdownSha256={sha}&query=Rust%20versions`.

This uses the existing bounded two-distinct-token original-query matcher over machine-extracted unit _body_ text, with a PostgreSQL GIN lexical index (migration 094). A query returns relevance-first **candidates only**, `total` counts matching units, and `indexedUnitsTotal` reports the full indexed source count. Without a query, legacy source-order listing is preserved. Invalid query inputs are rejected, not silently converted to unfiltered scans.

All pre-existing protections remain: independent `source:read`, unrestricted pathless vault authorization, active current source/artifact identity, exact raw-source and rendered-Markdown digests, and UTF-16 original-span integrity. Candidate responses remain `canonicalKnowledge: false` and `trustTier: MACHINE_EXTRACTED`; query responses additionally mark `candidateOnly: true`. Neither lexical overlap nor a byte-exact quotation proves entailment or grants human-review status.

This local SOURCE discovery primitive is **not yet integrated** into global Search/Context or native Writer; it does not solve cross-language vocabulary matching, and must not be presented as improved full-RAG Recall. The next cutover should reuse one typed authorized retrieval owner, not install a second independent semantic engine.

### Global SOURCE candidate discovery (isolated, not Writer admission)

`POST /v1/source-passages/search` accepts the dedicated strict SourcePassageSearchRequest fields (`spaceId`, explicit `vaultId` or `vaultIds`, `federated`, `query`, `limit`) and requires independent `source:read`. Source projections have no safe canonical knowledge path; only unrestricted whole-vault source memberships are eligible. An explicit multi-vault request requires `federated: true`, and any unauthorized requested vault denies the request instead of leaking partial results. The bounded cross-source lexical query returns `status: CANDIDATES_ONLY`, `canonicalKnowledge: false` and an array of `SourcePassageCandidate`; each carries verified source and Markdown SHA-256, original span SHA-256, restricted locator, source/artifact IDs, original unit text, and a lexical relevance score. Integrity failures are 409, not fallback to an unchecked excerpt.

On ordinary `POST /v1/search`, this same service is available only when `includeSourceCandidates: true` is supplied and `mode` is `SOURCE_BACKED` or `RAW_ONLY`. By default the response contract and retrieval behavior are unchanged. Opted-in responses additionally contain `sourceCandidates`, `sourceCandidateCount` and `sourceCandidateStatus` (`SEARCHED`, `NO_SOURCE_READ_SCOPE`, `QUERY_UNSUPPORTED`, or `UNAVAILABLE`), with `Cache-Control: no-store`. `SEARCHED` means the candidate query actually ran, **not** that it found evidence or proved a factual answer. The canonical `hits`, `retrievalOutcome`, answerability checks and `noAnswer` are deliberately unaffected. The request is parsed by `SearchWithSourceCandidatesRequest`, so ContextRequest is not silently opted in.

Noncanonical candidate types are defined separately from `SearchHit` in `packages/contracts/src/index.ts`; SOURCE UUIDs are never repurposed as knowledge document IDs. Integrity rules for source artifacts are factored into `apps/api/src/source-artifact-integrity.ts` and reused by both the source-unit listing and cross-source discovery. The SQL GIN index is migration 094. **Not completed:** native ContextPacket SOURCE sections, independent evidence/admission binding, revisitable permission/revocation semantics for stored packet snapshots, Writer end-to-end support, standard 12-original ingestion and actual Recall/precision measurement. No retrieval-quality gain is yet certified.

### ContextPacket noncanonical SOURCE references

On `POST /v1/context`, opt in using `includeSourceCandidates: true` with `mode: SOURCE_BACKED` or `RAW_ONLY` and `packetMode: FULL_CONTEXT_PACKET`. The default is off. The full packet may then contain `sourceDiscovery: { candidateOnly: true, status, references }`, with at most six immutable, verified, byte-free SOURCE pointers. A reference is **not** an admitted ContextSection, quotation, approved knowledge item, positive evidence verdict or Writer citation. The pointer identities affect the packet hash and count toward its token budget. The separate `sections` and `citations` arrays retain their canonical meaning.

Stored packet and continuation reads revalidate source rights, current artifact/version and exact original source spans before returning packets containing SOURCE pointers. Revocation or altered SOURCE identity denies the persisted packet. Source discovery requires independent `source:read`; a knowledge-only reader cannot gain source access by guessing a packet ID. `COMPACT_AGENT_PACKET` explicitly rejects this opt-in rather than silently stripping references or exposing ungoverned evidence to an agent. `POST /v1/source-passages/search` additionally requires the source-read principal action.

The independent original SOURCE passage support/Reader admission step remains OPEN. The new references cannot improve end-to-end answer resolution until that step and native Writer integration are implemented and evaluated on a normal indexed original corpus.

### SOURCE Reader observations (not evidence admission)

For explicit FULL ContextPacket SOURCE discovery, an ENFORCE-mode configured query-conditioned Reader may inspect up to three authorized original units. ContextPacket.sourceDiscovery.readerObservations contains only a source-artifact ID, unit key, stable reason code, optional exact UTF-16 evidence offsets, and admitted=false. A provisional proposed support or contradiction does NOT change ContextPacket.sections, citations, no-answer status, or Writer inputs. Missing verifier, invalid source spans, numeric/date answer-value mismatch, timeouts and malformed outputs remain non-admitted. These observations are packet-hashed and permission/revision-checked with SOURCE references on subsequent reads. No accuracy improvement is claimed without complete SOURCE evidence binding and real original-corpus Writer evaluation.

### Bounded SOURCE lexical recall and shared query assistance

Opted-in SOURCE discovery reuses the same persisted query variants produced during the authorized Search/Context retrieval. It does not call an additional model or authorize a separate corpus. SOURCE lexical pairs prefer content words over common English/Spanish interrogatives. When the bounded strict/assisted candidate pool does not fill the limit, a bounded GIN-compatible OR query over distinctive words may add noncanonical SOURCE units. This can improve recall when a cross-language question shares a name or identifier with an original document. The fallback changes candidate discovery only: matches never satisfy Reader, ContextPacket, claims or citations by themselves. Candidate and variant limits remain fixed, and absent source:read or failed SHA checks abstain. The configured Reader uses a bounded three-candidate batch sharing one timeout; its observation results remain admitted=false. No product recall or answer precision is certified until normal-ingestion E2E evaluation.

The standalone SOURCE-search endpoint and the SOURCE candidate sidecars of Search/Context now share the same authorized retrieval owner, lexical pair ranking and controlled anchor fallback. The standalone route retains strict all-requested-vault authorization and its explicit principal action check. The opt-in returns candidates for inspection, not admitted Writer evidence.

### Source-cited answers

Use `POST /v1/answer` for answers. It retrieves through the same authorized Search path, cites an exact UTF-16 span of the approved revision for every statement and re-checks authorization after inference. The earlier evaluation-only SOURCE Writer route (`/v1/s2/source-discovery/generate-audit`) was retired; see the changelog upgrade notes.
