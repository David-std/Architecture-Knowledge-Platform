import { describe, expect, it } from "vitest";
import {
  ChatJsonModel,
  chatCompletionsUrl,
  postChat,
} from "../src/chat-completions.js";

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const said = (content: string, finish = "stop") =>
  reply({
    choices: [{ finish_reason: finish, message: { content } }],
    usage: { prompt_tokens: 12, completion_tokens: 3 },
  });

/** A service that answers in turn and keeps what it was sent. */
function service(...answers: Array<() => Response>) {
  const sent: Array<Record<string, any>> = [];
  const model = new ChatJsonModel({
    baseUrl: "https://models.example.test/v1",
    model: "some-model",
    apiKey: "key",
    fetch: (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return Promise.resolve(answers[sent.length - 1]!());
    },
  });
  return { model, sent };
}

describe("chatCompletionsUrl", () => {
  it("completes a host, a base path and the whole address", () => {
    for (const [base, url] of [
      ["http://127.0.0.1:11434", "http://127.0.0.1:11434/v1/chat/completions"],
      ["https://a.test/v1/", "https://a.test/v1/chat/completions"],
      [
        "https://a.test/v1beta/openai",
        "https://a.test/v1beta/openai/chat/completions",
      ],
      [
        "https://a.test/x/chat/completions",
        "https://a.test/x/chat/completions",
      ],
    ])
      expect(chatCompletionsUrl(base!)).toBe(url);
    expect(() => chatCompletionsUrl("https://me:pass@a.test")).toThrow();
  });
});

describe("postChat", () => {
  it("asks again without a temperature where it may not be set", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const response = await postChat(
      (_url, init) => {
        sent.push(JSON.parse(String(init?.body)));
        return Promise.resolve(reply({}, sent.length === 1 ? 400 : 200));
      },
      "https://a.test",
      {
        body: { model: "m", temperature: 0, max_tokens: 512 },
        signal: AbortSignal.timeout(1000),
      },
    );
    expect(response.status).toBe(200);
    expect(sent[1]).toEqual({ model: "m", max_completion_tokens: 512 });
  });
});

describe("ChatJsonModel", () => {
  const schema = { type: "object" };

  it("asks for the schema and reads the answer", async () => {
    const { model, sent } = service(() => said('{"ok":true}'));
    expect(await model.answer("rules", "text", schema)).toEqual({
      text: '{"ok":true}',
      promptTokens: 12,
      answerTokens: 3,
    });
    expect(sent[0]!.response_format.json_schema.schema).toEqual(schema);
  });

  it("says the schema in words to a service that does not take it, from then on", async () => {
    const { model, sent } = service(
      () => reply({}, 400),
      () => said('```json\n{"ok":true}\n```'),
      () => said("{}"),
    );
    expect((await model.answer("rules", "text", schema)).text).toBe(
      '{"ok":true}',
    );
    await model.answer("rules", "text", schema);
    expect(sent).toHaveLength(3);
    expect(sent[2]!.response_format).toEqual({ type: "json_object" });
    expect(sent[2]!.messages[0].content).toContain(JSON.stringify(schema));
  });

  it("sends a picture beside the question", async () => {
    const { model, sent } = service(() => said("{}"));
    await model.answer("rules", "what is it", schema, {
      mediaType: "image/png",
      data: "AAAA",
    });
    expect(sent[0]!.messages[1].content[1].image_url.url).toBe(
      "data:image/png;base64,AAAA",
    );
  });

  it("takes neither a refusal nor half an answer for an answer", async () => {
    await expect(
      service(() => said('{"ok":', "length")).model.answer("", "", schema),
    ).rejects.toThrow("MODEL_NOT_COMPLETED_LENGTH");
    await expect(
      service(() => reply({}, 401)).model.answer("", "", schema),
    ).rejects.toThrow("MODEL_PROVIDER_401");
  });
});
