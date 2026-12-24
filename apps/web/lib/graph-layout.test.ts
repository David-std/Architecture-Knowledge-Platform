import { describe, expect, it } from "vitest";
import { constellation, distinctName, namesThatFit } from "./graph-layout";

const view = { width: 960, height: 600 };
const sizes = Array.from({ length: 60 }, (_, index) => ({
  id: `n${index}`,
  radius: index < 4 ? 20 : 8,
}));
const links = sizes
  .slice(4)
  .map(({ id }, index) => ({ from: id, to: `n${index % 4}` }));

describe("constellation", () => {
  const stars = constellation(sizes, links, view);
  const at = new Map(stars.map((star) => [star.id, star]));
  const apart = (one: string, other: string) =>
    Math.hypot(
      at.get(one)!.x - at.get(other)!.x,
      at.get(one)!.y - at.get(other)!.y,
    );

  it("draws the same every time, inside the drawing", () => {
    expect(constellation(sizes, links, view)).toEqual(stars);
    for (const { x, y, radius } of stars) {
      expect(x - radius).toBeGreaterThanOrEqual(0);
      expect(x + radius).toBeLessThanOrEqual(view.width);
      expect(y - radius).toBeGreaterThanOrEqual(0);
      expect(y + radius).toBeLessThanOrEqual(view.height);
    }
  });

  it("puts what is related closer than what is not", () => {
    const mean = (values: number[]) =>
      values.reduce((sum, value) => sum + value, 0) / values.length;
    const related = mean(links.map(({ from, to }) => apart(from, to)));
    const others = mean(
      links.map(({ from }, index) => apart(from, `n${(index + 1) % 4}`)),
    );
    expect(related).toBeLessThan(others * 0.6);
  });

  it("has nothing to say about nothing", () => {
    expect(constellation([], [], view)).toEqual([]);
  });
});

describe("names", () => {
  it("tells apart the files that are all called the same", () => {
    expect(distinctName("index.ts", "packages/retrieval/src/index.ts")).toBe(
      "retrieval/index.ts",
    );
    expect(distinctName("auth.ts", "apps/api/src/auth.ts")).toBe("auth.ts");
    expect(distinctName("index.ts", "index.ts")).toBe("index.ts");
  });

  it("leaves out the one that would fall on another", () => {
    const text = "a long name";
    expect([
      ...namesThatFit([
        { id: "first", x: 100, y: 100, text },
        { id: "over", x: 120, y: 105, text },
        { id: "below", x: 120, y: 130, text },
      ]),
    ]).toEqual(["first", "below"]);
  });
});
