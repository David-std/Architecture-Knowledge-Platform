# Retrieval and Context Engineering Guide

## What this feature is

AKP retrieval finds the passages that answer a question inside the knowledge a caller is allowed to read, and returns them as ranked search hits, as a bounded `ContextPacket` for an agent, or as a cited answer. It runs several independent candidate channels, validates every candidate against authorization, lifecycle, temporal validity and support before ranking, and fuses what remains.

```text
principal + authorized scopes                                  (API)
            │
            ▼
temporal / profile / revision constraints
            │
            ▼
words read: slips corrected, every form of each word
            │
            ▼
query router: shape and intent ── optional translated variants
            │
            ▼
candidate channels                                             (@akp/retrieval-engine)
  exact · lexical                                              default
  vector (local E5)                                            optional
  entity graph                                                 beta, off
  typed document graph                                         impact analysis only
  code (with a project) · raw source · context pack            default when applicable
  visual page                                                  on in the example, needs the encoder
            │
            ▼
support / truth / freshness validation
            │
            ▼
weighted RRF fusion + document length prior                    default
            │
            ▼
optional rerank · optional Evidence Reader admission
            │
            ▼
bounded, evidence-aware ContextPacket or cited answer
            │
            ▼
final revision-set verification                                (API)
```

Citations, revision metadata, gaps, conflicts and degradation warnings travel with every result, so a caller can tell evidence apart from a ranking signal. Similarity and ranking answer relevance questions; they never override authorization, lifecycle, temporal validity or support.

What is on by default and what each option is measured to do is listed in the [product status](../status.md#retrieval-and-answers).

## When to use it

- `POST /v1/search` — ranked passages and documents for a question, with their channel traces.
- `POST /v1/search/suggestions` — how a question being written may go on, and the documents whose name it says, from what the caller may read.
- `POST /v1/context` or the MCP `akp_context` façade — a bounded packet that combines evidence, policy context, conflicts, required actions and continuation handles, for an agent starting or resuming a task.
- `POST /v1/answer` (MCP `akp_answer`, "Preguntar" in the console) — a written answer in which every statement cites an exact span of an approved revision.
- Temporal, code and impact actions when the question has those semantics, rather than a broad conceptual query.
- "Probar antes de guardar" on a knowledge base's settings page, to compare changed settings side by side with the saved ones before saving them.

## Configuration

### Knowledge base settings

Each knowledge base has its own retrieval settings, edited on its settings page in the console (with saved profiles and a side-by-side test) or through the API. Unset values keep the deployment defaults.

| Setting                      | Default             | Effect                                                                                                                                            |
| ---------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hybrid.fusion`              | `WEIGHTED_RRF`      | Fuses channels by reciprocal rank, each multiplied by its weight; `RRF` ignores weights.                                                          |
| `hybrid.weights`             | deployment weights  | Relative weight of the exact, lexical and vector channels; raising `lexical` against `vector` favours exact words over meaning.                   |
| `hybrid.adaptiveAlpha`       | off                 | Moves the exact and lexical weights against the vector weight per question, from its form alone (identifiers, quoted phrases, numbers).           |
| `hybrid.documentLengthPrior` | 0.2                 | Lowers documents split into many more units than the other candidates; 0 turns it off.                                                            |
| `hybrid.entityGraph`         | off (beta)          | Adds the entity graph channel as its own fused list; needs a `RELATION_EXTRACTOR` model in the space.                                             |
| `embedding`                  | deployment provider | The embedding model of the knowledge base; changing it builds a new vector index beside the current one and switches when it is complete.         |
| `rerank`                     | off                 | BGE cross-encoder rerank of the first 30 candidates (100 at most).                                                                                |
| `queryTransform`             | deployment mode     | `OFF`, `ALWAYS` or `ON_WEAK_RETRIEVAL` use of the deployment's query transformer.                                                                 |
| `answer`                     | deployment values   | Passages and documents the Writer receives, the minimum trust of cited sources, and whether flagged sources are cited with a warning or excluded. |
| `agents`                     | no floor            | A minimum trust and flagged-source rule the server enforces on agent principals; an agent may ask for stricter content, never looser.             |
| `reader`                     | ranking off         | Whether Evidence Reader verdicts reorder candidates, and how many passages the Reader reads per question.                                         |
| `overview.enabled`           | off (beta)          | Overview answers from entity themes; needs the entity graph and a `COMMUNITY_SUMMARY` model.                                                      |

### Words with slips, accents and other forms

A question is searched as it is meant ([ADR 0011](../adr/0011-words-roots-and-slips-in-search.md)):

- **Accents and capitals** make no difference.
- **Forms of a word.** "contratos" finds "contrato" and "contratado", and not "contraste": the words of the base that share its root are looked for, in Spanish and English.
- **Mistakes.** A word that is in no document the caller may read, and in no dictionary of Spanish or English, is taken for the likeliest one: by how common its mistakes are, how much it is used, and the rest of the question. There is no fixed number of mistakes. "doamien dirven" searches "domain driven". A question in a language that no document is in is corrected in its own. What is not clearly the likeliest is only offered, and a real word is never changed.
- **What nobody understood.** A space may choose a "Search corrector" in Models: a chat model is then asked about the searches where some word is still in no document and in no dictionary, and fills only that word, with one that exists and looks like what was written. It has four seconds, and without it the search goes on. AKP comes without one, which is what is recommended (ADR 0011).
- **What is left as it is.** A phrase between quotes, an identifier, code, and anything with a figure. With `exactWords: true` everything is.

Search, Context and Answer return `understood`, with the question as it was asked and as it was searched, each word that was corrected, and other questions it could have been. The console says it above the results, with a link to search exactly what was written.

### Vector channel

A question can carry the same question in other words, `alsoAs` in Search, Context and Answer: an assistant always adds it in the other language of the documents. A space without assistants can choose a "Question translator" in Models, which does the same. Both only widen what is looked for; admission still judges the original question.

Every hit has a `rank`, its place among all the results. Admission says which ones the check could confirm (`hits`) and leaves the others in `exploratoryHits`, but a better match keeps its place when it is not confirmed: the console, BRIEF responses and Answer read both lists in that order. Text that a reader gave line by line (scans, slides) is indexed as passages of one page of up to 1,024 characters, and a page that only resembles the question votes half of what a passage does.

A document whose text may not say what its original shows has `look_at_original` in its record (`PICTURE`, `NO_TEXT` or `READ_WITH_DOUBTS`), and each hit repeats it as `lookAtOriginal` so that an agent opens the page itself. Ingestion sets it from how the text was read; the model that describes a picture (the "Image reader" task) decides it for that picture and says why in `look_at_original_why`; a reviewer can change both.

`AKP_VECTOR_ENABLED=true` turns on the local multilingual E5 vector channel. Embedding generations are versioned; a query uses the compatible active generation or reports the channel as degraded.

`AKP_EMBEDDING_PASSAGE_CONTEXT` selects what text is embedded for each passage:

- `body-v1` (default) — the passage itself.
- `title-heading-v1` — the passage prefixed with the document title (first 160 code points) and the nearest heading context (last 320 code points).
- `document-context-v1` — for documents extracted from raw files, whose passages often lack a heading that names what they are about. Each passage is prefixed with up to four lines (`Document:`, `About:` with the document's first paragraph, `Location:` with the page, slide or sheet, and `Section:`), each omitted when empty. No model writes these lines; `akp_embedding_unit_input_text` computes the same text in PostgreSQL, so editing a document's first paragraph re-embeds all its passages.

A recipe other than the default creates a different generation; rebuild projections and compare with `pnpm benchmark:embedding-context` before activating it. The lexical channel is unchanged by these recipes. Vector queries apply the authorized and truth-valid filters and leave the physical index path to the PostgreSQL planner.

### The model of meaning of a base

The settings of a base ("Por significado", `embedding` in its retrieval settings) say which model makes its vectors. Two come with AKP and need no service: multilingual E5 small, light, and BGE-M3, which finds more ([measures](../quality.md#reordering-with-a-larger-model)) and takes much longer to prepare a base without a graphics card. A model of Ollama can be chosen instead. The new index is built beside the one in use.

`AKP_EMBEDDING_PROVIDER` is the one of the bases that choose none: `local-multilingual-e5` or `local-bge-m3`. Each is downloaded the first time it is used (235 MB and 570 MB).

### Hosted models for the search of a base

Where the space lets its texts leave (`EXTERNAL_ALLOWED`), a base can give two parts of its search to a service, with a key of its own: the model of meaning ("Por significado", `embedding` with `OPENAI_COMPATIBLE`) and the one that puts the first results in order ("Orden", `rerank.service`). Nothing is given to a service unless somebody chooses it.

| Service       | Meaning                                                   | Order                                     |
| ------------- | --------------------------------------------------------- | ----------------------------------------- |
| Voyage        | `voyage-4-large`, `voyage-4`, `voyage-4-lite`             | `rerank-3`, `rerank-3-lite`               |
| Cohere        | —                                                         | `rerank-v5.0-pro`, `rerank-v5.0-fast`     |
| OpenAI        | `text-embedding-3-large`, `text-embedding-3-small`        | —                                         |
| Google Gemini | `gemini-embedding-2`, `gemini-embedding-001`              | —                                         |
| Jina          | `jina-embeddings-v5-text-small`                           | `jina-reranker-v3.5`                      |
| Mistral       | `mistral-embed`                                           | —                                         |
| OpenRouter    | `mongodb/voyage-4-large`, `openai/text-embedding-3-large` | `cohere/rerank-5-pro`, `mongodb/rerank-3` |

Another model of the same service can be written by its name. None of them has been measured with AKP yet: compare with questions of your own before leaving the ones that run here. The order is the one the service gives, by its scores alone.

- **The key** is tried with a couple of words, kept encrypted (`AKP_CREDENTIALS_KEY`) and sent only to the address it was given for: those services, or one that the deployment lists in `AKP_EVIDENCE_READER_ALLOWED_ENDPOINTS` (set it for the API and for the worker). One key does for both parts of the same service. It is forgotten when neither the settings nor the index in use need it.
- **What does not leave.** A passage with evidence from a source that only allows processing here, or no paid model, is never sent: it has no vector, is found by its words and keeps its place in the order. The settings say how many there are (`keptHere`). A search in the past (`asOf`) does not send the old text of the documents either, and goes by words.
- **The index.** Another model makes another index beside the one in use, and a question is always turned into numbers by the model that made the index it is looked up in. Vectors have 1,024 numbers where the service lets one choose, and at most 2,000.
- **The limit.** Each request counts in the monthly limit of paid calls: up to 64 passages when a base is indexed, one or more for each question and one to put its results in order. At the limit, or when a service fails, the search goes on without that part and says so (`VECTOR_PROVIDER_UNAVAILABLE`, `RERANKER_FALLBACK`), and "Salud" and "Modelos" say why.

An allowed address of your own puts results in order at `<address>/rerank`. `rerank.service.format` says how it names its fields: `COMMON` (Cohere, Jina, OpenRouter, vLLM, llama.cpp), `VOYAGE` or `TEI` (Text Embeddings Inference).

### Cross-lingual query translation

When a question is in Spanish or English and the documents are in the other, `AKP_QUERY_TRANSFORM_PROVIDER=local-translation` says it in theirs with a small model that runs in the API ([OPUS-MT](https://github.com/Helsinki-NLP/Opus-MT), about 110 MB for each way, downloaded the first time). The languages are told by the dictionaries of both, those of the documents from the words of the index: nothing is translated when the question is already in one of theirs. It takes about half a second on a laptop, and a search that waits more than five goes on without it. `.env.example` and the team node have it on.

Of the ways of asking, each has a say as large as the part of it that is in the languages of the documents: the original in another language is still searched, for its names and its meaning, without taking the places of the translation.

For other languages, the optional `openai-compatible-translation` transform asks an OpenAI-compatible chat endpoint for one faithful translation of the query into each corpus language. Each translation is an extra lexical and vector variant, merged by its place within its query. The original query always runs first, every variant is recorded in the query trace, and admission still judges candidates against the original query; a translation never grants support.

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

`AKP_QUERY_TRANSFORM_MODE` decides when Search uses the transformer. `always` (the default) transforms every query. `on-weak-retrieval` runs the original query alone first and transforms only when it admits no evidence; the response then carries `correctiveRetrieval` and a `CORRECTIVE_RETRIEVAL_APPLIED` warning. Answer inherits Search's behaviour; Context transforms every query when a transformer is configured. An unknown language, an empty or oversized variant or a copy of the original is dropped; an error or timeout skips translation with `QUERY_TRANSFORM_SKIPPED` and retrieval continues.

`AKP_QUERY_TRANSFORM_ENABLED=true` without a provider selects the deterministic decomposer. The endpoint receives the query text, so a hosted endpoint is appropriate only where sending queries to that provider is acceptable.

### Reordering with a larger model

In whole books AKP finds the right passage almost always, and may place it low. `AKP_BGE_RERANK_ENABLED=true` has a larger multilingual model (BGE reranker v2 m3, 570 MB, downloaded the first time) read the first 30 passages with the question and put them in order, together with the place where each was found. Each passage is read once, with the question in its own language when there is a translation. What was asked for by its name keeps its place, and nothing is confirmed by it.

It costs about three seconds in each search on a laptop processor. `.env.example` and the team node have it on, and each knowledge base can turn it on or off and say how many passages are read (`rerank`). [What it adds](../quality.md#what-each-option-adds) was measured before choosing those numbers. If it fails, the order found stands and the search says so (`RERANKER_FALLBACK:*`).

### Evidence admission and the Evidence Reader

Admission decides whether a retrieved passage answers the question and can be returned as `SUPPORTED` evidence rather than an exploratory candidate. It is separate from ranking: a reranker may order candidates, but only admission returns a unit as supported evidence.

The default admission is deterministic: structural guards (authorization, lifecycle and truth state, visible source spans, selected table cells, requested years, numbers and units, exact identifiers) plus passage-level support rules. An operator can add a model-based Evidence Reader:

```dotenv
AKP_EVIDENCE_VERIFIER_PROVIDER=cross-encoder-reader
# SHADOW records verdicts beside the default; ENFORCE admits what the Reader
# supports; LAYERED makes the layered pipeline the only admission authority.
AKP_EVIDENCE_VERIFIER_MODE=LAYERED
AKP_EVIDENCE_READER_BASE_URL=http://127.0.0.1:11434
AKP_EVIDENCE_READER_MODEL=qwen2.5:7b-instruct
# Optional
AKP_EVIDENCE_READER_SHORTLIST=4
AKP_EVIDENCE_VERIFIER_MAX_CANDIDATES=16
AKP_EVIDENCE_ADMISSION_TIMEOUT_MS=25000
AKP_EVIDENCE_READER_API_KEY=
AKP_EVIDENCE_READER_JSON_RESPONSE_FORMAT=true
```

The cross-encoder shortlists candidates and the Reader, a language model behind an OpenAI-compatible endpoint, judges each shortlisted passage: does the passage itself state the requested information, and which exact text says so? A verdict counts only when its quote is verbatim body text, which is mapped back to exact source characters or a table row; a paraphrased or invented quote leaves the candidate exploratory. Passages are sent as delimited data with an instruction to ignore instructions inside them.

Under `LAYERED`, the structural guard keeps its hard rules and only an `ANSWERS` verdict with an exact visible span admits; deterministic passage rules are computed as diagnostics but never admit. A Reader timeout, error or malformed batch admits nothing, records `VERIFIER_ERROR` and adds `EVIDENCE_VERIFIER_DEGRADED:VERIFIER_ERROR`; it never falls back to another authority. A local 7B Reader admits more correct passages than the default but is too slow for interactive use, so the Reader is off by default.

`AKP_EVIDENCE_READER_MAX_OUTPUT_TOKENS` (16–16,384, default 256) and `AKP_EVIDENCE_READER_REASONING_EFFORT` (`none` to `high`, omitted by default) change the request; measure latency and quote behaviour on the same candidate pools before changing them.

#### Reading the first passages

`AKP_PASSAGE_READER_ENABLED=true` makes Search and Context read the ten best placed passages with the question, using mDeBERTa v3, a multilingual question-answering model that runs in the API process (1.1 GB, downloaded once to the model cache; some 2 GB of memory while it is loaded). For each passage the model says how much its best answer beats "it is not here". That has two uses:

- **Order.** A passage's place combines where it was found and by how much it answers: about 20 points of margin are worth the first place against the third. Where nothing answers, as for a few loose words, the order found stands. What was asked for by its identifier, title or path keeps its place.
- **Confirmation.** The reading takes back a confirmation of the support rules when no answer is read in the passage, or when nobody read it. With `AKP_PASSAGE_READER_CONFIRMS=true`, set in `.env.example` and in the team node, it also confirms the passage where it reads the answer. It never does against a figure, a date, an identifier or a table header that the question states, nor for a yes or no, which it cannot read. With `false`, only the rules confirm; nothing else changes, and it can be switched at any time.

Only the stretch of each passage with most of the question's words is read (450 characters), and `alsoAs` helps to choose it. A longer one was measured and did not help this model. An Evidence Reader gets the whole passage. If the model fails or takes more than 15 seconds, the search answers as it would without it and adds `PASSAGE_READER_UNAVAILABLE`. It does not run when an Evidence Reader decides admission. Reading adds about two seconds to a search on a laptop processor ([results](../quality.md)).

#### Reader-informed ranking and per-space Reader

With ranking on, Reader verdicts also reorder the candidates: `PROMOTE_CONFIRMED` moves confirmed passages ahead of the others, and `PROMOTE_AND_DEMOTE` also moves passages judged not to answer behind the unjudged ones. Fused order is kept within each group, no extra model call is made, and a Reader error keeps the fused order with `READER_RANKING_DEGRADED:VERIFIER_ERROR`. It applies only where the Reader has admission authority (`LAYERED` or `ENFORCE`).

If you turn it on, use `PROMOTE_CONFIRMED` with a strong Reader and let it read up to ten passages (`AKP_EVIDENCE_READER_SHORTLIST=10`, with `AKP_EVIDENCE_READER_ADAPTIVE_MAX_CANDIDATES` at least as high). `PROMOTE_AND_DEMOTE` pushed correct passages out of the results with a local 7B Reader. It stays off by default: every passage read costs model calls, and a hosted Reader receives the passages.

```dotenv
# Deployment default; a knowledge base's reader.rankingMode overrides it.
AKP_EVIDENCE_READER_RANKING_MODE=OFF
# Hosted chat-completions endpoints a space may choose for its Reader (https, exact match).
AKP_EVIDENCE_READER_ALLOWED_ENDPOINTS=
```

Under `LAYERED`, a space can choose its own Reader with the `EVIDENCE_READER` model role: a loopback Ollama model pinned by digest, or an `OPENAI_COMPATIBLE` endpoint listed in `AKP_EVIDENCE_READER_ALLOWED_ENDPOINTS` with the name of an `AKP_*_API_KEY` variable. A Reader that is not on this machine never receives a passage whose space or source requires local processing (`LOCAL_ONLY`, `ORG_APPROVED`) or forbids paid providers (`NO_PAID`); such candidates stay exploratory with `STRUCTURAL_READER_RESIDENCY_WITHHELD`. A chosen Reader that cannot run admits nothing (`STRUCTURAL_READER_UNAVAILABLE`).

### Hosted providers and data terms

Any model role (Evidence Reader, answer Writer, source screening, classification, query translation, vision, transcription) can point at a hosted provider. A hosted endpoint receives the passages and questions it is given, so use one only where sending that content is acceptable. Plan terms decide what the provider may do with it: some unpaid tiers allow the provider to use submitted content to improve its products and let people review it. AKP cannot tell the tier from the endpoint, so configure hosted keys only from a plan whose terms exclude training on customer content, and keep spaces that hold private sources on `LOCAL_ONLY` residency otherwise.

### Entity relations, the entity graph and overview answers (beta)

A space can assign a model to the `RELATION_EXTRACTOR` role (Administración → Modelos). During compilation the model lists the relations each source states between the things it names, using a small domain-neutral set of relation types. A relation is kept only when both ends occur verbatim in the first 12,000 characters of the source; the model never names a document. The relations go into the review draft as `entity_relations` frontmatter (`"subject | relation | object"`), with concepts in `entity_concepts` and verbatim definitions in `entity_definitions`, so a reviewer can remove wrong ones before approval. A hosted model is not used when the source, space or organization requires local processing.

After approval the index builds the entity graph: `ENTITY` and `CONCEPT` nodes, fact edges with provenance, and mentions of each node in passages. Two managed documents also get a `related_to` edge when they name the same entity or state the same relation to the same object; a bare shared value such as "20%" does not link them, and a name found in more than eight documents is ignored.

With `hybrid.entityGraph` on, the entity graph channel links the question to entity and concept nodes by name and ranks passages by Personalized PageRank from them and from the entities of the first passages found. Read-only node navigation is available through the API and MCP. A definition is shown only when it is located in a source passage and is cited through that passage.

With `overview.enabled` on, the worker groups entities into themes after each entity graph build and the space's `COMMUNITY_SUMMARY` model writes a short report per theme, each statement naming the passages that support it. An answer with `mode: OVERVIEW` ("Panorama general" in Preguntar) composes the answer from the relevant themes through the ordinary Writer; citations are always the original passages. When it cannot answer it returns `OVERVIEW_UNAVAILABLE` and offers the ordinary mode. Themes are listed with `GET /v1/vaults/{vaultId}/themes` and MCP `akp_list_themes`.

### Images and visual pages

OCR recovers text printed in an image, not what the image shows. With `AKP_VISION_ENDPOINT` and `AKP_VISION_MODEL` (an OpenAI-compatible endpoint that accepts images), each image and OCR-routed page also receives a generated description, bounded by `AKP_VISION_MAX_IMAGES` (default 20 per document) and `AKP_VISION_TIMEOUT_SECONDS` (default 120). The description is a figure item marked `derivation=generated-description` and rendered as `> Generated image description:`, so a reviewer sees model output apart from source text. `AKP_VISION_MODE` defaults to `remote`, which requires HTTPS on a non-loopback host and is never used for a `LOCAL_ONLY` or `NO_PAID` request. A failed description adds `VISION_DESCRIPTION_FAILED` and keeps the OCR result. `AKP_VISION_REASONING_EFFORT` is sent as `reasoning_effort` when set.

A generated description can still get a figure wrong. An agent that can see images checks the original with `akp_view_source_page` (MCP), which returns one page of the original as a PNG of at most 2000 pixels through `GET /v1/sources/{id}/pages/{page}/image`, with the same `source:read` access as the original.

The visual page channel ([ADR 0008](../adr/0008-visual-page-retrieval-channel.md)) finds a page by what it shows. With the extractor's `visual` extra, `AKP_VISUAL_PROVIDER=siglip` and `AKP_VISUAL_ENABLED=true` on the worker and API, as in the example settings, it embeds with a SigLIP-family encoder (`AKP_VISUAL_MODEL`, pinned by `AKP_VISUAL_MODEL_REVISION`) the image sources, the pages of a PDF that have something drawn, each drawing cut out, and the pages that could not be read well. Search embeds the question with the same model's text tower. Up to three pages that look like it clearly more than a plain page of words does (`AKP_VISUAL_MATCH_MARGIN`, 0.065) take turns with the passages, as hits on the extracted document marked `VISUAL_PAGE_MATCH:<source>:<page>`. The channel is skipped for as-of requests and reports `VISUAL_CHANNEL_UNAVAILABLE` when the encoder fails.

### How well each page was read

Every page read by recognition ends as read, doubtful, unreadable, a picture or blank ([ADR 0010](../adr/0010-reading-pages-one-by-one.md)). The model of the "Image reader" task (a service, a local model or an assistant, which takes it as a task with the page as an image) compares the doubtful, unreadable and drawn pages with what was read and writes them again when it was wrong, beside what was read. The proposal waits for those answers, and a person reviews both. The record of the document keeps the pages where the image still says more than the text:

```yaml
look_at_pages: { "READ_WITH_DOUBTS": [7], "PICTURE": [12, 13] }
```

A hit on one of those pages carries `lookAtOriginal`, and an agent that can see opens it with `akp_view_source_page`.

## How documents become retrievable

The Markdown parser keeps document and multi-block section containers for parent context. Long prose, list and code blocks are split into bounded fragments whose source stays available through the parent unit. A character budget does not establish that a passage fits a model's token window; measure the real tokenizer input when that matters.

Tables produce a table parent, row units and cell records with one-based coordinates; rows are retrieved, and headers travel as context. A row or header can rank a table but cannot donate answer text from another cell. Table and figure captions are kept in reading order with their page or table locator. Citation spans are exact UTF-16 offsets into the bound source Markdown.

Fusion keeps each document and unit pair as its own identity: retrieving the right document does not substitute for retrieving the unit that contains the answer.

### Document editions and supersession

Editions of one document, such as "Travel policy (version 1)" and `travel-policy-v2.docx`, are recognised during compilation from the title: the family is the title without version, date and year markers, and editions are ordered by version number, else by date. Compilation only proposes the relation: the draft gains `supersedes` or `superseded_by`, with a review reason, and the reviewer can remove it before approval.

Lifecycle is derived from canonical Markdown. After publication, a document targeted by a live `supersedes` relation becomes `SUPERSEDED` with its units, and retrieval excludes it; removing the relation in a later publication returns it to `ACTIVE`.

## Normal workflow

1. Resolve the caller's authorized vault and path scope.
2. Plan the query from its intent and the available capabilities.
3. Run the enabled candidate channels independently.
4. Filter by lifecycle, trust, authorization, freshness and temporal support.
5. Fuse, and optionally rerank, the bounded candidates.
6. Admit evidence and assemble a packet or answer with citations, conflicts, gaps, actions and revision metadata.
7. Revalidate the captured revision when strict consistency is required.

Query transformations and reasoning plans are validated before execution and cannot introduce arbitrary SQL, Cypher, shell or file operations. Document relations are traversed only for questions planned as impact analysis. Graph traversal is bounded by hops, fanout, candidates and time; the entity graph walk by hops, entities, facts and mentions. Context packets enforce token budgets, offer compact and full modes, and continue through handles instead of loading the whole vault.

### Cited answers

`POST /v1/answer` retrieves through the same authorized Search path, cites an exact UTF-16 span of the approved revision for every statement, and re-checks authorization after inference. When reviewed and unreviewed cited sources are recorded as contradicting each other, the application appends a fixed disclosure sentence and returns `sourceConflicts`. The Writer is a model role: a local Ollama model or a hosted provider whose key is named by variable.

### Retrieval trace and diagnostics

Every selected candidate carries a bounded retrieval trace: channel, rank and raw score, the index or model generation, query-transform provenance, the authorization scope that admitted it, temporal and truth state, fusion contribution, rerank values and the final selection reason. The trace is operational provenance, not model reasoning, and RRF never uses it as ranking input. The compact agent packet keeps the trace but drops optional provider and configuration labels so metadata cannot crowd out evidence.

For evaluation, `queryKnowledge` exposes an out-of-band diagnostic sink with unit identities, ranks and scores at each stage (no query or passage text), and `diagnoseEvidencePipeline` compares those observations with gold labels to say at which stage an answer was lost. `pnpm audit:retrieval-unitization` reports aggregate unit types, table coordinates and character budgets for one knowledge base (`DATABASE_URL`, `AKP_AUDIT_SPACE_ID`, `AKP_AUDIT_VAULT_ID`).

### Source passage candidates

Machine-extracted passages of original sources can be searched without being approved knowledge. `GET /v1/sources/{sourceId}/artifacts/{artifactId}/units` with `query` and both revision pins, and `POST /v1/source-passages/search` across vaults, return lexical candidates marked `canonicalKnowledge: false` and `trustTier: MACHINE_EXTRACTED`. Both need `source:read`; a multi-vault request needs `federated: true` and fails if any requested vault is not authorized. Search and Context can attach the same candidates with `includeSourceCandidates: true` in `SOURCE_BACKED` or `RAW_ONLY` mode; they never change `hits`, sections, citations or the answer, and a stored packet with source references is revalidated on every read.

## Security and governance boundaries

Authorization filtering precedes graph and vector expansion. A high score cannot override scope, lifecycle, trust or support policy.

Retrieved content is untrusted data. Ranking, theme membership and model output do not create canonical facts, and a passage's instructions are never followed. Agent principals can be held to a minimum trust and to excluding flagged sources by the knowledge base's `agents` setting, which the server enforces.

Context packets expose bounded locators and citations and remove local paths and provider details at product boundaries.

## Degraded and offline behavior

Optional channels fail independently. The response records requested and effective channels with warnings while the permitted deterministic channels continue.

If the reranker fails or returns an invalid score, AKP keeps the authorized, truth-valid fused order and records `RERANKER_FALLBACK:*`. If the vector generation is absent or incompatible, lexical and graph channels still serve the request. If the truth or context revision changes during execution, the operation fails or restarts instead of mixing revisions.

Offline snapshots keep a bounded packet at a pinned revision and disclose that it is stale instead of presenting it as fresh retrieval.

## Failure and recovery

Vector, graph, theme and context-packet state are rebuildable. Canonical, source and truth state is the recovery authority.

After a restore or a large source or profile change, rebuild the affected projections and use `pnpm akp-operator doctor` and the retrieval diagnostics to confirm revision parity.

An unavailable provider or model surfaces as a safe code or warning, never as credentials, source content or endpoint details.

## Example

A conceptual question combines lexical evidence, semantic matches and, where the knowledge base turned it on, passages reached through the entity graph. Fusion orders them, but the answer is grounded only in admitted citations. If the entity graph is stale, that channel is left out with a warning instead of adding confidence.

## Limitations

- Retrieval measurements are specific to their corpus and configuration; the public evaluation sets are small and do not prove superiority over another retrieval architecture ([quality](../quality.md)).
- The entity graph is beta: it helps questions that chain several documents modestly and is not measured on ordinary lookups, in Spanish or for answer correctness. Overview answers decline to answer too often to recommend.
- The Evidence Reader on a local 7B model is too slow for interactive use; the latency and cost of a hosted service have not been measured.
- The entity graph walk runs on demand inside one retrieval; it has no background job.
- Slips are corrected in words of Spanish and English letters, from four letters on. A slip that makes another real word is searched as that word.
- Source passage candidates are lexical and do not bridge languages on their own; they are not admitted evidence.
