import { describe, expect, it } from "vitest";
import { readingParts, titleLevel, type ReadBlock } from "./reading";

const block = (id: string, more: Partial<ReadBlock> = {}): ReadBlock => ({
  id,
  kind: "paragraph",
  text: id,
  ...more,
});

describe("what was read of a document", () => {
  it("keeps its order, a part for each slide or sheet", () => {
    const parts = readingParts({
      blocks: [
        block("a", { locator: { slide: 1 } }),
        block("b", { locator: { slide: 1 } }),
        block("c", { locator: { slide: 2 } }),
      ],
    });
    expect(parts.map(({ kind, name }) => `${kind} ${name}`)).toEqual([
      "slide 1",
      "slide 2",
    ]);
    expect(parts[0]!.blocks.map(({ id }) => id)).toEqual(["a", "b"]);
  });

  it("is one whole without them, and leaves empty pieces out", () => {
    const [whole, ...rest] = readingParts({
      blocks: [
        block("a", { text: "  " }),
        block("b"),
        block("t", { kind: "table", text: "", rows: [["1"]] }),
      ],
    });
    expect(rest).toEqual([]);
    expect(whole!.kind).toBe("whole");
    expect(whole!.blocks.map(({ id }) => id)).toEqual(["b", "t"]);
    expect(readingParts({})).toEqual([]);
  });

  it("draws titles by their level", () => {
    expect(
      [1, 2, 4].map((level) => titleLevel(block("t", { metadata: { level } }))),
    ).toEqual([3, 4, 5]);
  });
});
