import { expect, it } from "vitest";
import { OpenAICompatibleQueryCorrector } from "../src/index.js";

const corrector = (content: string, status = 200) => {
  const asked: Array<{ url: string; body: string }> = [];
  return {
    asked,
    port: new OpenAICompatibleQueryCorrector({
      baseUrl: "http://127.0.0.1:11434",
      model: "small",
      fetch: (async (url: string, init: RequestInit) => {
        asked.push({ url, body: String(init.body) });
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content } }],
          }),
          { status },
        );
      }) as unknown as typeof fetch,
    }),
  };
};

it("asks how the search was meant, as data, and gives only that", async () => {
  const { port, asked } = corrector('Sure: {"query": "política de cobros"}');
  expect(await port.propose("poltca de crobos")).toBe("política de cobros");
  expect(asked[0]!.url).toBe("http://127.0.0.1:11434/v1/chat/completions");
  expect(asked[0]!.body).toContain("<query>\\npoltca de crobos\\n</query>");
});

it.each([
  ["política de cobros", 200, "QUERY_CORRECTION_RESPONSE_INVALID"],
  ["{}", 200, "QUERY_CORRECTION_RESPONSE_INVALID"],
  ["{}", 503, "QUERY_CORRECTION_HTTP_503"],
])("says what failed with %s (%i)", async (content, status, code) => {
  await expect(corrector(content, status).port.propose("x")).rejects.toThrow(
    code,
  );
});
