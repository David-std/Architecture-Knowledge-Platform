import { beforeEach, describe, expect, it } from "vitest";
import {
  observeProviderCall,
  providerActivationLabel,
  providerActivationSnapshot,
  recordProviderActivation,
  resetProviderActivations,
} from "../src/index.js";

describe("provider activation counters", () => {
  beforeEach(() => resetProviderActivations());

  it("counts selections, failures and fallbacks per capability and provider", () => {
    recordProviderActivation("extraction", "docling", "SELECTED");
    recordProviderActivation("extraction", "docling", "SELECTED");
    recordProviderActivation("extraction", "docling", "FALLBACK");
    recordProviderActivation("reranker", "local-bge-reranker", "FAILED");
    expect(providerActivationSnapshot().counters).toEqual([
      {
        capability: "extraction",
        provider: "docling",
        outcome: "FALLBACK",
        count: 1,
      },
      {
        capability: "extraction",
        provider: "docling",
        outcome: "SELECTED",
        count: 2,
      },
      {
        capability: "reranker",
        provider: "local-bge-reranker",
        outcome: "FAILED",
        count: 1,
      },
    ]);
  });

  it("never retains paths, URLs, text, secrets or identities as labels", () => {
    for (const unsafe of [
      "D:\\models\\someone\\reader.onnx",
      "/home/someone/private.pdf",
      "https://api.example.test/v1?key=secret",
      "What did the board decide about salaries?",
      "someone@example.test",
      "sk-live-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "",
      42,
    ]) {
      expect(providerActivationLabel(unsafe)).toBe("unlisted");
      recordProviderActivation("reader", unsafe as string, "SELECTED");
    }
    const serialized = JSON.stringify(providerActivationSnapshot());
    expect(serialized).not.toMatch(/someone|example|secret|board|sk-live/);
    expect(providerActivationSnapshot().counters).toEqual([
      {
        capability: "reader",
        provider: "unlisted",
        outcome: "SELECTED",
        count: 8,
      },
    ]);
  });

  it("ignores capabilities and outcomes outside the declared sets", () => {
    recordProviderActivation("crawler" as never, "docling", "SELECTED");
    recordProviderActivation("ocr", "tesseract-ocr", "RETRIED" as never);
    expect(providerActivationSnapshot().counters).toEqual([]);
  });

  it("bounds the number of series", () => {
    for (let index = 0; index < 400; index += 1)
      recordProviderActivation("extraction", `provider-${index}`, "SELECTED");
    expect(providerActivationSnapshot().counters).toHaveLength(256);
  });

  it("counts a provider call that throws as selected and failed", async () => {
    await expect(
      observeProviderCall("translation", "openai-compatible-translation", () =>
        Promise.reject(new Error("TIMEOUT")),
      ),
    ).rejects.toThrow("TIMEOUT");
    await observeProviderCall(
      "translation",
      "openai-compatible-translation",
      () => Promise.resolve("ok"),
    );
    expect(
      providerActivationSnapshot().counters.map(
        ({ outcome, count }) => `${outcome}:${count}`,
      ),
    ).toEqual(["FAILED:1", "SELECTED:2"]);
  });
});
