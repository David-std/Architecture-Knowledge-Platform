import type { SearchHit } from "@akp/contracts";
import { describe, expect, it, vi } from "vitest";
import { retrievalAnswerabilityCandidateKey } from "@akp/retrieval";
import {
  confirmableByReading,
  PASSAGE_READER_UNAVAILABLE_WARNING,
  PASSAGES_READ,
  readPassages,
} from "../src/passage-reading.js";

const hit = (unitId: string, more: Partial<SearchHit> = {}) =>
  ({
    documentId: unitId,
    unitId,
    title: unitId,
    excerpt: `Text of ${unitId}`,
    score: 1,
    document: { path: `${unitId}.md`, title: unitId },
    ...more,
  }) as SearchHit;
const reader = (margins: Record<string, number>) => ({
  id: "test",
  read: vi.fn((_question: string, passages: readonly string[]) =>
    Promise.resolve(
      passages.map((text) => margins[text.split(". ")[0]!] ?? -20),
    ),
  ),
});
const names = (hits: Iterable<SearchHit>) =>
  [...hits].map(({ unitId }) => unitId);

describe("confirmableByReading", () => {
  it("leaves out what another document replaced", () => {
    const now = hit("now", { lifecycle: "ACTIVE" });
    const before = hit("before", { lifecycle: "SUPERSEDED" });
    const signals = [now, before].map((one) => ({
      candidateKey: retrievalAnswerabilityCandidateKey(one),
      passageSupport: { exactFactsMatched: true },
    })) as unknown as Parameters<typeof confirmableByReading>[1];
    expect(names(confirmableByReading([before, now], signals))).toEqual([
      "now",
    ]);
  });
});

describe("readPassages", () => {
  it("moves up the passage where the answer is read", async () => {
    const order = ["a", "b", "c", "d", "e", "f"].map((name) => hit(name));
    const result = await readPassages(reader({ f: 9, a: 1 }), {
      question: "what is it",
      order,
      confirmed: new Set(),
    });
    expect(names(result.order)).toEqual(["a", "f", "b", "c", "d", "e"]);
  });

  it("keeps the order found when no passage answers better than another", async () => {
    const order = ["a", "b", "c", "d"].map((name) => hit(name));
    const result = await readPassages(
      reader({ a: -12, b: -11, c: -10, d: -9 }),
      { question: "loose words", order, confirmed: new Set() },
    );
    expect(names(result.order)).toEqual(["a", "b", "c", "d"]);
  });

  it("holds back a confirmation where no answer is read, and never adds one", async () => {
    const [a, b, c] = [hit("a"), hit("b"), hit("c")];
    const result = await readPassages(reader({ a: -1, b: 1, c: 9 }), {
      question: "what is it",
      order: [a, b, c],
      confirmed: new Set([a, b]),
    });
    expect(names(result.confirmed)).toEqual(["b"]);
  });

  it("asks less of the passage that has a few loose words", async () => {
    const order = [hit("a")];
    const confirmed = new Set(order);
    const read = reader({ a: -6 });
    const kept = async (question: string) =>
      (await readPassages(read, { question, order, confirmed })).confirmed.size;
    expect(await kept("what is it?")).toBe(0);
    expect(await kept("refund policy")).toBe(1);
  });

  it("confirms where it reads the answer, if it may and nothing exact is against", async () => {
    const [a, b, c] = [hit("a"), hit("b"), hit("c")];
    const input = {
      question: "what is it",
      order: [a, b, c],
      confirmed: new Set<SearchHit>(),
    };
    const read = reader({ a: 1, b: 9, c: 9 });
    expect((await readPassages(read, input)).confirmed.size).toBe(0);
    const result = await readPassages(read, {
      ...input,
      confirmable: new Set([a, b]),
    });
    expect(names(result.confirmed)).toEqual(["b"]);
  });

  it("does not confirm what nobody read", async () => {
    const order = Array.from({ length: PASSAGES_READ + 1 }, (_, index) =>
      hit(`p${index}`),
    );
    const read = reader({});
    const result = await readPassages(read, {
      question: "what is it",
      order,
      confirmed: new Set([order.at(-1)!]),
    });
    expect(read.read.mock.calls[0]![1]).toHaveLength(PASSAGES_READ);
    expect(result.confirmed.size).toBe(0);
    expect(result.order.at(-1)).toBe(order.at(-1));
  });

  it("leaves alone what was asked for by its name", async () => {
    const named = hit("ADR-0004", {
      fusionContributions: [
        { channel: "exact", rank: 1, channelWeight: 1, reason: "id" },
      ],
    });
    const other = hit("other");
    const result = await readPassages(reader({ other: 9 }), {
      question: "ADR-0004",
      order: [named, other],
      confirmed: new Set([named]),
    });
    expect(names(result.order)).toEqual(["ADR-0004", "other"]);
    expect(names(result.confirmed)).toEqual(["ADR-0004"]);
  });

  it("leaves everything as it was when the reader fails, and says so", async () => {
    const order = [hit("a"), hit("b")];
    const confirmed = new Set([order[1]!]);
    const result = await readPassages(
      { id: "test", read: () => Promise.reject(new Error("no model")) },
      { question: "what is it", order, confirmed },
    );
    expect(result).toEqual({
      order,
      confirmed,
      warnings: [PASSAGE_READER_UNAVAILABLE_WARNING],
      read: 0,
    });
  });

  it("does not judge a page found by its picture by its text", async () => {
    const picture = hit("picture", {
      fusionContributions: [
        { channel: "visual", rank: 1, channelWeight: 1, reason: "looks alike" },
      ],
    });
    const read = reader({ b: 9 });
    const result = await readPassages(read, {
      question: "what is it",
      order: [hit("a"), picture, hit("b")],
      confirmed: new Set(),
    });
    expect(read.read.mock.calls[0]![1]).toHaveLength(2);
    expect(names(result.order)[1]).toBe("picture");
  });

  it("changes nothing without a reader", async () => {
    const order = [hit("a")];
    expect(
      await readPassages(undefined, {
        question: "x",
        order,
        confirmed: new Set(order),
      }),
    ).toEqual({ order, confirmed: new Set(order), warnings: [], read: 0 });
  });
});
