# Architecture

Architecture Knowledge Platform is a local-first governed Context Workspace and Context Fabric. It preserves one canonical approved knowledge layer while composing multiple explicit operational representations for retrieval, software structure, work, runtime observations and temporal truth.

Approved Markdown in managed Git is canonical knowledge. Immutable source bytes remain separate. PostgreSQL, pgvector, graph projections, code graphs, entity themes, ContextPackets and caches are operational or derived state.

## Overview

![People, assistants and terminals reach one API; behind it are knowledge, team work and governance; approved knowledge is kept in Git](docs/assets/architecture.svg)

AKP is a modular monolith. Everyone enters through one API, which decides who they are, what they may see and what they may do. The console, the command line and MCP are clients of that API and have no rules of their own. A worker does the long work: it reads documents, prepares proposals, indexes, and synchronizes issue trackers.

Three responsibilities are kept apart. They are not three deployments:

| Plane                  | Holds                                                                       |
| ---------------------- | --------------------------------------------------------------------------- |
| Data and context       | Sources, approved knowledge, indexes, specialized graphs and connectors     |
| Workspace coordination | Sessions, tasks, claims, findings, artifacts and handoffs                   |
| Governance and control | Identity, authorization, profiles, review, truth over time, audit, policies |

Coordination state is not canonical knowledge, and external systems of record keep authority over the objects they own. The [product status](docs/status.md) says what is on by default and what is optional.

## Authority model

| State                     | Authority               | Examples                                                | Can become canonical automatically? |
| ------------------------- | ----------------------- | ------------------------------------------------------- | ----------------------------------- |
| External system of record | external owner          | issue, PR, build, incident, deployment                  | no                                  |
| Canonical AKP knowledge   | managed Git + review    | approved claims, rules, decisions                       | already canonical                   |
| Workspace coordination    | Team Context state      | claims, blockers, findings, handoffs                    | no                                  |
| Derived context           | rebuildable projections | vectors, graphs, communities, summaries, ContextPackets | no                                  |

## Specialized graph model

AKP deliberately avoids one semantically ambiguous graph. The federated graph substrate keeps these domains distinct:

- **Epistemic** — sources, evidence, claims, rules, decisions, support and contradiction.
- **Software Catalog** — declared systems, services, components, APIs, resources and owners.
- **Code** — symbols, definitions, references, calls, imports, tests and immutable Git locators.
- **Runtime** — observed service calls, deployments, test/runtime evidence and incidents.
- **Temporal** — facts and events with valid-time and recorded-time semantics.
- **Work** — goals, work items, pull requests, sessions, people/agents and activity.
- **Community** — rebuildable groupings and derived summaries, such as the themes behind overview answers (beta).

Cross-domain relations are typed and provenance-bearing. Catalog declaration, static code structure and runtime observation may disagree; AKP preserves that disagreement instead of flattening it.

## Explicit cross-domain bridges

```text
RULE --applies_to--> SOFTWARE_COMPONENT
DECISION --implemented_by--> CODE_SYMBOL
SOFTWARE_SERVICE --implemented_by--> REPOSITORY
CODE_SYMBOL --validated_by--> TEST_SYMBOL
RUNTIME_SERVICE --observes--> SOFTWARE_SERVICE
PULL_REQUEST --changes--> CODE_SYMBOL
WORK_ITEM --motivates--> DECISION
INCIDENT --affects--> SOFTWARE_SERVICE
MEETING --discussed--> DECISION_CANDIDATE
TASK --touched--> CODE_SYMBOL
```

Bridge relations retain provenance and derivation so cross-domain context does not collapse different evidence classes.

## Runtime components

- `apps/api` — authenticated use cases (interactive Web sign-in, API tokens, per-member agent principals), authorization, the authorized retrieval scope, revision checks and policy enforcement.
- `apps/worker` — durable ingest, compilation, projection, assurance, connector sync (Jira Cloud, Linear, GitHub), governed ticket write-back (Jira, Linear, GitHub; off by default) and event consumers with leases/fencing/retry.
- `apps/extractor` — provider-neutral Document Intelligence boundary: deterministic adapters and Tesseract OCR by default, Docling and the visual page extra optional.
- `apps/web` — human workspace and operator surfaces.
- `apps/mcp` and `apps/cli` — bounded clients of the same application rules.
- `packages/retrieval-engine` — retrieval orchestration: request planning, channels, truth filtering, PPR, fusion, hit projection, reranking, admission wiring, as-of and visual channels.
- `packages/*` — domain, persistence, pure retrieval ranking, graph, code, evaluation and publication modules.
- `contracts/` — versioned API/event contracts.
- `db/` — append-only migrations.

Dependency boundaries are enforced by repository gates rather than by convention alone.

## From a document to an answer

![A document is added, read, proposed, reviewed, published and used](docs/assets/knowledge-cycle.svg)

1. A document, a registered folder or an object of an external system arrives as an immutable original or an authenticated reference.
2. Work starts from a pinned `ContextRevisionSet`, so a task does not mix two states of the knowledge.
3. Findings, code evidence and decision candidates stay as work state until someone promotes them.
4. A promoted candidate passes deterministic validation and human review, and is published in the managed Git repository.
5. Durable events update the indexes and graphs that depend on it.
6. Later searches check truth and support again before ranking, and return a bounded ContextPacket.

Capture is not publication. A model may extract, rank, summarize or propose, but it cannot approve its own proposal, invent authorization, upgrade evidence or execute arbitrary SQL/Cypher/shell/filesystem writes.

## Retrieval and reasoning boundary

```mermaid
flowchart LR
  A["Who asks<br/>and what they may see"] --> B["Plan<br/>question, language,<br/>date, revision"]
  B --> C["Candidates<br/>exact · words · meaning<br/>code · entities · originals"]
  C --> D["Validation<br/>in force, current,<br/>supported"]
  D --> E["Order<br/>fusion and reading of<br/>the first passages"]
  E --> F["Bounded context<br/>with its citations"]
  F --> G["Last check<br/>of permissions<br/>and revision"]
```

| Channel                        | When it takes part                                                      |
| ------------------------------ | ----------------------------------------------------------------------- |
| Exact and lexical              | Always                                                                  |
| Meaning (multilingual vectors) | When the operator turns it on                                           |
| Code                           | When the question is about a project with a map                         |
| Entity graph (beta)            | When the base turns it on                                               |
| Document relations             | Impact analysis and navigation; they do not order ordinary searches     |
| Pages and figures by image     | When the operator turns it on                                           |
| Originals                      | When the approved knowledge does not reach and the caller may read them |

Authorization, lifecycle, temporal validity and truth support are correctness boundaries. Optional reranking or entity graph scores can only reorder or discover candidates that remain valid under those boundaries.

Normal retrieval resolves the principal and permitted scope before candidate expansion. It may combine exact/alias, lexical, optional dense, code/symbol, entity graph, temporal and raw/source channels. Truth/freshness validation happens before fusion/rerank.

Reasoning uses a typed, bounded plan with allowlisted operators. Provider output is untrusted input to that plan; it is not an executable command language.

Every strict task can pin a `ContextRevisionSet`. Meaningful changes in truth/profile/policy/index authority are surfaced rather than silently mixed into the task.

## Team Context Node

```mermaid
flowchart TB
  P["Browsers, assistants and terminals"] -->|HTTPS and MCP| N
  subgraph N["Team Context Node"]
    direction LR
    W["Web · API · MCP · Worker"] --- D[("PostgreSQL<br/>+ pgvector")]
    W --- O[("Originals")]
    W --- G["Knowledge in Git"]
  end
  N <-.->|bounded federation| F["Nodes of other teams"]
```

Shared writable coordination and derived state has one node authority. Local clients may keep private overlays, approved snapshots and queued drafts, but they do not maintain competing writable copies of the shared database.

## Deployment and federation

`SOLO_LOCAL`, small-team Git synchronization of canonical files, `TEAM_NODE` and `FEDERATED_ORG` are distinct deployment modes.

A Team Node owns shared writable coordination/derived state; clients do not Git-sync PostgreSQL. Federation keeps peer provenance, trust, revision and scope identity and applies local authorization before merged results become usable context.

Optional model/provider routing follows the most restrictive applicable residency policy. An external fallback cannot relax a `LOCAL_ONLY` source, space, organization or profile boundary.

## Governance flow

```mermaid
flowchart LR
  S["Source, finding<br/>or draft"] --> C["Proposal"] --> V["Validation<br/>and evidence"] --> I["Difference<br/>on its own branch"] --> R{"Review"}
  R -->|approve| G["Published in Git"] --> X["Indexes updated"]
  R -->|ask for changes or reject| C
```

Capture is not publication. Model/provider output remains untrusted input until deterministic validation and the configured review boundary accept it.

## Recovery boundary

Durable/canonical state is backed up; derived projections are rebuildable. Restore verification covers PostgreSQL, object storage, managed Git and representative rebuilt context.

Projection IDs may change after rebuild when they are explicitly derived, but deterministic semantic outputs must remain equivalent where the product promises determinism.

## Detailed views

- [C4 model](docs/architecture/c4.md)
- [Module boundaries](docs/architecture/modules.md)
- [Runtime flows](docs/architecture/runtime-flows.md)
- [Database ERD](docs/architecture/database-erd.md)
- [Context Fabric](docs/context-fabric.md)
- [Workspace Operating Model](docs/guides/workspace-operating-model.md)
- [Graph Model](docs/guides/graph-model.md)
- [Retrieval & Context Engineering](docs/guides/retrieval-context-engineering.md)
- [Threat model](docs/security/threat-model.md)
- [Architecture decisions](docs/adr/)
- [Current product status](docs/status.md)
- [Quality: what has been measured](docs/quality.md)
