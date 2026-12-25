/** A plain tool-calling loop against a chat endpoint: no framework. */
import {
  DEFAULTS,
  runTool,
  toolSpecification,
  type AgentRequest,
  type AgentResult,
} from "./agent.ts";

interface ToolRequest {
  function: { name: string; arguments: unknown };
}
interface ChatMessage {
  content?: string;
  tool_calls?: ToolRequest[];
}

export async function runFunctionCallingAgent(
  request: AgentRequest,
): Promise<AgentResult> {
  const { model, tools } = request;
  const maxTurns = request.maxTurns ?? DEFAULTS.maxTurns;
  const messages: Record<string, unknown>[] = [
    { role: "system", content: request.system },
    { role: "user", content: request.task },
  ];
  for (let turn = 1; turn <= maxTurns; turn += 1) {
    const response = await fetch(`${model.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: model.name,
        // Streamed, because a long turn can outlast the HTTP header timeout.
        stream: true,
        messages,
        tools: tools.map(toolSpecification),
        options: {
          temperature: 0,
          seed: model.seed ?? DEFAULTS.seed,
          num_ctx: model.contextTokens ?? DEFAULTS.contextTokens,
        },
        keep_alive: "30m",
      }),
    });
    if (!response.ok)
      throw new Error(
        `agent model ${response.status} ${await response.text()}`,
      );
    const message = await collectMessage(response);
    messages.push({
      role: "assistant",
      content: message.content ?? "",
      ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
    });
    if (!message.tool_calls?.length)
      return { final: message.content ?? "", turns: turn };
    for (const call of message.tool_calls) {
      const { name } = call.function;
      const outcome = await runTool(
        request,
        turn,
        name,
        parseArguments(call.function.arguments),
      );
      messages.push({ role: "tool", tool_name: name, content: outcome.text });
    }
  }
  return { final: "", turns: maxTurns };
}

async function collectMessage(response: Response): Promise<ChatMessage> {
  const message = { content: "", tool_calls: [] as ToolRequest[] };
  for (const line of (await response.text()).split("\n")) {
    if (!line.trim()) continue;
    const part = JSON.parse(line) as { error?: string; message?: ChatMessage };
    if (part.error) throw new Error(`agent model: ${part.error}`);
    message.content += part.message?.content ?? "";
    message.tool_calls.push(...(part.message?.tool_calls ?? []));
  }
  return message;
}

function parseArguments(value: unknown): Record<string, unknown> {
  if (typeof value !== "string")
    return (value ?? {}) as Record<string, unknown>;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return { _raw: value };
  }
}
