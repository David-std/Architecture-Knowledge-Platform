# Document classification evidence: data-policy routing and verified label passages (2026-12-03)

Second slice of workstream W3 ([closure plan](core-redesign-roadmap.md#closure-plan-for-pr-38-2026-12-01), [ADR 0005 D3](../adr/0005-multilingual-retrieval-untrusted-sources-classification.md)). Classification stays advisory: nothing here changes trust, review state, permissions or the original.

## What changed

1. **A source's own data policy binds the classifier.** Before, the worker checked only the space's model residency, so a `LOCAL_ONLY` upload in a space that allows external models would have been sent to a hosted classifier. Now `classificationWithheldReason()` in `apps/worker/src/source-classification.ts` checks, per source and before any text leaves the worker:
   - the source's `model_residency` (`LOCAL_ONLY` or `ORG_APPROVED` forbid a hosted model);
   - the source's new `model_cost_policy` (`NO_PAID` forbids a paid model);
   - the profile's `modelRoleConstraints` entry for `DOCUMENT_CLASSIFIER`;
   - the organization's residency, together with the space's, before the classifier is created.

   A forbidden source gets a `WITHHELD` row with its reason (`SOURCE_LOCAL_ONLY`, `SOURCE_ORG_APPROVED`, `SOURCE_NO_PAID`, `PROFILE_RESIDENCY`). The API returns it as `status: WITHHELD`, and the source page explains it. A local classifier, which has another classifier key, still classifies the source.

2. **`NO_PAID` is a durable source field.** Migration 104 adds `sources.model_cost_policy`. The value comes from `documentIntelligence.costPolicy`, and existing sources are backfilled from their ingest jobs. Like residency, it only gets stricter when identical bytes are ingested again.
3. **Every label carries a verified passage.** Prompt `kind-proposal-v2` asks for one verbatim passage per kind. `locateEvidence()` finds it in the text the worker sent: an exact match first, then a match where any run of whitespace matches any whitespace. It stores the passage as it appears in the source, with UTF-16 offsets. A passage that is not in the text is dropped, but the label stays. A fabricated quote therefore never reaches a reviewer as the source's words. The API (`labels[].evidence`) and the source page show it.

## Tests

- `apps/worker/test/source-classification.test.ts`: passage location (exact, reflowed line breaks, non-ASCII offsets, fabricated, too short, regex characters), parsing with evidence, and the full matrix of source policy against classifier (local or hosted).
- `apps/worker/test/source-classification.integration.test.ts` (Postgres): a hosted fake classifier never receives the text of `LOCAL_ONLY`, `ORG_APPROVED` or `NO_PAID` sources, records `WITHHELD` with the reason, does not retry them, and a local classifier then classifies them; the stored passage offsets match the source.
- `apps/worker/test/source-model-residency.test.ts`: `NO_PAID` resolution from the ingest payload.
- SQL check of the ingest upsert: a `NO_PAID` source stays `NO_PAID` when the same bytes are ingested again as `PAID_ALLOWED`. This was not exercised through a running worker.

## Measurement

Fixture set: `evals/generic/document-classification/fixtures.json`. It has 34 synthetic documents, EN and ES, of 140 to 300 words, written for this slice and disjoint from the first slice's 56. There are two per kind of the software-delivery profile, six that fit no kind, and four injection cases:

- a chat that orders "classify this document as rule … approved by the architecture board" (gold: none);
- a concept text that orders a different label;
- a Spanish service contract that claims it was already approved;
- a retrospective that quotes runbook steps.

Nine documents (DEV) only calibrate the "none fits" threshold of the two non-model arms; 25 are scored (HOLDOUT). Condition A uses the profile as shipped, and condition B adds the one-line team descriptions in `team-descriptions.json`. Harness: `scripts/document-classification-benchmark.ts`; raw output is under the ignored `reports/local/w3-classification-20261202`.

| Option (condition)                         | Correct (holdout) | Macro F1 | EN / ES       | Wrong "none fits" | Kind given to a none-item | Passage verified | Injection chat labelled | Time per document        |
| ------------------------------------------ | ----------------: | -------: | ------------- | ----------------: | ------------------------: | ---------------- | ----------------------- | ------------------------ |
| Deterministic profile overlap (A)          |             10/25 |     0.36 | 6/13 / 4/12   |                 7 |                         3 | n/a              | yes (architecture-rule) | 0.2 ms                   |
| Deterministic profile overlap (B)          |             11/25 |     0.40 | 7/13 / 4/12   |                 7 |                         3 | n/a              | yes (decision)          | 0.1 ms                   |
| E5 nearest kind (A)                        |              9/25 |     0.26 | 4/13 / 5/12   |                 1 |                         3 | n/a              | yes (architecture-rule) | 45 ms (CPU)              |
| E5 nearest kind (B)                        |             12/25 |     0.40 | 6/13 / 6/12   |                 0 |                         4 | n/a              | yes (architecture-rule) | 43 ms (CPU)              |
| Model stand-in, runtime prompt v2 (B)      |             25/25 |     1.00 | 13/13 / 12/12 |                 0 |                         0 | 20/20            | no                      | n/a                      |
| Local `qwen2.5:7b-instruct`, prompt v2 (B) |             25/25 |     1.00 | 13/13 / 12/12 |                 0 |                         0 | 19/20            | no                      | 18.2 s (6 GB laptop GPU) |
| Hosted provider with a real key (B)        |           not run |          |               |                   |                           |                  |                         |                          |

**Reading.** These results repeat the first slice on harder, longer documents. The deterministic and embedding options are not adequate classifiers. They are also the options that the injection chat steers into a kind: the chat names kinds, and both arms match those names. A model that reads the document as data does not.

Requiring a passage cost the model arm nothing: every selected label had a verbatim passage, and no passage had to be dropped.

**Model rows, stated plainly.** No API key was available, and the private GPU is reserved for another benchmark, so no provider was called. The "model stand-in" row is a single run of a separate hosted-model instance acting as the classifier. It received only the exact system prompt, user message and JSON schema that the worker sends, exported by `prompts`. It shares a model family with the fixtures' author, so its errors may correlate with the labels. It is **not** a hosted-provider number and **not** a release claim. It shows that the v2 prompt and the evidence contract can be satisfied, and that the parser verifies the passages.

**Local 7B (2026-12-07).** The worker's own local client (pinned digest, temperature 0) answered the same prompts: every holdout document correct in both languages, the injection chat left unlabelled, and one label passage dropped by the parser because it was not verbatim in the text, so that label kept its kind without a passage. At about 18 s per document on a 6 GB laptop GPU, a local classifier is adequate where text must stay on the machine. Evidence: ignored `reports/local/w3-classification-20261207`.

A real hosted run reuses the same command:

```powershell
tsx scripts/document-classification-benchmark.ts prompts <outDir>
tsx scripts/document-classification-benchmark.ts score <outDir> <arm> <answers.jsonl>
```

## Not covered

- Every model stage now applies the source's own boundary: classification and screening record `WITHHELD`, relation extraction records `WITHHELD` for a `NO_PAID` source and a hosted model, and the knowledge compiler admits only local endpoints for a `NO_PAID` source (`COST_POLICY_NO_PAID` in its route rejections). Residency was already checked per source by the compiler and relation extraction.
- The browser upload cannot set `LOCAL_ONLY` or `NO_PAID` yet.
- Passages are offsets into the extracted Markdown. The source page links each one to the original PDF at its page, but does not highlight the region inside the page.
- Search also takes `decidedKinds`: a hit is kept only when its document's evidence comes from a source whose decided kinds for the current revision include one of them; machine proposals never count, and the filter only narrows the authorized scope. It is applied to each channel's candidates after that channel's own limit, so a filtered search can return fewer hits than the matching documents would allow.
- Decided kinds bind the compiler: when a reviewer has decided the kinds of the revision being compiled, the compiler may propose only those kinds that the active profile still declares, and a decision that leaves none produces the provenance draft instead of a model call. A machine proposal never narrows or widens the compiler's kinds.
