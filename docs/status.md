# Product status

Architecture Knowledge Platform (AKP) is pre-1.0 software under active development. It is a governed, local-first context workspace for software teams and their coding agents: approved knowledge lives as Markdown in a managed Git repository, and AKP connects it to sources, code, work items and team coordination with explicit authorization, revisioning and human review.

This page says what is on by default, what an operator can turn on, what is beta and where the limits are. The figures behind the defaults are in [quality](quality.md).

## Supported today

- Multi-vault spaces, path-scoped authorization, human, service and agent principals, and explicit revocation.
- Versioned Knowledge Profiles with validation, compatibility and impact analysis, activation and review-first interoperability.
- Team Context sessions with pinned revisions, work claims with lease and fencing, structured handoffs, offline snapshots and governed promotion of findings.
- A history of the project: what was done and why, written by each assistant as it works, whose decisions go to review.
- A first-party Software Delivery Workspace Profile covering work, software, decisions, incidents, builds, deployments and tests.
- Read-only vault import, immutable source ingestion from the browser, CLI or API, and structured document extraction with OCR.
- Exact, alias and lexical retrieval by default; multilingual search by meaning, with a small local model that `.env.example` turns on; an optional entity graph (beta); typed graph traversal for impact analysis; code traversal; bounded ContextPackets and cited answers. Searches with slips are understood, also in the other language.
- A map of each repository, made on the computer that has it and sent without its source: symbols and their uses, paths, what a change reaches and its tests.
- Append-only bi-temporal truth, point-in-time queries, support validation and suppression of stale derived state before ranking.
- Git-backed proposals, review, validation, publication and rollback, with team policies that decide what agents and people may approve.
- Continuous Assurance for grounding, freshness, contradictions and access boundaries.
- Read connectors for Jira Cloud, Linear and GitHub, and governed write-back to them (off by default).
- Bounded federation between nodes with remote provenance, scope and version checks and partial-result semantics.
- Role-aware model routing with residency and cost policies that fail closed.
- A Web console in Spanish and English, an HTTP API, a CLI and an MCP server over the same application rules.
- OpenTelemetry instrumentation, audit export, backup and restore, and reproducible evaluation tooling.

## Capabilities

**Default** is on in an installation that configures nothing. **Optional** works and stays off until an operator or an administrator turns it on. **Beta** is optional, with a narrower or weaker result.

### Search and answers

| Capability                            | Availability                                                                      | Good to know                                                                                                                                                       |
| ------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Search by identifier, alias and words | Default                                                                           | Combined by rank, with a slight preference for concise documents (`hybrid.documentLengthPrior`)                                                                    |
| Search by meaning, across languages   | Optional (`AKP_VECTOR_ENABLED`)                                                   | Runs on the server's processor                                                                                                                                     |
| Reading of the first passages         | Optional (`AKP_PASSAGE_READER_ENABLED`); on in `.env.example` and the team node   | Orders better, confirms where it reads the answer (`AKP_PASSAGE_READER_CONFIRMS`) and takes back doubtful confirmations. Adds about two seconds on a laptop        |
| Models of a base: meaning and order   | Optional, chosen for each base                                                    | The ones that come with AKP, those of Ollama, or a service with your key ([guide](guides/retrieval-context-engineering.md#hosted-models-for-the-search-of-a-base)) |
| Query router                          | Default                                                                           | Only adds channels; never takes away the exact and lexical ones                                                                                                    |
| Translation of the question           | Optional (`AKP_QUERY_TRANSFORM_PROVIDER`); on in `.env.example` and the team node | Between Spanish and English, with a small model that runs here; another language needs a chat model. Each base can turn it off                                     |
| History of the project                | Default                                                                           | Written by assistants, found by its words, never approved by itself ([ADR 0012](adr/0012-project-history.md))                                                      |
| Answers with exact citations          | On; written by each person's assistant, a local model or a paid service           | Every statement cites its passage and is checked before it is shown                                                                                                |
| Search at a past date                 | Default, for requests that send `asOf`                                            | Only over published knowledge                                                                                                                                      |
| Document relations                    | Default for impact, navigation, replacements and conflicts                        | They do not order ordinary searches                                                                                                                                |
| Entity graph                          | **Beta**, per base (`hybrid.entityGraph`)                                         | Needs a model that extracts relations, and a person who approves them                                                                                              |
| Overview answers                      | **Beta**, per base (`overview.enabled`)                                           | Not recommended yet: they decline to answer too often                                                                                                              |
| Evidence Reader                       | Optional (`AKP_EVIDENCE_READER_*`), also per space                                | A local 7B model is too slow for people who wait                                                                                                                   |
| Reordering with BGE                   | On in the example and the team node (`AKP_BGE_RERANK_ENABLED`)                    | The right passage first far more often, for some three seconds more in each search                                                                                 |
| Words with slips or without accents   | Default; `exactWords` turns it off for a search                                   | Says what it corrected; identifiers, code and quoted phrases are never changed ([decision](adr/0011-words-roots-and-slips-in-search.md))                           |
| Suggestions while typing              | Default, in the console and `/v1/search/suggestions`                              | Only from what the person can read                                                                                                                                 |
| Search by image of pages and figures  | On in the example, the container image and the team node (`AKP_VISUAL_ENABLED`)   | Finds drawings, photographs and pages that could not be read ([decision](adr/0008-visual-page-retrieval-channel.md))                                               |
| Code maps                             | Per project, once someone sends its map                                           | See the [guide](guides/code-context.md)                                                                                                                            |
| Federation with other nodes           | Optional                                                                          | Bounded, and with each node's own rules                                                                                                                            |

### Documents

| Capability                                                 | Availability                                               | Good to know                                                                                    |
| ---------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Text, Markdown, HTML, PDF, Word, PowerPoint, Excel, EPUB   | Default                                                    | What cannot be read whole goes to review with the reason                                        |
| OCR of scans and images (RapidOCR; Tesseract by choice)    | Default                                                    | Page by page, and says how each one was read ([decision](adr/0010-reading-pages-one-by-one.md)) |
| Second look at the pages not read well and at the drawings | Needs a model for the "Image reader" task, or an assistant | It corrects beside what was read, never over it                                                 |
| Tables and complex layouts (Docling)                       | Optional (`docling` or `docling-cpu`)                      | The only one that gives the cells of a table                                                    |
| Description of images                                      | Optional (`AKP_VISION_ENDPOINT` or a model of the space)   | Marked as generated; can be taken out in review                                                 |
| Transcription of audio and video                           | Optional (`AKP_TRANSCRIPTION_ENDPOINT`)                    | Its quality has not been measured                                                               |
| Proposal of the kind of document                           | Optional (`DOCUMENT_CLASSIFIER` role)                      | A reviewer accepts or changes it                                                                |
| Warning of planted instructions                            | Optional (`SOURCE_SCREENING` role)                         | Agents do not receive flagged documents by default                                              |

### Team, identity and connections

| Capability                                   | Availability                                      | Good to know                                                                                                                                                                 |
| -------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in with a password                      | Default                                           | An API token never opens a Web session                                                                                                                                       |
| Sign-in with the company (OIDC)              | Optional (`AKP_OIDC_ISSUER`)                      | Tested against a test provider                                                                                                                                               |
| People create their own account              | Optional (`AKP_SIGN_UP=open`)                     | Not beside a company sign-in                                                                                                                                                 |
| Organizations, spaces, bases and invitations | Default                                           | An invitation works once and expires                                                                                                                                         |
| Agents of each member                        | Default                                           | Never with more permission than their person                                                                                                                                 |
| Claims, handoffs and sessions                | Default                                           |                                                                                                                                                                              |
| Team policies, per base and per agent        | Default, with cautious values                     | Changed in "Políticas del equipo"                                                                                                                                            |
| Reading Jira Cloud, Linear and GitHub        | Optional                                          | Checked with real test projects ([connectors](guides/connector-contract.md))                                                                                                 |
| Writing to Jira Cloud, Linear and GitHub     | Optional; starts by only showing what it would do | Each write needs approval unless the policy allows it. Claims that move a ticket and the creation of issues were checked with real test projects; merging was only simulated |
| Models of outside services                   | Optional, with your key                           | A key goes only to the official address of its service                                                                                                                       |

## Defaults and optional capabilities

The platform is conservative by default. Optional model, vector and document-intelligence providers are never enabled silently. Provider endpoints and credentials are deployment configuration, not source content, and a provider may be available without being the default.

Graph, vector and model enhancements never override authorization, lifecycle, temporal validity or support checks. An optional channel that cannot satisfy those boundaries is left out of the result or reported as degraded.

Imported vaults and connector payloads are external inputs. Curation for a particular source belongs in explicit profiles, connector mappings or fixtures and never changes generic platform behaviour.

## Limits of the product

These limits are part of what AKP is today:

- The vendor-specific live connectors are limited to Jira Cloud, Linear and GitHub issues and pull requests. Their read adapters were verified live against sandbox projects; CI covers them with simulated providers. Linear supports its signed webhook path; Jira Cloud and GitHub are polling-only. An ambiguous point-read absence withholds the projection from every serving path (lifecycle `WITHHELD`, content kept and rechecked) instead of treating it as a deletion; Linear trashed or archived issues and GitHub 410 deletions become tombstones, and Jira declares deletion propagation `NONE`. Write-back is off by default on every provider.
- Document communities, PageRank over documents and the GLOBAL and DRIFT retrieval modes were measured and removed, but the registered public product corpus is small; those measurements do not establish what such channels would do on a broad corpus.
- The code map ties uses to types only in the languages whose types AKP reads; in the rest it goes by names and leaves uses out. Every map lists what it could not read, and no completeness is claimed for reflection, generated names or calls between repositories.
- Federation proves bounded node discovery, remote query, provenance, scope enforcement, timeout and circuit behaviour and a real two-node path. It is not a claim of multi-region high availability or globally replicated control-plane consensus.
- Late-interaction retrieval is not retained as a production channel. No latency, storage or quality advantage is claimed for a channel that was not adopted.
- Optional model and document providers depend on the environment. An unavailable optional provider stays explicitly degraded or unproven; it never becomes a synthetic pass.

## Operational limits

- Requests are limited by minute for each person, each agent and each address without a valid credential (`AKP_REQUESTS_PER_MINUTE`, 600 by default); sign-in and account creation have stricter limits of their own. Each API process counts on its own. This is no protection against a flood from many addresses, which belongs in the proxy or the network.
- The default deployment is local-first and binds services to loopback. Exposure to hostile multi-tenant or internet traffic needs additional deployment controls.
- Authorization is enforced in the application layer; database row-level security is not the primary isolation boundary.
- Web sign-in is interactive only (local password or OIDC). Backup encryption, remote replication, WORM storage, multi-factor authentication beyond an OIDC provider's, and public-edge hardening are deployment responsibilities.
- Federation covers bounded team and organization nodes, not multi-region high availability or global consensus.
- The registered public evaluation corpora are small and do not establish general retrieval or agent superiority.
- Personalized PageRank runs only inside the optional entity graph channel, bounded and per request.
- Quality of optional retrieval, model and extraction providers depends on the provider and the corpus; comparisons that were not run stay unmeasured.
- Human review is the authority for canonical publication; generated content and provider responses are untrusted until validated and approved.

## Verification

Every change passes formatting, contract, documentation, repository hygiene, retrieval generality, type, lint, unit and package boundary checks, the PostgreSQL integration suites on fresh databases, a browser end-to-end test with an accessibility scan, the MCP and runtime verifications, the extractor checks, a secret scan, a dependency audit and an SBOM. Maintained workflows add semantic retrieval, document intelligence, Team Node topology, concurrency, resilience, scale, federation, recovery and release assurance. How to run them is in [CONTRIBUTING](../CONTRIBUTING.md) and the [local operations runbook](runbooks/local-operations.md).

For the operating model see the [Workspace Operating Model](guides/workspace-operating-model.md); for setup and operations, [Operations and Recovery](guides/operations-recovery.md); for trust boundaries and residual risks, the [threat model](security/threat-model.md).
