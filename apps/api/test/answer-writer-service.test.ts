import { describe, expect, it } from "vitest";
import { ServiceAnswerWriter } from "../src/answer-writer-service.js";

const request = (model = "some-model") =>
  new TextEncoder().encode(
    JSON.stringify({
      model,
      messages: [
        { role: "system", content: "Cite every statement." },
        { role: "user", content: "[1] Deliveries are retried five times." },
      ],
      format: { type: "object", required: ["statements"] },
    }),
  );

describe("ServiceAnswerWriter", () => {
  it("sends the frozen request and returns the envelope every Writer returns", async () => {
    let sent: Record<string, any> = {};
    const writer = new ServiceAnswerWriter({
      model: "some-model",
      baseUrl: "https://models.example.test/v1",
      apiKey: "key",
      codeCommitSha: "a".repeat(40),
      fetch: (_url, init) => {
        sent = JSON.parse(String(init?.body));
        return Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [{ message: { content: '{"statements":[]}' } }],
              usage: { prompt_tokens: 40, completion_tokens: 6 },
            }),
          ),
        );
      },
    });
    expect(
      JSON.parse(new TextDecoder().decode(await writer.generate(request()))),
    ).toEqual({
      model: "some-model",
      message: { role: "assistant", content: '{"statements":[]}' },
      done: true,
      done_reason: "stop",
      prompt_eval_count: 40,
      eval_count: 6,
    });
    expect(sent.messages[1].content).toContain("retried five times");
    expect(sent.response_format.json_schema.schema.required).toEqual([
      "statements",
    ]);
    await expect(writer.generate(request("another"))).rejects.toThrow(
      "MODEL_MISMATCH",
    );
  });
});
