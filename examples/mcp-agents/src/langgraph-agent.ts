/**
 * The same agent as a LangGraph graph.
 *
 *   START → ground → model ⇄ tools
 *                      └→ END
 *
 * `ground` is what the graph adds to the plain loop: it always searches the
 * team's knowledge with the user's own words before the model decides
 * anything, instead of hoping the model searches first. The result enters the
 * conversation as a tool result, so it stays data.
 */
import { randomUUID } from "node:crypto";
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import {
  END,
  MessagesAnnotation,
  START,
  StateGraph,
} from "@langchain/langgraph";
import { ChatOllama } from "@langchain/ollama";
import {
  DEFAULTS,
  runTool,
  toolSpecification,
  type AgentRequest,
  type AgentResult,
} from "./agent.ts";

const GROUNDING_TOOL = "akp_search";

export async function runLangGraphAgent(
  request: AgentRequest,
): Promise<AgentResult> {
  const { model, tools } = request;
  const maxTurns = request.maxTurns ?? DEFAULTS.maxTurns;
  let turns = 0;
  const chat = new ChatOllama({
    model: model.name,
    baseUrl: model.baseUrl,
    temperature: 0,
    seed: model.seed ?? DEFAULTS.seed,
    numCtx: model.contextTokens ?? DEFAULTS.contextTokens,
    keepAlive: "30m",
  }).bindTools(tools.map(toolSpecification));

  const call = async (
    id: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolMessage> => {
    const outcome = await runTool(request, turns, name, args);
    return new ToolMessage({
      tool_call_id: id,
      name,
      status: outcome.ok ? "success" : "error",
      content: outcome.text,
    });
  };

  const graph = new StateGraph(MessagesAnnotation)
    .addNode("ground", async () => {
      if (!tools.some((tool) => tool.name === GROUNDING_TOOL)) return {};
      const id = randomUUID();
      const args = { query: request.task };
      return {
        messages: [
          new AIMessage({
            content: "",
            tool_calls: [{ id, name: GROUNDING_TOOL, args }],
          }),
          await call(id, GROUNDING_TOOL, args),
        ],
      };
    })
    .addNode("model", async ({ messages }) => {
      turns += 1;
      return { messages: [await chat.invoke(messages)] };
    })
    .addNode("tools", async ({ messages }) => {
      const results: BaseMessage[] = [];
      // One at a time: a later call may depend on an earlier write.
      for (const toolCall of pendingCalls(messages))
        results.push(
          await call(toolCall.id ?? randomUUID(), toolCall.name, toolCall.args),
        );
      return { messages: results };
    })
    .addEdge(START, "ground")
    .addEdge("ground", "model")
    .addConditionalEdges(
      "model",
      ({ messages }) => (pendingCalls(messages).length ? "tools" : END),
      ["tools", END],
    )
    .addConditionalEdges("tools", () => (turns < maxTurns ? "model" : END), [
      "model",
      END,
    ])
    .compile();

  const state = await graph.invoke(
    {
      messages: [
        new SystemMessage(request.system),
        new HumanMessage(request.task),
      ],
    },
    { recursionLimit: 2 * maxTurns + 2 },
  );
  const last = state.messages.at(-1);
  return { final: last instanceof AIMessage ? last.text : "", turns };
}

function pendingCalls(messages: BaseMessage[]) {
  const last = messages.at(-1);
  return last instanceof AIMessage ? (last.tool_calls ?? []) : [];
}
