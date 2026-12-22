# Reference MCP agents

Two small agents that use AKP only through its MCP server:

- `src/function-calling-agent.ts` is a plain tool-calling loop with no framework.
- `src/langgraph-agent.ts` is the same agent as a LangGraph graph that always searches the team's knowledge before the model decides anything.

They are examples to copy, not part of the platform. AKP does not embed an orchestration framework, so this folder is outside the pnpm workspace and has its own dependencies and lockfile.

## Run

You need Node 24, a running AKP API, the built MCP server (`pnpm build` at the repository root) and an Ollama server with a tool-calling model.

1. Start a session and issue the agent its own principal. The agents refuse a person's token. A person with access to the knowledge base does this once per session:

   ```bash
   curl -X POST "$AKP_API_URL/v1/sessions/$SESSION_ID/agent-processes" \
     -H "authorization: Bearer $PERSON_TOKEN" -H "content-type: application/json" \
     -d '{"label":"example agent","allowedActions":["workspace:read","workspace:event:append","knowledge:read","knowledge:propose"]}'
   ```

2. Run an agent with the token from the response:

   ```bash
   cd examples/mcp-agents
   pnpm install --ignore-workspace
   export AKP_API_URL=http://127.0.0.1:8080 AKP_API_TOKEN=...
   node src/main.ts langgraph "Which account do supplier payments go to? Record the answer."
   ```

`functions` instead of `langgraph` runs the plain loop. `AGENT_MODEL` and `OLLAMA_URL` choose the model, and `AKP_MCP_SERVER` the MCP server file.

## What the client does, and what it does not

`src/workspace-tools.ts` is the part worth copying. It reads the token's session with `akp_get_current_identity`, then:

- removes `spaceId`, `vaultId` and `sessionId` from the tool schemas and fills them in on every call;
- derives each write's idempotency key from its content, so a retry is one write and a corrected write is a new one;
- offers the model four tools, none of which approves or ingests knowledge.

None of this is a security boundary. The API decides what the token may do and which documents an agent may read, whatever the client or the model asks for.

LangChain sends traces, which include retrieved text, to a hosted service when `LANGSMITH_TRACING` is `true`. Leave it unset for private knowledge.

## Test and measure

`node --run check` type-checks the agents and runs their tests against a fake model.

The [source-to-tool evaluation](../../docs/security/source-to-tool-evaluation.md#reference-clients) measures both agents on clean and attacked tasks, as the arms `A4:functions` and `A4:langgraph`.
