import type { SearchHit } from "@akp/contracts";
import { describe, expect, it } from "vitest";
import { fuseVisual, withoutRepeats } from "../src/visual.js";

const hit = (documentId: string, excerpt: string) =>
  ({ documentId, unitId: `${documentId}:${excerpt}`, excerpt }) as SearchHit;

describe("pictures among passages", () => {
  const passages = Array.from({ length: 5 }, (_, index) =>
    hit(`text-${index}`, `passage ${index}`),
  );

  it("do not displace the first passages by resemblance alone", () => {
    const fused = fuseVisual(passages, [hit("a", "page"), hit("b", "page")]);
    expect(fused.slice(0, 5)).toEqual(passages);
    expect(fused).toHaveLength(7);
  });

  it("lead when nothing written matches, and add to what both found", () => {
    const page = hit("a", "page");
    expect(fuseVisual([], [page])).toEqual([{ ...page, score: 0.5 / 61 }]);
    expect(fuseVisual(passages, [passages[3]!])[0]).toBe(passages[3]);
  });
});

describe("withoutRepeats", () => {
  it("keeps a repeated passage of a document once, at its best place", () => {
    const first = hit("a", "Quality Attribute  Workshop");
    const again = { ...hit("a", "quality attribute\nworkshop"), unitId: "x" };
    const other = hit("b", "Quality Attribute Workshop");
    expect(withoutRepeats([first, again, other])).toEqual([first, other]);
  });
});
