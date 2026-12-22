# Evidence and decision records

The product documentation ([README](../README.md), [architecture](../ARCHITECTURE.md), [status](status.md), the guides and the runbook) describes what AKP does and how to run it. This page is the one place that lists the records behind those statements: measurements, evaluation protocols, audits and the history of the redesign. They are kept as written at the time, with their run identifiers and intermediate results, so a claim can be traced to the run that supports it. They are not operating instructions.

## Retrieval

- [RAG capability review](architecture/rag-capability-review.md) — every retrieval measurement on held-out question sets: channels, fusion, the document length prior, query translation, reranking, Evidence Reader admission, the document and entity graphs and overview answers, with the configuration decision each one led to.
- [Retrieval flow audit](architecture/retrieval-flow-audit.md) and [ingestion and chunking audit](architecture/ingestion-chunking-audit.md) — the baseline audits of candidate generation and of how documents become retrievable units.
- [Evidence admission research](architecture/evidence-admission-research.md), [evidence admission handoff](architecture/evidence-admission-handoff.md) and [selective semantic admission](architecture/selective-semantic-admission.md) — design research and records for evidence admission.
- [Technique disposition](architecture/s2-technique-disposition.md) — how every experimental retrieval technique, module and flag was kept, made optional or removed.

## Answers

- [Retrieval and cited answer pipeline](architecture/answer-pipeline.md) — how an answer is produced and verified today.
- [Experiment and integration ledger](architecture/s2-semantic-experiments-and-integration-ledger.md) — the full experiment record, including the answer-correctness holdouts graded against a key frozen before the run.
- Protocols: [evaluation protocol](architecture/s2-evaluation-protocol.md), [independent holdout protocol](architecture/s2-independent-vault-holdout-protocol.md), [reviewer calibration rubric](architecture/s2-review-calibration-rubric.md), [post-calibration preregistration](architecture/s2-postcalibration-preregistration.md) and [owner editorial authority](architecture/s2-owner-editorial-authority.md).

## Ingestion, classification and security

- [Document intelligence parser comparison](architecture/document-intelligence-parser-comparison.md) — deterministic extraction, Tesseract OCR and Docling on the same documents.
- [Document classification evidence](architecture/document-classification-evidence.md) — kind proposals with local and hosted models, data-policy routing and verified label passages.
- [Source-to-tool security evaluation](security/source-to-tool-evaluation.md) — whether planted text can make a live agent act, and what each defence layer contributes; the screening measurements are summarized in the [threat model](security/threat-model.md).
- [Source-to-context trace](architecture/source-to-context-trace.md) — the audited path from source bytes to a ContextPacket.

## Collaboration and the Web console

- [Two-agent handoff evaluation](architecture/two-agent-handoff-evaluation.md) — a real task handed between two agents, compared with a vault and issue-tracker workflow.
- [Web operator walk-through](architecture/web-operator-walkthrough.md) — each product journey mapped to the console page and the browser test that covers it.
- Connector live runs — the sandbox evidence sections of the [connector contract](guides/connector-contract.md).

## Architecture and code health

- [Architecture inventory baseline](architecture/s0-architecture-inventory.md) and [runtime hygiene inventory](architecture/runtime-hygiene-inventory.md) — the starting code map and what the consolidation removed.
- [Public surface review](architecture/public-surface-review.md) — API, MCP, CLI and operator command decisions behind each contract version.
- [Provider activation](architecture/provider-activation.md) and [third-party license audit](architecture/third-party-license-audit.md).

## Delivery plan and releases

- [Core redesign roadmap](architecture/core-redesign-roadmap.md) and [execution specification](architecture/core-redesign-execution-spec.md) — the redesign plan, its acceptance criteria and the evidence for each item.
- [Release evidence](assurance/README.md) — evidence kept per released version.
- [Archived planning notes](architecture/archive/README.md) — superseded working documents from the retrieval redesign.

## How hosted models were evaluated

Real-key runs against hosted model providers are optional by owner decision. The hosted-model arms in these records were run by an agent subagent standing in for the hosted model, with the same prompt and output contract; they do not measure a real provider's latency, cost or residency behaviour.
