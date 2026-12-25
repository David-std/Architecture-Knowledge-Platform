import { createHash } from "node:crypto";
import { ChatJsonModel, type ChatFetch } from "@akp/retrieval";
import { parseFrozenRequest } from "./answer-writer-anthropic.js";
import type { AnswerWriterProvider } from "./answer-writer-ollama.js";

/**
 * Hosted Writer for POST /v1/answer through any service that speaks chat
 * completions. It sends the exact frozen request and returns the envelope that
 * observeAnswerWriter validates like every other Writer's: same schema, same
 * citation rules, same custody. Passage text leaves the machine.
 */
export class ServiceAnswerWriter implements AnswerWriterProvider {
  readonly id = "chat-completions-answer-writer-v1";
  readonly model: string;
  /** A hosted model has no weights to pin: this pins which one it is. */
  readonly modelDigestSha256: string;
  readonly codeCommitSha: string;
  private readonly service: ChatJsonModel;

  constructor(options: {
    model: string;
    baseUrl: string;
    apiKey: string;
    codeCommitSha: string;
    timeoutMs?: number | undefined;
    fetch?: ChatFetch;
  }) {
    this.model = options.model;
    this.modelDigestSha256 = createHash("sha256")
      .update(`service-model:${options.baseUrl}:${options.model}`)
      .digest("hex");
    this.codeCommitSha = options.codeCommitSha;
    this.service = new ChatJsonModel(options);
  }

  async generate(requestBytes: Uint8Array): Promise<Uint8Array> {
    const request = parseFrozenRequest(requestBytes);
    if (request.model !== this.model)
      throw new Error("ANSWER_WRITER_SERVICE_MODEL_MISMATCH");
    const said = (role: string) =>
      request.messages
        .filter((message) => message.role === role)
        .map((message) => message.content)
        .join("\n");
    const answer = await this.service.answer(
      said("system"),
      said("user"),
      request.format,
    );
    return new TextEncoder().encode(
      JSON.stringify({
        model: request.model,
        message: { role: "assistant", content: answer.text },
        done: true,
        done_reason: "stop",
        prompt_eval_count: answer.promptTokens,
        eval_count: answer.answerTokens,
      }),
    );
  }
}
