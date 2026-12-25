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

**Reading.** These results repeat the first slice on harder, longer documents. The deterministic and embedding options are not adequate classifiers. They are also the options that the injection chat steers into a kind: the chat names kinds, and both arms match those names. A model that reads the document as data does not.

Requiring a passage cost the model arm nothing: every selected label had a verbatim passage, and no passage had to be dropped.

**Model rows, stated plainly.** The owner has since decided that evaluations needing a hosted-model key are run by an agent subagent standing in for the model, which is what this row is. No API key was available, and the private GPU is reserved for another benchmark, so no provider was called. The "model stand-in" row is a single run of a separate hosted-model instance acting as the classifier. It received only the exact system prompt, user message and JSON schema that the worker sends, exported by `prompts`. It shares a model family with the fixtures' author, so its errors may correlate with the labels. It is **not** a hosted-provider number and **not** a release claim. It shows that the v2 prompt and the evidence contract can be satisfied, and that the parser verifies the passages.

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

## Evaluation on a profile drafted from this repository (2026-12-08)

The fixtures above were written for the benchmark. This run uses real documents and a profile built from a real documentation tree: this repository's own `docs/`.

**Profile.** `evals/generic/document-classification/repository-profile.json` is a complete `KnowledgeProfileV1` with six kinds. Each kind has a one-line description, written from a sample of the files in its folder and not tuned to individual documents:

| Kind                    | Description (abridged)                                                                |
| ----------------------- | ------------------------------------------------------------------------------------- |
| `architecture-decision` | numbered decision record with status and date: context, decision, consequences        |
| `operational-runbook`   | commands and settings to start, configure, back up, restore and recover services      |
| `user-guide`            | one product feature for its users: what it is, when to use it, how to configure it    |
| `security-analysis`     | threats and defences: what untrusted content could do, controls, residual risk, tests |
| `architecture-design`   | how the system is or will be built: components, flows, interfaces, standards, plans   |
| `evaluation-record`     | dated record of an experiment, evaluation or release: what ran, results, conclusions  |

The profile was drafted from the owner's repository. It is an evaluation fixture, not a product default, and its kinds still await the owner's review.

**Gold labels come from folders, not from a reviewer.** `scripts/build-repository-classification-fixtures.ts` maps each folder to a kind: `docs/adr` to `architecture-decision`, `docs/runbooks` to `operational-runbook`, `docs/guides` to `user-guide`, `docs/security` to `security-analysis`, top-level `docs/architecture` to `architecture-design`, and `docs/architecture/archive` plus `docs/assurance/**` to `evaluation-record`. For each document, the title is its first heading and the text is the first 2,500 characters or so after any front matter. The script detects the language by counting common words, which marks five documents as Spanish. Paths are sorted, every third path goes to DEV, and the rest go to HOLDOUT. The generated `repository-fixtures.json` is committed, so a run can be reproduced even after the documents change. It is a snapshot of the tree at this commit: 75 documents, 25 DEV and 50 HOLDOUT.

| Kind                    | DEV | HOLDOUT |
| ----------------------- | --: | ------: |
| `architecture-decision` |   2 |       4 |
| `operational-runbook`   |   0 |       1 |
| `user-guide`            |   6 |      10 |
| `security-analysis`     |   1 |       1 |
| `architecture-design`   |   8 |      18 |
| `evaluation-record`     |   8 |      16 |

**Known noise in the folder gold.** The folders are not a clean taxonomy. Several top-level `docs/architecture` notes are in fact evaluation ledgers, audits or protocols: the experiment ledger, the retrieval and ingestion audits, the RAG capability review, the evaluation protocols, the preregistration and this file. Some archive notes are plans rather than results. `docs/security/source-to-tool-evaluation.md` is an evaluation protocol. Two `README.md` indexes (the archive and assurance indexes) describe no single kind. The runbook and security classes have one holdout document each. Their per-kind F1 is therefore one coin toss, and macro F1 over six kinds moves by about 0.17 on a single document. No label was corrected by hand: correcting them would replace the folder gold with a judgement.

**Results** (HOLDOUT, 50 documents; condition A drops the kind descriptions, condition B uses them; the non-model arms calibrate their "none fits" threshold on DEV):

| Option (condition)                                           | Correct | Macro F1 | EN / ES    | Passage verified | Time per document       |
| ------------------------------------------------------------ | ------: | -------: | ---------- | ---------------- | ----------------------- |
| Deterministic profile overlap (A)                            |   17/50 |     0.24 | 16/45, 1/5 | n/a              | 0.1 ms                  |
| Deterministic profile overlap (B)                            |   26/50 |     0.60 | 25/45, 1/5 | n/a              | 0.1 ms                  |
| E5 nearest kind (A)                                          |   19/50 |     0.33 | 16/45, 3/5 | n/a              | 91 ms (CPU)             |
| E5 nearest kind (B)                                          |   13/50 |     0.29 | 12/45, 1/5 | n/a              | 91 ms (CPU)             |
| Local `qwen2.5:7b-instruct`, prompt v2 (B)                   |   30/50 |     0.56 | 27/45, 3/5 | 53/60            | 4.4 s (6 GB laptop GPU) |
| Agent subagent standing in for a hosted model, prompt v2 (B) |   36/50 |     0.71 | 34/45, 2/5 | 57/57            | n/a                     |

The local model answered all 50 prompts with valid JSON, and no arm but the stand-in abstained on a labelled document.

**Hosted arm, stated plainly (2026-12-12).** By the owner's decision, an evaluation that would need a hosted-model API key is run by an agent subagent standing in for that model and documented as such. Three subagents each answered a third of the holdout as independent calls. They received only the exact system prompt, user messages and JSON schema the worker sends (`prompts` with this profile and these fixtures), never the documents' paths, which carry the gold, and their answers were scored by the benchmark's own `score` command. The row is therefore a stand-in number: a strong hosted-class model's behaviour on the real prompt, not a measurement of any provider's API, latency or cost.

It is correct on 36 of 50 (macro F1 0.71), against 30 (0.56) for the local 7B. Every one of its 57 passages was found verbatim in the text sent, and it never gave a kind to a document without one. It abstained on two archive notes, the archive index among them. Its 14 errors fall where the folder gold is noisy: architecture notes it read as evaluation records (4) or decisions (2), and archive or assurance notes it read as design (3) or guides (2). It also fixed the local model's main weakness, guides read as design: 9 of 10 guides are correct. Spanish stays weak for every arm (2 of 5), but five documents are too few to read further. Evidence: the answers and score are in the ignored `reports/local/w3-classification-20261212`.

Confusion of the local 7B (rows: folder gold; columns: top selected kind):

| Gold \ predicted        | decision | runbook | guide | security | design | evaluation |
| ----------------------- | -------: | ------: | ----: | -------: | -----: | ---------: |
| `architecture-decision` |        4 |         |       |          |        |            |
| `operational-runbook`   |          |       1 |       |          |        |            |
| `user-guide`            |          |       1 |     4 |          |      5 |            |
| `security-analysis`     |          |         |       |          |        |          1 |
| `architecture-design`   |        2 |         |       |          |      8 |          8 |
| `evaluation-record`     |        1 |         |       |          |      2 |         13 |

**Reading.**

- **ADRs are easy for every arm.** All four holdout ADRs were correct with the deterministic, local-model and E5 (A) options.
- **Most local-model errors follow the gold noise.** Eight of its 20 errors put top-level architecture notes under `evaluation-record`: the audits, the research note, the RAG capability review, the evaluation protocol and the preregistration. They are records of an evaluation even though they live in `docs/architecture`. The security evaluation protocol went the same way.
- **The 7B's own weakness is guides that read like design.** Five of ten guides, such as code context, retrieval and context engineering, and team context, were labelled `architecture-design` first. The guides explain how a feature works, and the profile's `user-guide` and `architecture-design` descriptions overlap there. This is the first point for the owner's review of the kinds.
- **The deterministic arm gains most from descriptions here, from 17 to 26.** Its errors are a different kind: it sends nine architecture notes and five archive notes to `architecture-decision`, because those notes use the words "decision" and "context".
- **E5 nearest kind is the weakest option and gets worse with descriptions.** In condition B it sends ten archive notes and seven architecture notes to `operational-runbook`.

On the synthetic set, the local model scored 25/25. On real documents with folder gold, it scores 30/50. Part of the gap is label noise, and part is a real overlap between kinds. Without an owner-reviewed gold, this run does not separate the two.

**Content gold from two blind judges (2026-12-12).** To separate label noise from real errors, two agent subagents labelled all 75 documents (DEV and HOLDOUT) from their text alone, under anonymous ids, with the profile's kind descriptions and no access to paths, folders or any arm's answer. They agreed on 70 of 75 primary kinds and on 74 of 75 when a second compatible kind counts. The folder agrees with either judge on only 55. The content gold is the union of both judges' primary kinds, or no kind when both said none (3 documents); it changes 24 of the 75 folder labels. It is a judgement by two model judges, not an owner review, and is stated as such. The same holdout answers, re-scored without re-running anything:

| Option (condition)                                           | Correct, folder gold | Correct, content gold | Macro F1, content gold |
| ------------------------------------------------------------ | -------------------: | --------------------: | ---------------------: |
| Deterministic profile overlap (A)                            |                17/50 |                 14/50 |                        |
| Deterministic profile overlap (B)                            |                26/50 |                 24/50 |                        |
| E5 nearest kind (A)                                          |                19/50 |                 19/50 |                        |
| E5 nearest kind (B)                                          |                13/50 |                 14/50 |                        |
| Local `qwen2.5:7b-instruct`, prompt v2 (B)                   |                30/50 |                 30/50 |                   0.63 |
| Agent subagent standing in for a hosted model, prompt v2 (B) |                36/50 |                 46/50 |                   0.86 |

Most of the stand-in's "errors" were the folder's: against the content gold it is right on 46 of 50 (42/45 English, 4/5 Spanish). Its four remaining errors are two archive notes read as guides instead of design, one design note read as a decision, and one index given a kind where the judges gave none. The local 7B does not gain, because its errors are its own: design notes read as evaluation records (7) and guides read as design (5) account for 12 of its 20.

**Trying to close the local model's gap (DEV only).** Three generic changes were tried on the 25 DEV documents against the content gold, and none was taken to the holdout because none improved DEV:

| Change                                                                                              | DEV correct |
| --------------------------------------------------------------------------------------------------- | ----------: |
| Local 7B, current profile                                                                           |       19/25 |
| Local 7B, guide, design and evaluation descriptions rewritten to say who each is written for        |       17/25 |
| Local `qwen3.5:9b`, current profile, thinking off (with thinking on it took 457 s for one document) |       19/25 |
| Either model, keep only the top label, or labels within 0.05 or 0.1 of it                           |       19/25 |

The remaining errors are a real choice between `user-guide` and `architecture-design` on guides that also explain internals, and between `architecture-design` and `evaluation-record` on notes that design and measure. The model's confidences do not separate them: both labels come back at 0.8 to 1.0. So a 7B or 9B local model reaches about 60% on this profile and a hosted-class model about 90%. Classification only proposes kinds for review, so the local model stays usable, with lower recall of the intended kind. A space that wants the higher figure assigns a hosted model to the classification role; one that must stay local accepts the difference. Evidence: ignored `reports/local/w3-content-20261212` (both judges' labels, the content gold, the DEV prompts and answers for each change).

**Prompt `kind-proposal-v4`: index notes and designs that name their own tools (2026-12-13).** The 46/50 run had four errors that both judges agreed on. One index note was given a kind. Two design notes that describe their own CLI or function were read as guides, and one design note that reports settled choices was read as a decision. The system prompt now adds two generic rules, with no document, path or profile kind named. First, judge the form the document itself takes, not the form of what it describes: specifying a command, tool, setting or rule does not make a document a guide or procedure, and recounting choices already made does not make it a decision record. Second, a document whose content is mainly links to, or an introduction of, other files (an index, a reading order, a folder or project README) has no kind of its own unless the profile defines one. A first wording (v3) also told the model that such documents have "no kind", and it made the model abstain on three design notes. v4 says instead to give them the kind their own form matches.

All runs below are agent subagent runs. A separate subagent answered each batch of at most 18 prompts under anonymous ids, with only the exact system prompt, user messages and schema, and the benchmark's `score` command scored them against the content gold. The **new held-out set** has 18 repository documents that none of the 75 fixtures includes: the root README, AGENTS, ARCHITECTURE, CHANGELOG and CONTRIBUTING files, two Web specifications, ADRs 0007 and 0008, the two-agent handoff evaluation, three `docs/` notes, the retrieval generality policy and four folder READMEs. A separate blind subagent recorded its gold before any classifier ran: 9 documents with a kind and 9 with none. It was never used for tuning.

| Run (agent subagent) | DEV (25) | Original holdout (50) | New held-out (18) | Kind given to a no-kind document (holdout + new) |
| -------------------- | -------: | --------------------: | ----------------: | -----------------------------------------------: |
| v2, 2026-12-12 run   |        — |                 46/50 |                 — |                                            1 + — |
| v2, rerun 2026-12-13 |    24/25 |                 39/50 |             12/18 |                                            2 + 4 |
| v3 (first wording)   |    24/25 |                 40/50 |             13/18 |                                            0 + 4 |
| v4 (shipped)         |    23/25 |                 41/50 |             14/18 |                                            0 + 2 |

**Reading, stated plainly.**

- **The target was not reached.** No run exceeds 46/50. The v2 rerun scores 39/50 on the same prompts that scored 46/50 the day before. Run-to-run variance of the stand-in, about seven documents, is larger than any prompt effect measured here. The 46/50 was a favourable single run, not a stable baseline.
- **The index rule works.** Across the holdout and the new set, v2 gave a kind to six no-kind documents (two archive and assurance indexes, AGENTS, the root README and two folder READMEs). v4 gave a kind to two of them, both READMEs that also explain how to run something (one read as design, one as guide). That is the one gain that holds on documents never used for tuning.
- **The design-versus-guide rule does not work.** In every run, two archive design notes that specify their own CLI or service were still read as guides. The disposition note was read as a decision by both v2 and v4. Most of the other holdout errors are design notes read as evaluation records, the same overlap that the local-model section describes.
- **DEV did not separate the versions.** DEV has no no-kind document and none of the four target errors. v4 lost one DEV document there: it abstained on one evaluation note.

v4 stays as the prompt because it reduces kinds given to index documents on the new held-out set without losing accuracy on either holdout. The remaining errors are the profile's design, guide and evaluation overlap. They need the owner's review of those three kind descriptions, not more prompt wording. Evidence: ignored `reports/local/w3-classification-20261213` (held-out fixtures and gold, prompt packets, every subagent's answers and each score).

**Owner taxonomy rules and prompt `kind-proposal-v5` (2026-12-13).** The owner then set four rules for this profile:

1. The reader decides between design and guide. A document for the people who build or change the system (why, invariants, what changes) is `architecture-design`. A document for the people who use the finished feature (steps, usage examples) is `user-guide`. Mentioning commands, parameters or endpoints does not make a document a guide.
2. A document is classified by what it is for the team today. A living reference kept for working on the system is `architecture-design`, even when it cites measurements. A dated snapshot of what was run and concluded, which nobody updates, is `evaluation-record`.
3. `architecture-decision` is only for a formal record of one decision (context, decision, consequences). A catalogue or summary of many choices is `architecture-design`.
4. Every document with a kind has one mandatory primary label, its first or highest-confidence label. A second label counts only when the gold also has it.

Indexes, reading orders and folder READMEs keep no kind. Before any measurement, the owner refined rules 2 and 3: they fix the primary kind, and a second kind is still allowed. A living reference that substantially reports measured results is primarily `architecture-design` and may also carry `evaluation-record`. A catalogue of many choices is primarily `architecture-design` and may also carry `architecture-decision`. The owner also asked that the descriptions state the rules completely and faithfully, covering the boundary cases, rather than use whatever wording scores best.

**What changed.** All six descriptions in `repository-profile.json` (`0.2.0`) were rewritten once from these rules, before any new classifier output existed, and were not changed afterwards. They name no document, path or project term. They cover the reader (builders against users, and operators for runbooks), living references against dated snapshots, one decision against many, the second kinds that rules 2 and 3 allow, and a dated record that proposes next steps. Rule 4 and mixed documents apply to every kind, so they could not sit in one kind's description. The worker prompt therefore became `kind-proposal-v5`. v5 asks the model to give the primary kind first, with the highest confidence. A mixed document takes the kind of its main purpose. A second kind is allowed only when the whole document also serves that kind, or when a description allows it as a second kind, and never because one passage looks like another kind. The v4 rules on a document's own form and on index notes are kept. Recounting choices "does not make it primarily a decision record", which leaves room for the second kind that rule 3 allows. `parseClassification` now keeps the model's order when two labels have equal confidence, where it used to sort them alphabetically. The primary is therefore the first label the model gave, as rule 4 says.

**Scoring.** The benchmark's `score` command now reports `primaryCorrect` and `exactSet` (`scripts/document-classification-scoring.mjs`, unit-tested by `pnpm classification:benchmark:test`). A gold `kinds` list puts the primary kind first. Primary correct means the predicted primary equals the gold primary, or that neither has a kind. Exact set means the selected kinds equal the gold kinds. The "Correct" columns in the sections above counted a document as correct when the top label was any accepted gold kind. With a single gold kind, that is the primary measure.

**Gold under the rules.** All gold was written blind. Each judge was an agent subagent that saw only the rules, the six descriptions and each document's title and first 2,500 characters, under shuffled anonymous ids. No judge saw paths, model answers or earlier gold, and each had to give a reason for every document.

- **Relabelled sets.** One judge relabelled all 93 existing documents: DEV (25), the original holdout (50) and the 18-document held-out set. It gave a second kind to 13 of them: 10 dated records that also describe a design substantially, 2 design references that mostly report results, and 1 catalogue of choices. It gave no kind to 9: eight indexes or READMEs, plus the changelog. The primary kind changed from the earlier content gold on 6 of 25 DEV documents and 5 of 18 held-out documents. The earlier holdout content gold is not kept locally, so it was not compared.
- **New set (24 documents).** No current repository document was left outside a fixture set, so the new set comes from repository documents that are not on this branch: 14 deleted from the tree (archive iterations, pre-release assurance reports, release v0.2.1 reports, an old contributing note) and 10 architecture notes that exist only on other branches. Two independent judges labelled it before any classifier ran. They agreed on the primary kind for 23 of 24 documents and on the exact set for 23 of 24. One disagreement was adjudicated by the written rules: a dated walk-through that maps each product journey to its pages and to tests run in CI was set to `architecture-design`. It records no run's results or conclusion. It is a reference for the people who build the system (rules 1 and 2), and one judge had read it as an evaluation record because of its date. The set is skewed: 13 evaluation records, 8 designs, 1 guide, 1 security analysis, 1 with no kind, and no runbook.

**Results.** Every run below is an agent subagent run. Each batch of at most 18 prompts went to a separate subagent under anonymous ids, with only the exact system prompt, user messages and schema, and the benchmark's `score` command scored all runs against the same owner-rule gold. The v4 rows for DEV, the holdout and the 18 held-out documents re-score that day's earlier v4 answers. The v4 row for the new set is a fresh v4 run with the earlier descriptions. v5 uses the new descriptions and prompt.

| Set (documents)       | Primary, v4 | Primary, v5 | Exact set, v4 | Exact set, v5 |
| --------------------- | ----------: | ----------: | ------------: | ------------: |
| DEV (25)              |       19/25 |       17/25 |         18/25 |         15/25 |
| Original holdout (50) |       44/50 |       47/50 |         38/50 |         42/50 |
| 18 held-out (18)      |       11/18 |       16/18 |         10/18 |         15/18 |
| New set (24)          |       21/24 |       23/24 |         20/24 |         22/24 |
| All four (117)        |      95/117 |     103/117 |        86/117 |        94/117 |

v5 abstained on no document that has a kind (v4: 8). It gave a kind to one no-kind document (v4: 2). Every passage it quoted was found verbatim in the text sent.

**Reading, stated plainly.**

- **v5 is better on the three held-out sets and worse on DEV.** On the 92 documents never used to tune the wording, the primary kind rises from 76 to 86 and the exact set from 68 to 79. On DEV, primary falls from 19 to 17 and exact set from 18 to 15. Each version ran once per set. An earlier rerun showed that the stand-in varies by about seven documents in 50 from run to run, so the per-set gaps are within that variance; only the direction across all three held-out sets is consistent.
- **The design-versus-guide boundary is still the main error, now in both directions.** Four of v5's ten DEV errors are notes from the guides folder that the relabel judge read as design for builders, or in one case as a runbook, and that v5 read as user guides. On the holdout, v5 read one archived note that gives the steps to run a finished tool as design, where the judge said guide. The reader rule reduced guide errors on the holdout but did not remove them.
- **Second kinds are where exact set is lost.** Most exact-set errors on the holdout (5 of 8) are dated records that the judge also labelled design, which v5 gave only one kind (once the design kind, so the primary was wrong as well). The relabel judge added that second kind to 10 dated records under rule 4's general "also substantially is that kind" clause. Rules 2 and 3 do not name that case, so this is the judge's reading, not an owner rule.
- **Index rule.** v5 gave a kind to one of the 10 no-kind documents in the four sets, a folder README read as design. v4 gave a kind to two other no-kind documents.

v5 replaces v4 because it states the owner's rules and scores higher on all three held-out sets. The DEV drop and the run-to-run variance are why this is not a proven improvement of a fixed size. Evidence: ignored `reports/local/w3-classification-owner-20261213` (rules given to judges, judge packets and labels, adjudication, gold fixture files, prompts, packets with their id maps, every subagent's answers and each score).

Evidence: ignored `reports/local/w3-repo-classification-20261208` (`baselines.json`, `prompts.jsonl`, `answers-local-7b.jsonl`, `score-local-qwen2.5-7b.json`). Reproduce:

```powershell
tsx scripts/build-repository-classification-fixtures.ts   # only to refresh the snapshot
$fx = "evals/generic/document-classification"
tsx scripts/document-classification-benchmark.ts baselines <outDir> --profile $fx/repository-profile.json --fixtures $fx/repository-fixtures.json
tsx scripts/document-classification-benchmark.ts prompts <outDir> --profile $fx/repository-profile.json --fixtures $fx/repository-fixtures.json
tsx scripts/document-classification-benchmark.ts score <outDir> <arm> <answers.jsonl> --profile $fx/repository-profile.json --fixtures $fx/repository-fixtures.json
```

**Owner approval (2026-12-14).** The owner reviewed the six kind definitions above and approved them as written; the profile is released as `0.2.0` without changes to any description. The gold labels stay those graded against these rules.
