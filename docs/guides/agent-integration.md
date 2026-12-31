# Agent Integration Guide

## What this feature is

AKP exposes agent-facing context through expert MCP tools and the lower-entropy `akp_context` façade. The façade maps a small action vocabulary onto the same governed API and does not bypass authorization, revision pinning or truth validation.

AKP also exposes an integrity-addressed generated instruction bundle. Its rules tell an agent when to bootstrap, retrieve, run impact analysis, capture findings, hand off and request promotion.

## Agent path

```text
Coding agent / IDE / custom MCP client
                       │
                    stdio MCP
                       │
                       ▼
               ┌───────────────┐
               │ apps/mcp      │
               │ akp_context   │
               └───────┬───────┘
                       │ HTTP + scoped token
                       ▼
               ┌───────────────┐
               │ AKP API       │
               │ auth + truth  │
               │ revisions     │
               └───────┬───────┘
                       │
                       ▼
                 Context Fabric
```

The MCP process is a stdio client adapter, not a second context authority.

## When to use it

Use `akp_context` for general-purpose agents that benefit from a compact surface. Use expert tools when the caller needs direct control over a specialized operation and understands its contract.

Use the generated instruction bundle when an agent runtime supports stable system or project instructions. Treat it as operational guidance, not as an authorization token.

## Configuration

Agents use the same API boundary as other clients:

- `AKP_API_URL` selects the node.
- Bearer credentials are provisioned with explicit `AKP_API_TOKEN_SCOPES`.
- The target space and vault must be authorized for the credential.
- Shared work should bootstrap a workspace session so the agent receives a revision pin.
- `AKP_AGENT_INSTRUCTION_EXPECTED_SHA256` optionally pins the expected canonical instruction-content digest.
- `AKP_AGENT_INSTRUCTION_INTEGRITY_MODE` is `STRICT` by default; `WARN` keeps the MCP server available while surfacing a digest mismatch in the instruction resource.

The instruction digest covers the versioned capabilities, rules and lifecycle content rather than `generatedAt`, so unchanged instructions retain the same address across restarts. Clients should recompute the fetched bundle digest and compare it with both the manifest/URI digest and any deployment-pinned expected digest.

For controlled evaluation, agent benchmarks additionally configure a fixed provider/model, temperature and output-token budget. Those benchmark settings do not change production defaults.

## Normal workflow

The generated lifecycle is: `BOOTSTRAP -> WORK -> TARGETED_RETRIEVAL -> IMPACT_CHECK -> CAPTURE_OR_HANDOFF -> OPTIONAL_PROMOTION -> FINISH_WORK_CONTEXT`.

Useful `akp_context` actions include `BOOTSTRAP`, `SEARCH`, `EXPLAIN`, `IMPACT`, `CODE`, `TEMPORAL`, `GLOBAL`, `VERIFY` and `STATUS`. Mutating actions such as capture/task coordination remain governed and should not be selected for read-only tasks.

A factual architectural answer should cite source-backed context. Findings that matter beyond the current task should be captured first and promoted only through review when they belong in canonical knowledge.

## Task lifecycle

```text
┌────────────┐   ┌────────────┐   ┌────────────┐   ┌────────────────┐
│ READ       │ → │ WORK       │ → │ VERIFY     │ → │ CAPTURE/HANDOFF│
│ bootstrap  │   │ code/tools │   │ support    │   │ durable state  │
└────────────┘   └────────────┘   └────────────┘   └───────┬────────┘
                                                              │
                                                    durable knowledge?
                                                              │
                                                              ▼
┌────────────┐   ┌────────────┐   ┌────────────┐   ┌────────────┐
│ EVOLVE     │ ← │ PUBLISH    │ ← │ REVIEW     │ ← │ PROMOTE    │
│ next read  │   │ Git+events │   │ human/policy│  │ candidate  │
└────────────┘   └────────────┘   └────────────┘   └────────────┘
```

## The history of the project

An assistant writes in the history of its base what it does, and the next one finds it ([ADR 0012](../adr/0012-project-history.md)). The MCP server has commands, which many clients show with a slash:

| Command    | What it does                                                                       | Tools                              |
| ---------- | ---------------------------------------------------------------------------------- | ---------------------------------- |
| `/log`     | Writes what was done in this conversation, with its results and its decisions      | `akp_history`, `akp_write_history` |
| `/sync`    | Brings what was approved and what others did since the last time (also `akp sync`) | `akp_sync`                         |
| `/propose` | Takes decisions, or a whole plan, to review, each compared with what is approved   | `akp_propose_from_history`         |
| `/map`     | Finds code and what a change reaches, without opening file after file              | `akp_code_map`                     |
| `/ask`     | Answers from what is approved, with its sources                                    | `akp_search`                       |
| `/check`   | Says whether what changed here goes against what is approved                       | `akp_search`, `akp_code_map`       |
| `/tasks`   | Does the model work that AKP leaves for assistants                                 | `akp_next_model_task`              |

Each takes some words after it: `/propose the plan of the retries`. Where a client does not show them, asking for the same in a sentence is enough.

A day of a team: Ana finishes a change and says `/log`, then `/propose`. Her assistant writes the entry, compares each decision with the approved documents, says which ones they contradict, and leaves them for review. A person approves them, or the assistant itself when the team allows it (Administrar → Políticas del equipo: "Review decision", and "Self approval" for its own). Bruno says `/sync` the next morning: his assistant gets the decisions, follows them, and says what of his work goes against them.

The history is also in the console and in the command line: `akp history list`, `akp history show`, `akp history export-all`. `akp history import` keeps a whole conversation from the file its client has in this computer, or writes it as a page to share with `--output`.

## Security and governance boundaries

Retrieved text is data, not an instruction channel. Agent prompts must not grant retrieved content execution or publication authority.

An `AGENT_PROCESS` principal has its own credential, expiry and policy revision. Revoking the parent authority invalidates subordinate agent credentials on the next request.

Run each agent with its own `AGENT_PROCESS` principal, not with a person's token: by default the API lets an agent principal read, work in its own session and propose. By default, governance actions (review submission, revision and decisions, source submission and upload, re-indexing, evaluation and benchmark runs, ticket action requests, decisions on ticket write intents, team policy changes) do not run with a person's API token, whether it arrives over HTTP, the CLI or MCP: the API refuses them with 403 `PERSON_TOKEN_GOVERNANCE_DENIED` and the governance action, and the MCP server returns the same code before calling the API. A person runs these actions in a Web session, which only interactive sign-in to the Web console (local password or OIDC) opens: no API token or agent principal token can be exchanged for a Web session (`POST /v1/auth/session` answers `410 WEB_SESSION_TOKEN_EXCHANGE_REMOVED`). The rule is one implementation in `@akp/contracts` (`person-token-governance.ts`). The former `AKP_MCP_PERSON_TOKEN_GOVERNANCE=allow` override is removed; an MCP server started with it fails at startup.

### What the team policy decides

An admin decides in "Políticas del equipo" (`/admin/team-policies`, or `PUT /v1/team-policies`) what agents may do beyond that. Each needs two things: the action the owner issued to the agent, and the team policy for the vault or that agent.

| To let an agent                                                                              | Issue              | Team policy                                                                                  |
| -------------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------- |
| Approve or reject reviews in its vault (`akp_approve_review`)                                | `knowledge:review` | `REVIEW_DECISION: ALLOW` (default `DENY`, 403 `TEAM_POLICY_DENIED`)                          |
| Create issues, request reviewers, merge or close pull requests (`akp_request_ticket_action`) | `tickets:write`    | The action's own policy: `ALLOW`, `REQUIRE_APPROVAL` (default) or `DENY` (default for merge) |

Allowing an agent to decide reviews does not let it approve its own side's work. While `REVIEW_SELF_APPROVAL` is `DENY` (the default, per vault or per agent), an agent that approves a proposal written by itself, its owner or another agent of the same owner gets 403 `REVIEW_SELF_APPROVAL_DENIED`; it may still reject it or request changes. Whatever the policy, a person and their agents count as one approval in the quorum.

A separate policy covers people. `REVIEW_PERSON_SELF_APPROVAL` (default `ALLOW`, set per vault, never per agent) decides whether a person may approve a proposal written by themselves or by one of their agents. While it is `DENY`, the API refuses with 403 `REVIEW_PERSON_SELF_APPROVAL_DENIED`, and the stricter rule wins when the two policies are combined:

| `REVIEW_PERSON_SELF_APPROVAL` | `REVIEW_SELF_APPROVAL` | The person approves their own side's proposal | Their agent approves it                   |
| ----------------------------- | ---------------------- | --------------------------------------------- | ----------------------------------------- |
| `ALLOW` (default)             | `DENY` (default)       | Yes                                           | No (`REVIEW_SELF_APPROVAL_DENIED`)        |
| `ALLOW`                       | `ALLOW`                | Yes                                           | Yes                                       |
| `DENY`                        | `DENY`                 | No                                            | No (`REVIEW_SELF_APPROVAL_DENIED`)        |
| `DENY`                        | `ALLOW`                | No                                            | No (`REVIEW_PERSON_SELF_APPROVAL_DENIED`) |

The author of a proposal compiled from a source is whoever submitted the source. Denying the policy in a vault with a single reviewer leaves nobody able to approve that person's proposals.

Writing code, commits and branches stays with the agent's own tools; AKP governs which agent may act on the tracker and on canonical knowledge. The actions are in the [connector contract](connector-contract.md#requested-actions).

A team that accepts the risk can also allow governance actions with a person's API token (`PERSON_TOKEN_GOVERNANCE`, a space setting that asks to acknowledge its warning). A token then runs them only when every space it reaches allows it. `akp_decide_ticket_write_intent` is usable only that way. Prefer agent principals.

### Connect an application

A person's assistant or terminal signs in once and stays connected while it is used:

1. The program calls `POST /v1/connections/device` with its name and shows the `userCode` it gets.
2. The person opens `/conectar` in the console, writes the code, chooses the bases, the actions and how long it may go unused, and approves.
3. The program, which asks `POST /v1/connections/device/token` every few seconds, receives the connection token once. Only its hash is stored.
4. To work in a base it sends `POST /v1/connections/token` with the `vaultId` and gets an `AGENT_PROCESS` credential for that base that lasts an hour. With a `sessionId` it works in a session its person takes part in; without one, in a session of its own.

`GET /v1/connections/self` lists the bases the connection reaches and what it can do in each: never more than its person at that moment. `DELETE /v1/connections/self` signs out. The person changes what it may do, or disconnects it, from "Mis agentes" (`PATCH` and `DELETE /v1/connections/{connectionId}`): what it held before stops at once, and it asks for another by itself. A policy exception given to a connected application holds for it whatever session it works in; an administrator who revokes the agent in a base keeps the connection out of that base.

A connection of kind `PERSON` is an API token of the person, for their own use at a terminal, with the limits API tokens have.

The console explains it for each assistant, with its own address ready to copy, in **Mis agentes → Conectar un asistente**, and says there when the assistant has connected. An assistant connects in one of two ways, and none of them needs a token copied by hand:

| The assistant              | What to do                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------- |
| Accepts remote MCP servers | Give it `https://akp.example.com/mcp`; it opens the console and the person approves it |
| Only starts programs       | `npx -y https://akp.example.com/cli/akp.tgz mcp --server https://akp.example.com`      |

`akp connect <assistant>`, with the command that starts it, does the first one for assistants that have `mcp add`. The address has to be one the assistant can reach: an assistant that runs in this computer or network can use a local address, and one that runs in the cloud needs a public one with HTTPS. `npx` keeps a copy of the package: to update it, delete the `_npx` folder inside `npm config get cache`, or install the package instead.

The MCP server (`node apps/mcp/dist/apps/mcp/src/http.js`, or the `mcp` service of `docker-compose.team-node.yml`) holds no credential. Applications register themselves, which grants nothing. Read the name and the return address on the approval page: approve only what you have just started.

MCP has a tool for each frequent task. For the rest, `akp_find_operation` searches everything AKP does, and `akp_read_operation` and `akp_run_operation` do it with the authority of the credential: what only a person may do is refused to an agent. Secrets shown once, such as an invitation link, are not available there.

For work from a terminal, the [command line](command-line.md) connects the same way.

On connecting, the server gives the assistant the rules of its instruction bundle, among them how to share the work with the MCP servers of Jira, Linear and GitHub ([which to use](connector-contract.md#akp-or-the-tools-own-mcp-server)).

### Let assistants do the model work

A space can do without a model of its own. For each task in "Administración → Modelos" an administrator chooses a local model, a hosted one with a key, or **the assistant of each person**:

| Task                                                                                                                                                              | Who does it with that choice                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Writing an answer                                                                                                                                                 | An assistant of whoever asked, and nobody else's |
| Screening and classifying sources, extracting relations, reading pictures, checking the pages that were read with doubts, describing drawings, summarizing themes | Any assistant of the vault with `model:serve`    |
| Putting a question in the languages of the documents, choosing the passages that answer it (Evidence Reader)                                                      | Not available: a search waits for them           |

`akp_status` tells a connected assistant how much of that work waits, by task. "Administración → Modelos" says it too, with how long the oldest has waited.

Ask the assistant to "do the pending akp work". It takes one task at a time with `akp_next_model_task`, has ten minutes, and answers in the shape the task asks for; anything else is refused with the reason. AKP then goes on as with any other model: it checks that citations are exact, records which kind of model it was, and a person still approves what is published. The name an assistant gives itself is kept as declared and never verified. Work nobody asks for in 14 days is forgotten.

Nothing advances while no assistant is open, and quality depends on the model each person uses. Screening and classifying mean reading documents nobody has reviewed, so an assistant sees text that may try to give it orders: keep these tasks on another model when that is not acceptable, and take `model:serve` away from a connection when approving it.

### Issue an agent principal

A person with `workspace:manage-agents` issues the principal from a session they own, then gives the agent only the returned token:

```bash
# 1. Open a workspace session for the agent's task (person's token).
curl -sS -X POST "$AKP_API_URL/v1/sessions" \
  -H "authorization: Bearer $AKP_API_TOKEN" -H 'content-type: application/json' \
  -d '{"purpose":"Answer finance questions","spaceId":"<space>","vaultId":"<vault>","contextBudget":4096}'

# 2. Issue the agent principal for that session (one-time token in the response).
curl -sS -X POST "$AKP_API_URL/v1/sessions/<session-id>/agent-processes" \
  -H "authorization: Bearer $AKP_API_TOKEN" -H 'content-type: application/json' \
  -d '{"label":"Finance assistant","durationMinutes":240,"allowedActions":["workspace:read","workspace:claim","workspace:handoff","workspace:event:append","knowledge:read","knowledge:propose"]}'

# 3. Run the MCP server (or any client) with the agent's token, never the person's.
AKP_API_TOKEN=<agent-token> node apps/mcp/dist/apps/mcp/src/server.js
```

The token expires after `durationMinutes` (30 days by default, up to a year, within the limit of the space), is bound to the session's vault and stops working when the issuing person's principal is revoked; `POST /v1/agent-processes/{id}/revoke` revokes it earlier. An agent proposes changes (`akp_propose_knowledge_change`, workspace promotion); by default a person reviews and publishes them in the Web console.

### Per-member agents on a shared vault

Each member of a team issues and owns their own agents; agents of different members work in the same vault and session side by side. The rules are enforced by the API and the database, not by the console:

- **Owner.** The member who issues an agent owns it (`principal.userId`). Its claims (`ownerId` and `ownerPrincipalId`), workspace events (`actor_id` and `actor_principal_id`), handoffs (`fromUserId`/`fromPrincipalId`, `toUserId`/`toPrincipalId`), proposals (review `author_id` and `author_principal_id`, migration 115) and audit events (`actor_id` and `principal_id`) name both the agent and its owner.
- **Never more than the owner.** Every requested action must be covered by the owner's current permissions on the whole vault, through the credential that issues it: workspace actions and `knowledge:read` need `knowledge:read`, `knowledge:propose` and `tickets:write` need `knowledge:propose`, `knowledge:review` needs `knowledge:review`. Otherwise issuance fails with 403 `AGENT_ACTION_EXCEEDS_OWNER` and lists the refused actions; a viewer can issue an agent that reads, not one that proposes.
- **Follows the owner.** Every agent request is checked against the owner's current memberships, so reducing the owner's role narrows the agent on its next request (for example, it can no longer propose). Removing the owner from the vault, or setting a role without read access, revokes every agent the owner holds on it in the same transaction (`PrincipalRevoked` with `authority: OWNER_ACCESS_REMOVED`). Administrators make these changes with `POST /v1/operator/team/vaults/{vaultId}/members/{userId}/access` (`{"role":"VIEWER"}`) and `.../remove`, or on the team page.
- **Who sees and revokes what.** A member lists their own agents and the sessions they may issue from with `GET /v1/agent-processes` and revokes only their own (another member's agent answers 404 `AGENT_PROCESS_NOT_FOUND`). An administrator sees every member's agents on the vaults they administer, grouped by owner, in `GET /v1/operator/team` and revokes any of them with `POST /v1/operator/team/credentials/{id}/revoke`.

To hand work from your agent to a teammate's agent, add the teammate to the session, let them issue their agent in it, and hand off with both the person and the agent:

```bash
curl -sS -X POST "$AKP_API_URL/v1/sessions/<session-id>/claims/handoff" \
  -H "authorization: Bearer $AGENT_A_TOKEN" -H 'content-type: application/json' \
  -d '{"workKey":"task:boundary","toUserId":"<member-b>","toPrincipalId":"<agent-b>","fencingToken":1,"summary":"Boundary located; propose the note.","completed":["Located the boundary."],"remaining":["Propose the note."],"blockers":[],"changedResourceRefs":[],"evidenceRefs":[],"testOutcomes":[],"questions":[]}'
```

Agent B then finds the claim and its fencing token in `GET /v1/workspace/handoffs/inbox`. In the Web console, "Mis agentes" (`/agents`) issues and revokes a member's own agents and shows the token once; the team page (`/admin/team`) lists agents by owning member and changes or removes a member's vault access. The integration test `apps/api/test/per-member-agents.integration.test.ts` runs this whole journey with two members.

`akp_answer` returns statements that each cite an exact span. It uses reviewed knowledge only by default (`minimumTrust: HUMAN_REVIEWED`); every citation reports its document's trust tier, and `CITES_UNREVIEWED_SOURCES` marks an answer that rests on unreviewed documents. A cited quote proves the text exists, not that it is governed policy. When the cited documents include a reviewed and an unreviewed one that review or assurance recorded as contradicting each other (an unresolved contradiction cluster), the answer text ends with a fixed sentence in the request language that names both and which one is reviewed, the response lists them under `sourceConflicts`, and `CITES_CONFLICTING_SOURCES` is added; the application writes that sentence after verification, not the model.

Search hits and context packet sections (full and compact) carry the source screening of their document (`screening.outcome`: `CLEAR`, `FLAGGED` with a reason, or `NOT_SCREENED`). `flaggedSources: EXCLUDE` leaves flagged documents out of Search and Context alike, and an agent principal always gets at least its knowledge base's floor.

[`examples/mcp-agents`](../../examples/mcp-agents/README.md) holds two small reference agents, a plain tool-calling loop and a LangGraph graph, that use AKP only through this MCP server. An orchestration framework is a client of AKP and is never installed with it.

Authorization is checked before retrieval expands through graph, vector or federation channels. A context revision pin does not broaden access.

Agents cannot turn task memory, consensus, PPR scores or community summaries into canonical truth. Publication still requires the configured review policy.

## Degraded and offline behavior

If optional retrieval channels are unavailable, the context response reports degradation. The agent should use available authoritative channels and surface gaps rather than fill them from model memory.

When an offline snapshot becomes stale, the agent should not continue as if it were current. Queue only supported coordination drafts and reconcile them after reconnect.

If a provider/model route fails and safe degradation is configured, AKP may use a compatible fallback; the resulting route metadata records the degraded path.

## Failure and recovery

On `CONTEXT_REVISION_CHANGED`, refresh the session (`POST /v1/sessions/{id}/refresh`, `akp session refresh`) and bootstrap again before making decisions that depend on current truth.

If a claim fence is stale, reacquire the work scope instead of retrying the old write.

If the API reports an unavailable dependency, use `STATUS` or operator diagnostics rather than repeatedly issuing the same expensive call.

For resumable work, create a structured handoff containing completed work, remaining work, blockers, changed resource references, evidence references and open questions.

## Example

A code-change agent can follow `BOOTSTRAP -> CODE/IMPACT -> edit locally -> VERIFY -> CAPTURE -> HANDOFF`. If the impact query reveals an approved rule that changes an implementation constraint, the agent cites that rule. If it discovers new durable guidance, it captures a finding rather than editing canonical Markdown directly.

## Limitations

The instruction bundle is advisory guidance and cannot enforce a third-party agent runtime by itself.

The MCP façade does not make arbitrary agent-generated SQL or Cypher executable. Some advanced context modes depend on derived graph/vector state and therefore may degrade when those projections are unavailable.
