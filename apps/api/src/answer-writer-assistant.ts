import { createHash } from "node:crypto";
import { askAssistant, type Postgres } from "@akp/postgres";
import type { AnswerWriterProvider } from "./answer-writer-ollama.js";

/** Nobody has answered yet: the same question later finds the answer. */
export class AnswerAwaitsAssistant extends Error {
  constructor(readonly taskId: string) {
    super("ANSWER_AWAITS_ASSISTANT");
    this.name = "AnswerAwaitsAssistant";
  }
}

interface FrozenRequest {
  model: string;
  messages: Array<{ role: string; content: string }>;
  format: Record<string, unknown>;
}

/**
 * The Writer is the assistant of whoever asks. It gets the exact request any
 * Writer gets, and what it returns passes the same checks: its citations have
 * to be exact spans of the passages it was given.
 */
export class AssistantAnswerWriter implements AnswerWriterProvider {
  readonly id = "assistant-answer-writer-v1";
  readonly model = "assistant";
  readonly modelDigestSha256 = createHash("sha256")
    .update("assistant")
    .digest("hex");

  constructor(
    readonly codeCommitSha: string,
    private readonly question?: {
      db: Postgres;
      spaceId: string;
      vaultId: string;
      userId: string;
      title: string;
    },
  ) {}

  for(
    question: NonNullable<AssistantAnswerWriter["question"]>,
  ): AssistantAnswerWriter {
    return new AssistantAnswerWriter(this.codeCommitSha, question);
  }

  async generate(requestBytes: Uint8Array): Promise<Uint8Array> {
    if (!this.question) throw new Error("ANSWER_WRITER_ASSISTANT_UNBOUND");
    const request = JSON.parse(
      new TextDecoder("utf8", { fatal: true }).decode(requestBytes),
    ) as FrozenRequest;
    const said = (role: string) =>
      request.messages
        .filter((message) => message.role === role)
        .map(({ content }) => content)
        .join("\n");
    const { taskId, answer } = await askAssistant(this.question.db, {
      spaceId: this.question.spaceId,
      vaultId: this.question.vaultId,
      role: "ANSWER_WRITER",
      title: this.question.title,
      instructions: said("system"),
      material: said("user"),
      answerSchema: request.format,
      requestedBy: this.question.userId,
    });
    if (answer === null) throw new AnswerAwaitsAssistant(taskId);
    const content = JSON.stringify(answer);
    return new TextEncoder().encode(
      JSON.stringify({
        model: request.model,
        message: { role: "assistant", content },
        done: true,
        done_reason: "stop",
        // An assistant does not say what it spent; these are estimates.
        prompt_eval_count: Math.ceil(requestBytes.byteLength / 4),
        eval_count: Math.ceil(content.length / 4),
      }),
    );
  }
}
