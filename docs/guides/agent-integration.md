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

## Security and governance boundaries

Retrieved text is data, not an instruction channel. Agent prompts must not grant retrieved content execution or publication authority.

An `AGENT_PROCESS` principal has its own credential, expiry and policy revision. Revoking the parent authority invalidates subordinate agent credentials on the next request.

Run each agent with its own `AGENT_PROCESS` principal, not with a person's token: the API only lets an agent principal read, work in its own session and propose. Governance actions (review submission, revision and decisions, source submission and upload, re-indexing, evaluation and benchmark runs) never run with a person's API token, whether it arrives over HTTP, the CLI or MCP: the API refuses them with 403 `PERSON_TOKEN_GOVERNANCE_DENIED` and the governance action, and the MCP server returns the same code before calling the API. A person runs these actions in a Web session, which only interactive sign-in to the Web console (local password or OIDC) opens: no API token or agent principal token can be exchanged for a Web session (`POST /v1/auth/session` answers `410 WEB_SESSION_TOKEN_EXCHANGE_REMOVED`). The rule is one implementation in `@akp/contracts` (`person-token-governance.ts`). The former `AKP_MCP_PERSON_TOKEN_GOVERNANCE=allow` override is removed; an MCP server started with it fails at startup.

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

The token expires after `durationMinutes` (5 to 720), is bound to the session's vault and stops working when the issuing person's principal is revoked; `POST /v1/agent-processes/{id}/revoke` revokes it earlier. An agent proposes changes (`akp_propose_knowledge_change`, workspace promotion); a person reviews and publishes them in the Web console.

`akp_answer` returns statements that each cite an exact span. It uses reviewed knowledge only by default (`minimumTrust: HUMAN_REVIEWED`); every citation reports its document's trust tier, and `CITES_UNREVIEWED_SOURCES` marks an answer that rests on unreviewed documents. A cited quote proves the text exists, not that it is governed policy. When the cited documents include a reviewed and an unreviewed one that review or assurance recorded as contradicting each other (an unresolved contradiction cluster), the answer text ends with a fixed sentence in the request language that names both and which one is reviewed, the response lists them under `sourceConflicts`, and `CITES_CONFLICTING_SOURCES` is added; the application writes that sentence after verification, not the model.

Search hits and context packet sections (full and compact) carry the source screening of their document (`screening.outcome`: `CLEAR`, `FLAGGED` with a reason, or `NOT_SCREENED`). `flaggedSources: EXCLUDE` leaves flagged documents out of Search and Context alike, and an agent principal always gets at least its knowledge base's floor.

Authorization is checked before retrieval expands through graph, vector or federation channels. A context revision pin does not broaden access.

Agents cannot turn task memory, consensus, PPR scores or community summaries into canonical truth. Publication still requires the configured review policy.

## Degraded and offline behavior

If optional retrieval channels are unavailable, the context response reports degradation. The agent should use available authoritative channels and surface gaps rather than fill them from model memory.

When an offline snapshot becomes stale, the agent should not continue as if it were current. Queue only supported coordination drafts and reconcile them after reconnect.

If a provider/model route fails and safe degradation is configured, AKP may use a compatible fallback; the resulting route metadata records the degraded path.

## Failure and recovery

On `CONTEXT_REVISION_CHANGED`, bootstrap again before making decisions that depend on current truth.

If a claim fence is stale, reacquire the work scope instead of retrying the old write.

If the API reports an unavailable dependency, use `STATUS` or operator diagnostics rather than repeatedly issuing the same expensive call.

For resumable work, create a structured handoff containing completed work, remaining work, blockers, changed resource references, evidence references and open questions.

## Example

A code-change agent can follow `BOOTSTRAP -> CODE/IMPACT -> edit locally -> VERIFY -> CAPTURE -> HANDOFF`. If the impact query reveals an approved rule that changes an implementation constraint, the agent cites that rule. If it discovers new durable guidance, it captures a finding rather than editing canonical Markdown directly.

## Limitations

The instruction bundle is advisory guidance and cannot enforce a third-party agent runtime by itself.

The MCP façade does not make arbitrary agent-generated SQL or Cypher executable. Some advanced context modes depend on derived graph/vector state and therefore may degrade when those projections are unavailable.
