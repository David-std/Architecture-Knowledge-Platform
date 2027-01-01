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

it("does not hang up on a model that is being read from disk, and nobody else waits for it", async () => {
  let ready: (response: Response) => void = () => undefined;
  let hungUp = false;
  let calls = 0;
  const answer = () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: "stop",
            message: { content: '{"query": "cobros"}' },
          },
        ],
      }),
    );
  // Each search has its own.
  const port = () =>
    new OpenAICompatibleQueryCorrector({
      baseUrl: "http://127.0.0.1:11434",
      model: "slow",
      timeoutMs: 20,
      fetch: ((_url: string, init: RequestInit) => {
        calls += 1;
        init.signal?.addEventListener("abort", () => (hungUp = true));
        return calls === 1
          ? new Promise<Response>((resolve) => (ready = resolve))
          : Promise.resolve(answer());
      }) as unknown as typeof fetch,
    });
  await expect(port().propose("crobos")).rejects.toThrow("TIMEOUT");
  await expect(port().propose("crobos")).rejects.toThrow("TIMEOUT");
  expect([calls, hungUp]).toEqual([1, false]);
  ready(answer());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(await port().propose("crobos")).toBe("cobros");
});
