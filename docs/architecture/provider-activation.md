# Provider activation and deployment usage

This page describes how AKP records which optional providers a deployment actually uses, and keeps the record for this repository's default configuration. It answers two questions from the S4 stage of the [execution specification](core-redesign-execution-spec.md): how often each provider is selected, fails or falls back at runtime (S4.1), and which providers a deployment explicitly configures and uses (S4.2).

## Runtime activation counters

`@akp/observability` keeps one counter per provider class, provider and outcome (`packages/observability/src/provider-activation.ts`). The outcomes are:

- `SELECTED`: the provider was invoked for one request, retrieval pass or job.
- `FAILED`: the call threw, timed out or reported an error.
- `FALLBACK`: the request continued without the provider's result (base retrieval, the original query, the deterministic extractor, the next model route).

A counter holds only the class, a provider label and the outcome. A label must be a short configuration name (`[a-z0-9][a-z0-9._-]{0,63}`); anything else, such as a model path, URL, file name, query text, key or identity, is stored as `unlisted`. The number of series is capped at 256 per process. Each increment is also emitted as the OpenTelemetry counter `akp.provider.activation` when an exporter is configured.

| Class             | Where it is counted                                                                                                                                 | Provider labels                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `extraction`      | Worker, from each extractor response's routing decision (`apps/worker/src/extraction-activation.ts`)                                                | `deterministic-baseline`, `docling`, `tesseract-ocr`, `openai-compatible-transcription`, `extractor` |
| `ocr`             | Worker: `SELECTED` when an OCR adapter served the document, `FALLBACK` when OCR was required and another adapter served it                          | adapter name                                                                                         |
| `nli-qa`          | API, per assessed candidate pool when an NLI/QA evidence verifier is configured; `FAILED` when any verification errored                             | `local-multilingual-qa`, `contextual-cross-encoder`                                                  |
| `reader`          | API, as `nli-qa` for the evidence Reader                                                                                                            | `openai-compatible-reader`                                                                           |
| `translation`     | API, per retrieval pass that runs the translation query transformer; `FAILED` and `FALLBACK` when it errors and the original query is used          | `openai-compatible-translation`                                                                      |
| `query-transform` | API, as `translation` for the other query transformers                                                                                              | transformer name                                                                                     |
| `reranker`        | API, per retrieval pass that runs the bounded cross-encoder; `FAILED` and `FALLBACK` when it errors and fused order is kept                         | `local-bge-reranker-v2-m3-relevance`                                                                 |
| `graph`           | API, per retrieval pass that runs the graph channel                                                                                                 | `graph`                                                                                              |
| `community`       | API, per retrieval pass that runs community routing                                                                                                 | `community`                                                                                          |
| `ppr`             | API, per graph channel run that seeds Personalized PageRank                                                                                         | `personalized-pagerank`                                                                              |
| `entity-graph`    | API, per retrieval pass that runs the entity graph channel (beta)                                                                                   | `entity-graph`                                                                                       |
| `federation`      | API, per retrieval pass over more than one authorized vault                                                                                         | `multi-vault`                                                                                        |
| `code-graph`      | API when the `code` channel reads a project's CODE graph; worker per Graphify refresh                                                               | `project-code-graph`, `graphify`                                                                     |
| `model-route`     | API per answer Writer call; worker per structured model call (screening, classification, relation extraction); indexing per community summary route | `local-answer-writer`, `anthropic-answer-writer`, `ollama-local`, `anthropic`, route provider        |

API counters are per process and reset on restart; the snapshot carries the time they started. Worker and indexing counters are exported through OpenTelemetry only. Extraction is also counted durably: the worker already journals each extractor attempt in `ingest_job_events` (`PROVIDER_TASK_STARTED`, `PROVIDER_TASK_SUCCEEDED`, `PROVIDER_TASK_FAILED`), and `readExtractionProviderActivation` in `@akp/postgres` aggregates it per media type and selected adapter, with failed, fallback and OCR-requested attempts. It reads no source URI, path, text or actor.

### Where to read them

`GET /v1/operator/health` (admin) returns `providerActivation.api` (the API process snapshot) and `providerActivation.extraction` (the job-history aggregate for the operator's authorized spaces and vaults). The Web console shows both on the health page under "Activación de providers". If the aggregate cannot be read, `extraction` is `null` and the rest of the health view is unaffected.

Cost is not counted separately: every counted provider in the default profile runs locally. Hosted routes (Reader or translation on a remote endpoint, the Anthropic Writer or model roles) are visible as their own provider labels, and the usage report marks their endpoints `REMOTE`.

## Deployment usage record

`scripts/report-deployment-provider-usage.mjs` (`pnpm providers:usage`) produces the record. It reads:

1. configuration: `--env-file` files and, unless `--no-process-env` is given, the process environment's `AKP_*` variables;
2. the extractor's installed adapters, when `--extractor-url` is given (`GET /v1/capabilities` with `AKP_EXTRACTOR_TOKEN`);
3. the runtime counters, when `--api-url` is given (`GET /v1/operator/health` with an admin bearer token in `AKP_OPERATOR_TOKEN`).

It prints only names, enumerated values, booleans, counts and whether an endpoint is on the local network or `REMOTE`; it never prints a URL, model path, key, document, path or identity. Each provider row is `YES` (explicitly configured), `NO`, `NOT_QUERIED` (only the extractor can tell and it was not queried) or `DATA_DEPENDENT` (use follows from indexes or requests, so only the counters tell). Configured is not used: use is what the activation section shows.

An operator produces the record for a running deployment with:

```powershell
$env:AKP_OPERATOR_TOKEN = "<admin token>"
node scripts/report-deployment-provider-usage.mjs --env-file .env --extractor-url http://127.0.0.1:8090 --api-url http://127.0.0.1:8080
```

The output goes to `reports/local/deployment-provider-usage.{json,md}`, which Git ignores. Keep the generated record with the deployment's own operating records, not in this repository. `scripts/report-deployment-provider-usage.test.mjs` checks that an empty configuration turns every optional provider off and that values never reach the output.

## Recorded state: repository default configuration

Generated on 2026-12-13 with `node scripts/report-deployment-provider-usage.mjs --env-file .env.example --no-process-env --stdout`, without an extractor or API (the default profile was not started for this record).

| Class           | Provider                           | Configured     |
| --------------- | ---------------------------------- | -------------- |
| extraction      | docling                            | NOT_QUERIED    |
| ocr             | tesseract-ocr                      | NOT_QUERIED    |
| extraction      | openai-compatible-transcription    | NO             |
| extraction      | vision-captioning                  | NO             |
| visual-pages    | none                               | NO             |
| nli-qa          | disabled                           | NO             |
| reader          | openai-compatible-reader           | NO             |
| query-transform | disabled                           | NO             |
| reranker        | local-bge-reranker-v2-m3-relevance | NO             |
| vector          | local-embeddings                   | NO             |
| graph           | graph                              | DATA_DEPENDENT |
| community       | community                          | DATA_DEPENDENT |
| ppr             | personalized-pagerank              | DATA_DEPENDENT |
| entity-graph    | entity-graph                       | NO             |
| federation      | multi-vault                        | DATA_DEPENDENT |
| federation      | context-fabric-remote-query        | NO             |
| code-graph      | graphify                           | NO             |
| model-route     | local-answer-writer                | NO             |
| model-route     | model-role-policies                | NO             |

Every optional provider is off unless a deployment configures it. The two `NOT_QUERIED` rows are settled by the default extractor image rather than by configuration: `apps/extractor/Dockerfile` installs `tesseract-ocr` and runs `uv sync --locked --no-dev` without extras, so Tesseract OCR is available and Docling is not installed (`DEPENDENCY_NOT_INSTALLED:docling`) until an operator builds with the `docling-cpu` extra. Marker and Chunkr no longer exist (S4.6). Graph, community, PPR and multi-vault federation have no switch of their own; whether a deployment uses them is what its counters show.

No team deployment's counters are recorded here: no deployment's operator health was read for this record. A deployment that needs the S4.2 record runs the command above and keeps its output.
