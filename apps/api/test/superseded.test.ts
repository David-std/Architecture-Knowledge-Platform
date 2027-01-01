import { describe, expect, it } from "vitest";
import { afterWhatReplacedThem } from "../src/superseded.js";

const hit = (documentId: string, rank: number, replacedBy?: string) => ({
  documentId,
  rank,
  supersededBy: replacedBy
    ? [{ documentId: replacedBy, title: replacedBy }]
    : undefined,
});
const order = (hits: Array<{ documentId: string; rank?: number }>) =>
  hits.map(({ documentId, rank }) => `${rank} ${documentId}`);

describe("what is no longer in force", () => {
  it("goes right after what replaced it", () => {
    const { hits } = afterWhatReplacedThem({
      hits: [
        hit("old", 1, "new"),
        hit("other", 2),
        hit("new", 3),
        hit("last", 4),
      ],
      exploratoryHits: [],
    });
    expect(order(hits)).toEqual(["1 other", "2 new", "3 old", "4 last"]);
  });

  it("does so among confirmed and unconfirmed ones", () => {
    const { hits, exploratoryHits } = afterWhatReplacedThem({
      hits: [hit("old", 1, "new")],
      exploratoryHits: [hit("new", 2)],
    });
    expect(order(hits)).toEqual(["2 old"]);
    expect(order(exploratoryHits)).toEqual(["1 new"]);
  });

  it("follows a chain, and ends with two that replace each other", () => {
    const chain = afterWhatReplacedThem({
      hits: [hit("a", 1, "b"), hit("b", 2, "c"), hit("c", 3)],
      exploratoryHits: [],
    });
    expect(order(chain.hits)).toEqual(["1 c", "2 b", "3 a"]);
    const loop = afterWhatReplacedThem({
      hits: [hit("a", 1, "b"), hit("b", 2, "a")],
      exploratoryHits: [],
    });
    expect(loop.hits).toHaveLength(2);
  });

  it("stays where it is when what replaced it was not found", () => {
    const { hits } = afterWhatReplacedThem({
      hits: [hit("old", 1, "gone"), hit("other", 2)],
      exploratoryHits: [],
    });
    expect(order(hits)).toEqual(["1 old", "2 other"]);
  });
});
