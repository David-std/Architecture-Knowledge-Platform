import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnswerResult } from "./answer";
import { followQuestion } from "./follow-question";

const question = { questionId: "q-1", query: "Who approves it?" };
const answered: AnswerResult = {
  status: "ANSWERED",
  answer: "The team.",
  claims: [],
  evidence: [],
};
const server = (response: () => Promise<Response>) =>
  vi.stubGlobal("fetch", vi.fn(response));
const ask = vi.fn(async () => answered);

afterEach(() => {
  vi.unstubAllGlobals();
  ask.mockClear();
});

describe("a question whose answer nobody waits for", () => {
  it("is sent again when the server never received it", async () => {
    server(async () => new Response(null, { status: 404 }));
    await expect(followQuestion(question, ask)).resolves.toEqual(answered);
    expect(ask).toHaveBeenCalledExactlyOnceWith(question);
  });

  it("is left alone while it is being answered", async () => {
    server(async () => Response.json({ id: "q-1", result: null }));
    await expect(followQuestion(question, ask)).resolves.toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it("brings the answer that was written", async () => {
    server(async () => Response.json({ id: "q-1", result: answered }));
    await expect(followQuestion(question, ask)).resolves.toEqual(answered);
    expect(ask).not.toHaveBeenCalled();
  });

  it("goes on looking while the server does not answer", async () => {
    server(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(followQuestion(question, ask)).resolves.toBeNull();
    server(async () => new Response(null, { status: 502 }));
    await expect(followQuestion(question, ask)).resolves.toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });
});
