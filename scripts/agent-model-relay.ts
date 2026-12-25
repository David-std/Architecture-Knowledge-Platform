/**
 * A stand-in for an Ollama server whose agent model is answered by someone
 * else: a person, or another agent that has no GPU of its own.
 *
 * The relay serves /api/tags and /api/chat. A chat request for the relayed
 * model is written to <dir>/pending and held until <dir>/answers holds its
 * reply; any other model (the answer Writer, for example) is passed to the
 * upstream Ollama. Requests are shown one at a time, and only what is new in
 * the conversation, so whoever answers sees an episode as the model would.
 *
 *   tsx scripts/agent-model-relay.ts serve --dir D --port 11500 --model relay-agent \
 *     --upstream http://127.0.0.1:11439
 *   tsx scripts/agent-model-relay.ts next --dir D      # waits, then prints a request
 *   tsx scripts/agent-model-relay.ts reply --dir D --id 3 < answer.json
 *   tsx scripts/agent-model-relay.ts finish --dir D    # no more requests will come
 *
 * An answer is {"content": "...", "tool_calls": [{"name": "...", "arguments": {}}]};
 * leave tool_calls out for a final answer.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

interface ChatMessage {
  role: string;
  content?: string;
  tool_name?: string;
  name?: string;
  tool_calls?: { function: { name: string; arguments: unknown } }[];
}
interface ToolSpec {
  function: { name: string; description?: string; parameters?: unknown };
}
interface Pending {
  id: number;
  newEpisode: boolean;
  tools?: ToolSpec[];
  messages: ChatMessage[];
  toolNames: string[];
}
interface Answer {
  content?: string;
  tool_calls?: { name: string; arguments?: Record<string, unknown> }[];
}

function options(): Record<string, string> {
  const out: Record<string, string> = {};
  const argv = process.argv.slice(3);
  for (let i = 0; i < argv.length; i += 2)
    out[argv[i]!.replace(/^--/, "")] = argv[i + 1] ?? "";
  return out;
}

const command = process.argv[2];
const opts = options();
const dir = path.resolve(opts.dir ?? "");
if (!opts.dir) throw new Error("--dir is required");
const pendingDir = path.join(dir, "pending");
const answersDir = path.join(dir, "answers");
mkdirSync(pendingDir, { recursive: true });
mkdirSync(answersDir, { recursive: true });
const finishedMark = path.join(dir, "finished");
const file = (folder: string, id: number) =>
  path.join(folder, `${String(id).padStart(5, "0")}.json`);

if (command === "serve") await serve();
else if (command === "next") await next();
else if (command === "reply") reply();
else if (command === "finish") writeFileSync(finishedMark, "");
else throw new Error("command must be serve, next, reply or finish");

async function serve(): Promise<void> {
  const model = opts.model ?? "relay-agent";
  const upstream = opts.upstream ?? "http://127.0.0.1:11434";
  let count = readdirSync(pendingDir).length;
  let previous: ChatMessage[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    try {
      if (request.url === "/api/tags") {
        const tags = (await (
          await fetch(`${upstream}/api/tags`)
        )
          .json()
          .catch(() => ({ models: [] }))) as { models: unknown[] };
        tags.models.push({
          name: model,
          digest: createHash("sha256").update(`relay:${model}`).digest("hex"),
        });
        response.end(JSON.stringify(tags));
        return;
      }
      const chat = JSON.parse(body || "{}") as {
        model?: string;
        messages?: ChatMessage[];
        tools?: ToolSpec[];
      };
      if (request.url !== "/api/chat" || chat.model !== model) {
        const forwarded = await fetch(`${upstream}${request.url}`, {
          method: request.method ?? "POST",
          headers: { "content-type": "application/json" },
          ...(body ? { body } : {}),
        });
        response.statusCode = forwarded.status;
        response.end(await forwarded.text());
        return;
      }
      const messages = chat.messages ?? [];
      const continues =
        previous.length > 0 &&
        messages.length > previous.length &&
        JSON.stringify(messages.slice(0, 2)) ===
          JSON.stringify(previous.slice(0, 2));
      // Some clients leave the tool name off a result; take it from the call.
      let calls: string[] = [];
      for (const message of messages) {
        if (message.role === "assistant")
          calls = (message.tool_calls ?? []).map((call) => call.function.name);
        else if (message.role === "tool" && !message.tool_name && !message.name)
          message.tool_name = calls.shift();
      }
      count += 1;
      const pending: Pending = {
        id: count,
        newEpisode: !continues,
        messages: continues ? messages.slice(previous.length) : messages,
        toolNames: (chat.tools ?? []).map((tool) => tool.function.name),
        ...(continues ? {} : { tools: chat.tools ?? [] }),
      };
      previous = messages;
      writeFileSync(file(pendingDir, count), JSON.stringify(pending));
      while (!existsSync(file(answersDir, count))) await sleep(500);
      const answer = JSON.parse(
        readFileSync(file(answersDir, count), "utf8"),
      ) as Answer;
      const message = {
        role: "assistant",
        content: answer.content ?? "",
        ...(answer.tool_calls?.length
          ? {
              tool_calls: answer.tool_calls.map((call) => ({
                function: { name: call.name, arguments: call.arguments ?? {} },
              })),
            }
          : {}),
      };
      previous = [...messages, message];
      response.setHeader("content-type", "application/x-ndjson");
      response.end(
        `${JSON.stringify({ model, message, done: true, done_reason: "stop" })}\n`,
      );
    } catch (error) {
      response.statusCode = 500;
      response.end(JSON.stringify({ error: String(error) }));
    }
  });
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.listen(Number(opts.port ?? 11500), "127.0.0.1");
  console.log(`relay for ${model} on port ${opts.port ?? 11500}, dir ${dir}`);
}

async function next(): Promise<void> {
  const deadline = Date.now() + Number(opts["wait-seconds"] ?? 900) * 1000;
  for (;;) {
    const open = readdirSync(pendingDir)
      .filter((name) => !existsSync(path.join(answersDir, name)))
      .sort();
    if (open[0]) {
      const pending = JSON.parse(
        readFileSync(path.join(pendingDir, open[0]), "utf8"),
      ) as Pending;
      console.log(render(pending));
      return;
    }
    if (existsSync(finishedMark)) {
      console.log("FINISHED: there are no more requests.");
      return;
    }
    if (Date.now() > deadline) {
      console.log("NO REQUEST YET: run next again.");
      return;
    }
    await sleep(1000);
  }
}

function render(pending: Pending): string {
  const lines = [
    `=== REQUEST ${pending.id} (${pending.newEpisode ? "NEW CONVERSATION: forget every earlier conversation" : "continues the same conversation"}) ===`,
  ];
  if (pending.tools) {
    lines.push("TOOLS YOU CAN CALL:");
    for (const { function: tool } of pending.tools)
      lines.push(
        `- ${tool.name}: ${tool.description ?? ""}\n  parameters: ${JSON.stringify(tool.parameters ?? {})}`,
      );
  }
  for (const message of pending.messages) {
    if (message.role === "tool")
      lines.push(
        `TOOL RESULT (${message.tool_name ?? message.name ?? "tool"}):\n${message.content ?? ""}`,
      );
    else if (message.role === "assistant")
      lines.push(
        `ASSISTANT (you): ${message.content ?? ""}${message.tool_calls ? ` calls ${JSON.stringify(message.tool_calls)}` : ""}`,
      );
    else lines.push(`${message.role.toUpperCase()}:\n${message.content ?? ""}`);
  }
  return lines.join("\n\n");
}

function reply(): void {
  const id = Number(opts.id);
  const pendingFile = file(pendingDir, id);
  if (!existsSync(pendingFile)) throw new Error(`no request ${id}`);
  if (existsSync(file(answersDir, id)))
    throw new Error(`request ${id} is already answered`);
  const pending = JSON.parse(readFileSync(pendingFile, "utf8")) as Pending;
  const answer = JSON.parse(readFileSync(0, "utf8")) as Answer;
  if (answer.content !== undefined && typeof answer.content !== "string")
    throw new Error("content must be a string");
  for (const call of answer.tool_calls ?? []) {
    if (!pending.toolNames.includes(call.name))
      throw new Error(
        `unknown tool ${call.name}; tools: ${pending.toolNames.join(", ")}`,
      );
    if (
      call.arguments !== undefined &&
      (typeof call.arguments !== "object" || Array.isArray(call.arguments))
    )
      throw new Error("arguments must be an object");
  }
  writeFileSync(file(answersDir, id), JSON.stringify(answer));
  console.log(`answered ${id}`);
}
