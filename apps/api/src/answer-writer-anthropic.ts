import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import type { S2AtomicWriterProvider } from "./s2-local-atomic-provider.js";

/**
 * Hosted Writer for POST /v1/answer through the Anthropic Messages API.
 *
 * It receives the exact frozen Writer request (the same bytes the local
 * Writer would send), translates it to one Messages call with a JSON-schema
 * structured output, and returns a provider-neutral completion envelope that
 * observeS2AtomicNativeWriter validates exactly as it validates the local
 * Writer: same schema, same citation rules, same custody. Nothing here can add
 * passages, change the schema or skip validation.
 *
 * Opt-in only. Passage text leaves the machine to the configured provider.
 */
export interface AnthropicAnswerWriterOptions {
  model: string;
  codeCommitSha: string;
  /** Injected for tests; otherwise the SDK resolves credentials itself. */
  client?: Pick<Anthropic, "beta">;
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
}

const COMMIT = /^[0-9a-f]{40}$/u;
const MODEL = /^[a-z][a-z0-9.:-]{1,100}$/u;
const fail = (code: string): never => {
  throw new Error("ANSWER_WRITER_ANTHROPIC_" + code);
};

interface FrozenChatRequest {
  model: string;
  messages: { role: string; content: string }[];
  format: Record<string, unknown>;
}

function parseFrozenRequest(bytes: Uint8Array): FrozenChatRequest {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes));
  } catch {
    return fail("REQUEST_NOT_JSON");
  }
  const request = value as Partial<FrozenChatRequest>;
  if (
    !request ||
    typeof request.model !== "string" ||
    !Array.isArray(request.messages) ||
    !request.messages.every(
      (m) =>
        m &&
        (m.role === "system" || m.role === "user") &&
        typeof m.content === "string",
    ) ||
    !request.format ||
    typeof request.format !== "object"
  )
    fail("REQUEST_SHAPE");
  return request as FrozenChatRequest;
}

export class AnthropicAnswerWriter implements S2AtomicWriterProvider {
  readonly id = "anthropic-messages-answer-writer-v1";
  readonly model: string;
  /** No weights digest exists for a hosted model: pin the model identifier. */
  readonly modelDigestSha256: string;
  readonly codeCommitSha: string;
  private readonly client: Pick<Anthropic, "beta">;
  private readonly effort: "low" | "medium" | "high";
  private readonly maxTokens: number;

  constructor(options: AnthropicAnswerWriterOptions) {
    if (!MODEL.test(options.model)) fail("UNSAFE_MODEL_NAME");
    if (!COMMIT.test(options.codeCommitSha)) fail("COMMIT_REQUIRED");
    this.model = options.model;
    this.modelDigestSha256 = createHash("sha256")
      .update("anthropic-model:" + options.model)
      .digest("hex");
    this.codeCommitSha = options.codeCommitSha;
    this.client = options.client ?? new Anthropic();
    this.effort = options.effort ?? "medium";
    this.maxTokens = options.maxTokens ?? 16000;
  }

  async generate(requestBytes: Uint8Array): Promise<Uint8Array> {
    const request = parseFrozenRequest(requestBytes);
    if (request.model !== this.model) fail("MODEL_MISMATCH");
    const system = request.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n");
    const messages = request.messages
      .filter((m) => m.role === "user")
      .map((m) => ({ role: "user" as const, content: m.content }));
    if (!messages.length) fail("NO_USER_MESSAGE");
    const response = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: this.maxTokens,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      ...(system ? { system } : {}),
      messages,
      output_config: {
        effort: this.effort,
        format: { type: "json_schema", schema: request.format },
      },
    });
    // A refusal, truncation or pause is not a completed answer; the route
    // turns a thrown provider error into 503 with no answer text.
    if (response.stop_reason !== "end_turn")
      fail("NOT_COMPLETED_" + String(response.stop_reason).toUpperCase());
    const text = response.content
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("");
    const usage = response.usage;
    const promptTokens =
      usage.input_tokens +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0);
    return new TextEncoder().encode(
      JSON.stringify({
        model: request.model,
        message: { role: "assistant", content: text },
        done: true,
        done_reason: "stop",
        prompt_eval_count: promptTokens,
        eval_count: usage.output_tokens,
      }),
    );
  }
}
