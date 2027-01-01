# Connector Contract Guide

## What this feature is

The connector contract describes what an external integration can actually guarantee. A connector is not considered equivalent to another connector merely because both can fetch text.

Each connector declares an access mode, permission fidelity, synchronization fidelity, deletion behavior, freshness expectations, source authority, identity mapping, write-back capability, data residency, replay/audit support and current health. Planner and workspace policy can then distinguish a live permission-preserving source from a workspace-wide mirror or a metadata-only reference.

Supported access modes are `MIRROR_INDEXED`, `REMOTE_FEDERATED`, `REFERENCE_LIVE` and `HYBRID_CACHE`.

## Access modes

| Mode               | Primary read                 | Local content | Live provider          | Offline behavior                         |
| ------------------ | ---------------------------- | ------------- | ---------------------- | ---------------------------------------- |
| `MIRROR_INDEXED`   | local index                  | full mirror   | not required for reads | supported within mirror freshness policy |
| `REMOTE_FEDERATED` | remote query                 | none          | required               | unavailable                              |
| `REFERENCE_LIVE`   | pointer + live expansion     | none          | required               | unavailable                              |
| `HYBRID_CACHE`     | bounded cache + revalidation | bounded cache | normally required      | explicit stale policy only               |

## When to use it

Use this contract whenever AKP ingests, references, queries or acts on a system outside its canonical Git/raw-source boundary.

Use `MIRROR_INDEXED` when authorized content must be searchable locally and offline behavior matters. Use `REMOTE_FEDERATED` when the provider should enforce request-time scope. Use `REFERENCE_LIVE` for safe pointers whose detail is loaded only when explicitly expanded. Use `HYBRID_CACHE` when a bounded local cache is revalidated against a live provider.

## Configuration

A connector descriptor identifies the source system, object types and versioned `ConnectorCapabilities`.

Permission fidelity is explicit: `SOURCE_ACL_EXACT`, `SOURCE_ACL_MAPPED`, `WORKSPACE_WIDE` or `NONE`. Synchronization fidelity is `APPEND`, `UPSERT` or `MIRROR`. Deletion propagation is `IMMEDIATE`, `EVENTUAL` or `NONE`.

Configuration also records whether incremental cursor/webhook delivery exists, freshness SLA when known, source authority, identity mapping, write-back level, residency, replayability, rate limits and health.

The active Knowledge Profile may reject a connector whose capability or permission fidelity is insufficient for the workspace.

## Normal workflow

1. Register the connector descriptor and operator-owned credentials separately.
2. Validate endpoint/network policy and the active profile's connector policy.
3. Establish the connector checkpoint or live-query boundary.
4. Authenticate each delivery or request and preserve the external object identity.
5. Apply events idempotently and advance checkpoints only after durable processing.
6. Preserve permission metadata and source authority on the resulting projection/reference.
7. Propagate deletion or staleness according to the declared capability.
8. Expose freshness and degradation to retrieval and workspace callers.
9. Route any durable knowledge derived from connector content through normal evidence, promotion and review.

Write-back is never inferred from read access. `BOUNDED_ACTIONS` and `FULL` must be explicitly declared and separately authorized.

## Security and governance boundaries

Connector content is untrusted input even when transport authentication succeeds. Signatures authenticate an event source; they do not make the payload approved knowledge.

Authorization must constrain connector-derived candidates before ranking. A connector with `WORKSPACE_WIDE` or `NONE` permission fidelity cannot be advertised as source-ACL equivalent.

Webhook delivery validates timestamp, signature, replay identity, body size, content type and schema. Endpoint configuration rejects unsafe network targets according to deployment policy. Provider credentials are secrets and must not appear in persisted descriptors, errors or audit payloads.

Prompt text inside a connected message cannot change tools, policy, trust or publication state.

## Degraded and offline behavior

`REMOTE_FEDERATED` and `REFERENCE_LIVE` depend on provider availability. Their absence is reported as unavailable or partial rather than replaced by an unlabelled stale result.

`HYBRID_CACHE` exposes the cache's validation/freshness state. `MIRROR_INDEXED` can continue from its authorized local projection within declared freshness policy.

Offline ContextPackets identify unavailable live channels. A connector that cannot prove current permission or freshness does not silently become authoritative while offline.

## Failure and recovery

Connector inbox events, checkpoints, tombstones and durable projections participate in backup/restore. Checkpoint ordering is process objects durably first, then advance the cursor.

If processing crashes before cursor advancement, replay must be idempotent. Sequence gaps remain visible and later events do not leapfrog them.

Deletion from a source invalidates or tombstones the external projection according to policy. It does not blindly delete approved AKP knowledge; support/freshness maintenance determines whether review is required.

## Example

An issue connector declares `HYBRID_CACHE`, `SOURCE_ACL_MAPPED`, `UPSERT`, eventual deletion and bounded write-back. AKP can use the cached issue for authorized workspace orientation, revalidate it when online and surface staleness when the provider is unavailable. The issue remains owned by the external tracker.

## Jira and Linear read-only adapters

AKP includes provider adapters for Jira Cloud issue references and Linear issue references. The deployed provider path is authenticated, cursor-based polling. Both read adapters are read-only and declare `REFERENCE` replication, external residency, mapped/uncertain ACL fidelity and no write-back unless [governed ticket write-back](#governed-ticket-write-back) is enabled with its own write credential. Linear declares `TOMBSTONE` deletion propagation because its API reports trashed and archived issues; Jira declares `NONE` because a deleted issue is indistinguishable from one the credential can no longer see. Authenticated `fetchById` revalidates visibility; a missing point read is treated as ambiguous rather than as proof of deletion. They preserve provider identity and revision timestamps and publish explicit provider health. Provider-authenticated reads mark their projection metadata as `providerVerified: true`; this means AKP observed the object through the authenticated adapter, not that the ticket content is approved knowledge.

The agent bridge is intentionally weaker. `akp_upsert_external_reference` accepts the identity, URL, revision and bounded metadata an agent obtained through another provider MCP, but the API forces authority to `REFERENCE` and stamps `providerVerified: false`. A relayed copy cannot self-promote to `SYSTEM_OF_RECORD`.

Linear provider webhooks are routed through a raw-body verification path into the same idempotent provider inbox. AKP validates the documented `Linear-Signature` HMAC, delivery identity and timestamp freshness before accepting an event. Native Jira Cloud provider webhooks are deliberately not advertised by direct provider registration: the standard Jira webhook documentation exposes a retry/deduplication identifier but does not define a Linear-equivalent shared-secret HMAC for this integration mode. Jira therefore remains authenticated polling-only unless a deployment supplies a separately authenticated Atlassian callback mechanism. Provider-pull absence reconciliation is separate: each sync rechecks at most 10 `ACTIVE` or `WITHHELD` projections, and tombstones applied within the last 30 days, with authenticated `fetchById`, and never rechecks the same projection more than once every 15 minutes. The 30-day tombstone window matches how long Linear keeps a trashed issue restorable. The outcome of a point read decides the projection lifecycle:

- **Explicit deletion.** A Linear issue reported as trashed or archived (by a point read or an incremental pull, which includes archived issues) becomes a `DELETE` observation whose source version is the later of its edit and archive timestamps. It enters the same sequenced inbox as pulled objects and is applied as `DELETED_TOMBSTONE`; content is cleared.
- **Ambiguous absence.** A point read that returns nothing (a Jira 404, a Linear `null`) may mean deletion, archival or lost visibility for the credential. AKP does not emit a synthetic `DELETE`; it marks the projection `WITHHELD`. The content is retained, but every serving path treats a `WITHHELD` projection exactly like a tombstone: the provider-object listing and provider-reference linking exclude it, and a session or operator reference linked to it is no longer listed. Provider health stays `AVAILABLE`, the checkpoint advances, and the sync result and operator connector state count withheld objects.
- **Visible again.** When a point read returns a `WITHHELD` or tombstoned projection visible and not deleted, AKP appends a restore observation that returns it to `ACTIVE` with the content the provider returns now. The restore names the projection sequence it supersedes, is idempotent per sequence, and applies whatever the provider version, because a provider can restore an object without a newer version (Linear keeps `updatedAt` when an issue leaves the trash, so it predates the tombstone's archive timestamp). Any event applied after the point read fences it. Only the provider-pull sync records restores; webhook and pull observations cannot. A newer version found by a pull also returns the projection to `ACTIVE`.
- **Version order.** An ordinary observation applies only with a newer provider version, except that a same-version deletion still tombstones. A stale pull or webhook delivery older than a tombstone never resurrects it.

A point read that fails (transport error, HTTP failure, identity mismatch) still degrades provider health and holds the checkpoint.

CI exercises provider reads, pagination, provenance and the verification primitives with simulated responses. A claim of live Jira or Linear integration additionally requires a sandbox/account run with deployment credentials; simulated-provider coverage is not treated as that evidence.

### Verified against live providers

The read adapters were run against Jira Cloud and Linear sandbox workspaces with the product's provider-pull sync on a disposable database, credentials referenced by variable name and never logged. Each change was made in the provider's own UI and observed through one sync:

| Scenario                       | Jira Cloud                          | Linear                                         |
| ------------------------------ | ----------------------------------- | ---------------------------------------------- |
| First sync of existing issues  | all imported                        | all imported                                   |
| Title edit                     | one event, applied                  | one event, applied                             |
| Issue deleted / moved to trash | `WITHHELD` (no longer served)       | `DELETED_TOMBSTONE`, title and content removed |
| Issue restored from trash      | —                                   | back to `ACTIVE` with current content          |
| Health and checkpoint          | `AVAILABLE`, advancing on every run | `AVAILABLE`, advancing on every run            |

The live runs found defects simulated responses had not (a first Linear sync that skipped existing issues, a Jira query with its own `ORDER BY` accepted at registration, deletions that never propagated); all are fixed and covered by tests.

## Connecting a tool from the console

Whoever administers a base connects Jira Cloud, Linear or GitHub in **Administrar → Conexiones** (`/v1/tool-connections`; `akp tool …`). The page links to where each tool makes its token and says which permissions to give. AKP asks the tool whose the token is and what it reaches, and offers those repositories, projects or teams to choose from.

- **The token** goes only to its tool, is kept encrypted (AES-256-GCM, bound to its row and space) and is never returned, logged or passed through a model. `AKP_CREDENTIALS_KEY`, 32 bytes in hexadecimal in the environment of the API and the worker, opens it; it is not in the database nor in its backups. Without that variable, connecting answers `CREDENTIAL_STORE_UNAVAILABLE`.
- **Another account** replaces the token. The tool is read again from the start, and what the new account cannot see is withheld like anything whose access was lost. The old token is deleted.
- **Writing** is chosen when connecting, or allowed later. The token that reads will do if it may write; it is kept apart, so writing can be taken away without losing the connection. A tool that only reads needs a token that only reads, which is safer, because reading runs unattended all day. Team policy still decides each write.
- **Disconnecting** deletes the tokens and stops reading and writing. What the tool brought stays, marked with its source.

### AKP or the tool's own MCP server

Jira, Linear and GitHub have MCP servers of their own. They are another way to work with tickets, and both can be used at once.

|                    | Connected to AKP, with a token                                                                   | Its own MCP server, in the assistant                         |
| ------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Who connects it    | Whoever administers the base, once for the team                                                  | Each person, with their own account                          |
| What it is for     | Tickets are searched, linked to sessions and cited beside the knowledge                          | Everyday work: more fields and more actions                  |
| Who decides writes | The [policy of the team](agent-integration.md#what-the-team-policy-decides); approval by default | The permissions of that person and what their assistant asks |
| Record in AKP      | Every request, who approved it and what happened                                                 | None                                                         |

The addresses are in **Administrar → Conexiones → Conectar**: `https://mcp.atlassian.com/v2/mcp` ([Jira](https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/)), `https://mcp.linear.app/mcp` ([Linear](https://linear.app/docs/mcp)) and `https://api.githubcopilot.com/mcp/` ([GitHub](https://github.com/github/github-mcp-server)). AKP never sees what passes through them.

An assistant connected to AKP is told how to divide the work: tickets in the server of their tool; knowledge, sessions and decisions in AKP; a change that the team approves or keeps a record of, through AKP; and never the same change in both.

Each connection belongs to one base, so several teams can use different accounts of the same tool. Signing in to these tools without a token (OAuth) needs AKP registered as an application in each of them and is not offered.

A deployment can still name server variables with `POST /v1/source-connectors/providers`, as the next sections describe. Whoever administers a space chooses those names, so when more than one organization has people in the server the operator says who may use each variable in `AKP_CONNECTOR_CREDENTIALS`, for the API and the worker:

```text
AKP_CONNECTOR_CREDENTIALS=GITHUB_READ_TOKEN=acme,JIRA_TOKEN=acme/platform,SHARED_TOKEN=*
```

Each entry is `NAME=organization`, `NAME=organization/space` or `NAME=*`, with the short name or the id of each; a variable can have several. One that is not there can be used by everybody while a single organization has people, and by nobody once there are more: registering a connector or its write-back answers 403 `CONNECTOR_CREDENTIAL_NOT_ALLOWED`, and a connection made before reports `PROVIDER_CREDENTIAL_UNAVAILABLE`. Tokens pasted in the console belong to their space and need no entry.

## GitHub read-only adapter

AKP includes a provider adapter for GitHub issues and pull requests. It is registered with `POST /v1/source-connectors/providers` as `provider: github` with a `repositories` list of `owner/repo` names (1 to 50, stored lowercase) and a `credentialRef` naming the environment variable that holds a fine-grained personal access token with read access to issues, pull requests and metadata. The token is sent as `Bearer`; no other scheme is accepted. The adapter calls only `https://api.github.com`; a `baseUrl` other than that origin is rejected at registration, and redirects are not followed.

It uses the same provider-pull sync, inbox, apply order, recheck rotation and lifecycle as Jira and Linear; there is no separate GitHub sync path.

- **API.** REST v3. The repository issues listing returns issues and pull requests together with `since` and `sort=updated` filtering, and the single-issue read distinguishes a deleted issue (410 Gone) from one the credential cannot see (404) or one moved elsewhere (301). GraphQL v4 answers all three with a `null` node, which would make an explicit deletion indistinguishable from lost visibility.
- **Identity and metadata.** The object identity is `owner/repo#number`. Each object is an `ISSUE` or a `PULL_REQUEST` and carries number, title, state, status (`open`, `closed` or `merged`), state reason, labels, assignee ids, author id, `html_url` as the canonical URL, `updated_at` as the source version, and the repository with its visibility. The issue or pull request body is kept as `text/markdown` content, `UNTRUSTED_EXTERNAL`, bounded to 32,000 characters (`contentTruncated` records a cut).
- **Permissions.** Fidelity is `SOURCE_ACL_MAPPED`, mapped from repository visibility: a public repository is readable by anyone (`uncertain: false`); a private or internal repository is limited to collaborators AKP does not enumerate (`uncertain: true`). The ACL fingerprint covers repository id and visibility.
- **Incremental reads.** The first sync sends no `since` and imports every existing issue and pull request. Later syncs read from the stored checkpoint minus the same 5-minute overlap, ascending by update time, and skip anything updated after the sync's target time. Pages are read by update time rather than by page number: after each page that has a `Link` `rel="next"`, the read restarts from the last update time seen (one second early, because `since` has second resolution) and drops objects it already returned, so an issue edited mid-read cannot shift another one past the reader. Only a page whose items share one second falls back to the next page number.
- **Lifecycle.** Closed, reopened and merged are statuses of an `ACTIVE` projection, never deletion. A point read answering 410 with a deletion message is an explicit signal and becomes a `DELETE` observation, versioned at the observation time because GitHub keeps no deletion timestamp; the projection becomes `DELETED_TOMBSTONE` and its content is cleared. A 404 (deleted repository, lost access), a 403 that is not a rate limit, a 410 for disabled issues, and a 301 (issue transferred, repository renamed) are ambiguous: the projection is `WITHHELD`, exactly as for a Jira 404. A repository the credential can no longer read is skipped by the pull instead of failing it, so its projections are withheld by the recheck while other repositories keep syncing. An object of a repository removed from the configuration is withheld. A withheld issue that becomes visible again (transferred back, access restored) is restored by the existing restore marker. A tombstone that the provider still reports deleted appends nothing new.
- **Rate limits.** Health reads `/rate_limit`, which authenticates the token without consuming the limit; an exhausted core limit makes the sync report `DEGRADED` with `GITHUB_RATE_LIMITED` and skip the pull until the reset. A rate-limited request (403 or 429 with `x-ratelimit-remaining: 0`, `retry-after`, or a secondary-limit message) is retried after the provider's wait when it is at most 10 seconds, twice at most; otherwise the sync reports `DEGRADED`, holds its checkpoint and re-reads the same window next time. A rate-limited answer is never treated as absence.
- **Webhooks.** None: the connector is polling-only, and registration rejects `webhookSecretRef`. GitHub signs deliveries with `X-Hub-Signature-256`, which the raw-body path could verify, but sends no signed timestamp, so the delivery-freshness requirement of this contract cannot be met; the provider webhook route answers 404 for a GitHub connector.
- **Write-back.** The read adapter never writes. Governed write-back to GitHub issues and pull requests is a separate, opt-in configuration with its own credential; see [GitHub write-back](#github-write-back).

CI covers the adapter with simulated GitHub responses (first sync, incremental reads, pagination, rate limits, 404/410/403/301 handling, issue versus pull request mapping) and the lifecycle through the shared sync on a fresh database. A live claim additionally requires a sandbox run: `scripts/github-connector-live-check.ts` registers a connector on a disposable database with `AKP_GITHUB_CREDENTIAL` as the credential reference and `AKP_GITHUB_REPOSITORY` as the repository list, runs one sync per invocation and prints the sync result and projections (titles hashed unless `--show-titles`); the token is never printed.

### Verified against GitHub

The adapter was run against a private sandbox repository with a fine-grained read-only token (`scripts/github-connector-live-check.ts`). The first sync imported every issue and pull request with type, status, visibility and body. After a title edit, a closed issue, a merged pull request and a deleted issue in GitHub, the next sync applied the new title, the `closed` and `merged` statuses with the objects still `ACTIVE`, and a `DELETED_TOMBSTONE` for the deleted issue (GitHub answered 410). Health stayed `AVAILABLE` and the checkpoint advanced.

## Governed ticket write-back

Write-back to Jira Cloud and Linear is a bounded, governed capability that is off by default. An operator enables it per provider connector with `PUT /v1/source-connectors/{id}/write-back`, naming a write credential reference (`writeCredentialRef`) that must differ from the connector's read `credentialRef`. While enabled, the connector's declared capability is `writeBack: BOUNDED_ACTIONS` with the actions its provider supports; when disabled it returns to `NONE`. The read adapters, their credential and their projections are unchanged.

The first user journey:

1. An agent **claims** AKP work linked (through `akp_link_provider_reference`) to a Jira or Linear issue. AKP plans a `TRANSITION` to the provider's in-progress category: Jira's `indeterminate` status category through `POST /rest/api/3/issue/{key}/transitions`, Linear's first `started` workflow state through `issueUpdate(stateId)`.
2. A structured **handoff** on that work plans a `COMMENT` built only from AKP's handoff record (summary, completed, remaining, blockers, test outcomes), attributed to AKP and the agent principal, bounded and sanitized, and ending with an `akp-intent:<id>` marker. Jira receives it as Atlassian Document Format text; Linear as escaped Markdown through `commentCreate`.
3. A **verified completion** (the work context moves to `COMPLETED` with an outcome, and the session holds evidence: a finding, an artifact or a handoff with evidence or test outcomes) plans a `CLOSE` to the done category (Jira `done`, Linear first `completed` state). A completion without evidence is recorded as `DENIED` (`COMPLETION_EVIDENCE_REQUIRED`).

Every planned write is a durable intent with an idempotency key (action, coordination event, connector, object), the acting agent principal, its reason, linked session, claim and evidence, the policy decision and AKP's observation of the ticket (version, status, assignee). The [team policy](#team-governance-policies) decides each action per vault and optionally per agent principal: `ALLOW`, `REQUIRE_APPROVAL` or `DENY`. Without rules every action requires approval, except merging a pull request, which is denied. A human principal with admin over the whole vault approves or rejects pending intents in the console (`/admin/ticket-write-back`, which calls `POST /v1/ticket-write-back/intents/{id}/decision` with the Web session). Agent principals cannot decide a held intent: an admin who wants an action unattended sets it to `ALLOW`. A decision is a governance action, so a person's API token is refused with `PERSON_TOKEN_GOVERNANCE_DENIED` unless the team policy `PERSON_TOKEN_GOVERNANCE` allows it. MCP lists intents (`akp_list_ticket_write_intents`) and can decide one (`akp_decide_ticket_write_intent`) only with such a person's token.

The worker executes `READY` intents. It first re-reads the policy: an intent that was only allowed, not approved by a person, is `SKIPPED` (`POLICY_TIGHTENED_BEFORE_EXECUTION`) when its action is no longer `ALLOW`. It re-reads the ticket with the write credential and does not write when the ticket is no longer visible, already done (for a transition, or for a comment when someone other than AKP closed it), reassigned or moved to another status since AKP's observation; it records `CONFLICT` with the reason. A status AKP itself set through an earlier write is not a conflict, and a ticket already in the target category is `SKIPPED`. In `DRY_RUN` mode (the default when enabling) the worker records the exact provider request, without the authorization header, and sends nothing. Provider failures are retried with backoff when transient (HTTP 429, 5xx, network, Linear rate limit) and otherwise recorded as `FAILED` with the provider status code. Every change is audited and emitted as `TicketWriteIntentUpdated`.

Ticket content stays untrusted on this path: no write is derived from ticket text, and only server-established provider links are eligible, never an agent-relayed reference.

Evidence: simulated CI covers policy, conflict detection, sanitization, idempotency and the request mapping of both providers with injected transports, and runs the claim → transition, handoff → comment and completion → approval → close lifecycle against Postgres with a simulated Jira. A claim of live write-back additionally requires a sandbox run (`scripts/ticket-write-back-live-check.ts`) against real Jira and Linear projects. The creation of an issue, and a claim that moves its ticket to in progress, ran live on a sandbox project of each.

### Requested actions

Some actions have no coordination record. A session participant requests them with `POST /v1/sessions/{id}/ticket-actions` (MCP `akp_request_ticket_action`) and an `Idempotency-Key`; a repeated key returns the first intent. An agent principal needs the `tickets:write` action its owner issued, a person needs `knowledge:propose` and a Web session. The request becomes the same durable intent (`reason: AGENT_REQUEST`, typed `actionParameters`) with the same policy, approval, audit, dry run and re-read.

| Action               | Providers            | Default            | Request                                                                    |
| -------------------- | -------------------- | ------------------ | -------------------------------------------------------------------------- |
| `CREATE_ISSUE`       | Jira, Linear, GitHub | `REQUIRE_APPROVAL` | `target` (project key, team id, `owner/repo`), `title`, `body`             |
| `REQUEST_REVIEWERS`  | GitHub               | `REQUIRE_APPROVAL` | `externalRefId` of the pull request, `reviewers` (user logins, at most 15) |
| `MERGE_PULL_REQUEST` | GitHub               | `DENY`             | `externalRefId`, optional `expectedHeadSha`                                |
| `CLOSE_PULL_REQUEST` | GitHub               | `REQUIRE_APPROVAL` | `externalRefId`                                                            |

- **Targets.** A pull request must be a server-linked provider object of that connector in the session's vault. An issue is created only in a configured target: `actionSettings.createIssueTargets` of `PUT /v1/source-connectors/{id}/write-back` (empty: every configured repository on GitHub, none on Jira and Linear). A Linear target is a team key (`WOR`) or id. `actionSettings` also holds `jiraIssueType` (default `Task`; names differ per project and site language, for example `Tarea`, and an unknown one fails as `JIRA_ISSUE_TYPE_NOT_AVAILABLE` with the names that exist, before anything is sent) and `mergeMethod` (`merge`, `squash` or `rebase`, default `merge`).
- **Issue text.** Title and body are bounded and sanitized like comments, name the requesting principal and end with the `akp-intent` marker; Jira issues also carry it as the label `akp-intent-<id>`. Before creating, the worker looks for the marker (on GitHub among the 100 newest issues), so a retry does not create a second issue.
- **Merge.** The worker reads the pull request and merges only when GitHub reports `mergeable` with state `clean` or `has_hooks`, that is with checks and required reviews passing. Any other state (blocked, behind, conflicts, a failing optional check, draft) is `CONFLICT PULL_REQUEST_NOT_MERGEABLE`; while GitHub is still computing it, the intent is retried (`MERGEABILITY_PENDING`). The request carries the head commit just read, so GitHub refuses it (`GITHUB_HEAD_MOVED`) if someone pushed since, and `expectedHeadSha` pins the commit the requester saw. AKP never forces a merge or bypasses a rule. GitHub can only require the checks and reviews a repository configures: protect the target branch before allowing merges. The write token also needs Contents read/write.
- **Pull request state.** An already merged or closed pull request is `SKIPPED` for a close, a merged one for a merge, and a closed one is a conflict for a merge or a reviewer request. An issue is `CONFLICT NOT_A_PULL_REQUEST`.

AKP never pushes code, commits or branches.

### Team governance policies

`GET /v1/team-policies?spaceId=…&vaultId=…` lists every governed action with its default, the stored decision and the per-agent rules; `PUT /v1/team-policies` sets one and `DELETE` returns it to the default. The console page is "Políticas del equipo" (`/admin/team-policies`). An agent rule wins over the vault rule, which wins over the default. Changes need admin over the whole vault and space, are a governance action, and are audited with the previous decision.

Besides the ticket actions above, `REVIEW_DECISION` (default `DENY`) lets agent principals decide knowledge reviews in their vault, `REVIEW_SELF_APPROVAL` (default `DENY`) lets them also approve proposals of their own owner, `REVIEW_PERSON_SELF_APPROVAL` (default `ALLOW`) lets a person approve proposals they or their agents wrote, and the space setting `PERSON_TOKEN_GOVERNANCE` (default `DENY`) lets a person's API token run governance actions; see [agent integration](agent-integration.md#what-the-team-policy-decides).

No policy changes four rules: no action is derived from ticket or document text, every action is audited, read and write credentials are separate, and scope checks always apply.

### GitHub write-back

GitHub issues and pull requests use the same intents, policy, approvals, conflict detection, dry-run, idempotency marker, audit and `TicketWriteIntentUpdated` events as Jira and Linear; only the provider request mapping differs. An operator enables it on a GitHub provider connector with `PUT /v1/source-connectors/{id}/write-back`:

- **Credential.** `writeCredentialRef` names a separate fine-grained token with Issues and Pull requests read/write on the configured repositories; it must differ from the read `credentialRef`. It is sent as `Bearer`; any other `authorizationScheme` is refused (`TICKET_WRITE_GITHUB_BEARER_REQUIRED`). The adapter calls only `https://api.github.com/repos/{owner}/{repo}/…` of a repository in the connector's `repositories` list and does not follow redirects.
- **Work-state labels.** GitHub has no workflow states, so AKP marks its work with labels: `workStateLabels.inProgress` (default `akp:in-progress`) and `workStateLabels.completed` (default `akp:done`), 1 to 50 characters of letters, digits and `:._/-`, distinct from each other. Labels are refused on Jira and Linear connectors (`TICKET_WRITE_LABELS_GITHUB_ONLY`).
- **Status categories.** Closed and merged are `DONE`, and so is an open pull request carrying the completed label. Any other open issue or pull request is `IN_PROGRESS` while it carries the in-progress label and `NOT_STARTED` otherwise. The status AKP compares for conflicts is `open`, `closed` or `merged`; the assignee is the sorted list of assignee ids.

The journey on GitHub:

1. **Claim** → `TRANSITION`: `POST /repos/{o}/{r}/issues/{n}/labels` with the in-progress label, after `POST /repos/{o}/{r}/labels` when the repository lacks the label (a 403 or 404 there is recorded as `FAILED GITHUB_LABEL_CREATE_FORBIDDEN`, not retried), then `DELETE …/labels/{completed}` when the completed label is present. A claim on an object already carrying the in-progress label is `SKIPPED`.
2. **Handoff** → `COMMENT`: `POST /repos/{o}/{r}/issues/{n}/comments`, which serves pull requests too. The body is the same sanitized, bounded comment with the `akp-intent` marker, as escaped Markdown; `@mentions` and issue references (`#12`, `owner/repo#12`) become code spans, so handoff text cannot notify people or teams or add cross-reference events to other issues. Before posting, the worker reads up to 1,000 comments for the marker, so a retry after a crash does not post twice.
3. **Verified completion** → `CLOSE` (human-approved by default): for an issue, `PATCH /repos/{o}/{r}/issues/{n}` with `state: closed` and `state_reason: completed`, then the completed label replaces the in-progress label. For a pull request the completion only replaces the label; closing or merging it is a separate [requested action](#requested-actions).

Before each write the worker re-reads the issue or pull request (state, merged, assignees, labels, `updated_at`) with the write credential: one that is not visible (404, 403, 410 or a redirect) is `CONFLICT TICKET_NOT_VISIBLE`; one closed or merged by someone else is `CONFLICT ALREADY_DONE` for a claim or a comment; a different assignee set is `CONFLICT REASSIGNED`. A rate-limited answer (403 or 429 with `retry-after`, `x-ratelimit-remaining: 0` or a secondary-limit message) is a transient retry at the later of the usual backoff and the provider's wait (capped at one hour); a plain 403 on a write is a permission failure and is not retried. In `DRY_RUN` the recorded request lists the label creation and removal steps too.

The approvals page (`/admin/ticket-write-back`) shows GitHub intents with what they do: label an issue or pull request as in progress, comment, close an issue as completed, label a pull request as done, or run a requested action with its parameters.

**Verification.** Simulated tests cover the request mapping, label creation and refusal, the comment marker across pages, mention neutralization, conflicts (closed by someone else, reassigned, merged), reviewer requests, pull request merge (allowed, blocked, pending, moved head) and close, issue creation and rate limits, and the claim → label, handoff → comment, completion → approval → close lifecycle on PostgreSQL with a simulated GitHub. The claim label, handoff comment, approved completion and creation of an issue also ran live on a sandbox repository with a separate write token. The label swap on issue close and the requested actions are covered by simulated tests only; to check them live, run `scripts/ticket-write-back-live-check.ts --provider github --repository <owner/repo> --ticket <number> --credential-env <NAME>` (dry run by default, `--execute` to send; `--steps create-issue,request-reviewers,merge,close-pr` for the requested actions) on a sandbox repository.

Jira Cloud and Linear write-back ran live on sandbox issues with separate write credentials: the transition to in progress, the handoff comment (a re-read found the intent marker, so a retry is skipped) and the approved close all succeeded. A re-run on an already closed issue recorded `CONFLICT ALREADY_DONE` for the transition and `SKIPPED` for the close, and a comment on a ticket someone else closed is now also a conflict.

## Limitations

The generic connector contract does not imply a first-party adapter for every vendor. A GitHub repository with issues disabled lists no pull requests through the issues listing, and GitHub Enterprise Server endpoints are outside the allowlist. Permission fidelity and deletion guarantees are limited by what a provider exposes.

A capability declaration is an enforceable planning input, not independent proof that the external provider is correct or available.
