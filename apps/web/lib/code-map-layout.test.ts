import { describe, expect, it } from "vitest";
import {
  between,
  layersOf,
  layOut,
  orderWithoutCycles,
  pathOf,
  type LayoutBox,
  type LayoutLink,
  layOutPlace,
} from "./code-map-layout";

const box = (id: string, more: Partial<LayoutBox> = {}): LayoutBox => ({
  id,
  width: 160,
  height: 50,
  ...more,
});
const link = (text: string, uses = 1): LayoutLink => {
  const [from, to] = text.split(">") as [string, string];
  return { from, to, uses };
};
const view = { width: 900, height: 600 };

/** A place as busy as the screen ever shows. */
const busy = () => {
  const boxes = Array.from({ length: 60 }, (_, index) =>
    box(`n${index}`, {
      width: 120 + (index % 5) * 20,
      height: 46 + (index % 3) * 9,
      outside: index >= 50,
    }),
  );
  const links = Array.from({ length: 170 }, (_, index) => ({
    from: `n${(index * 7) % 60}`,
    to: `n${(index * 13 + 5) % 60}`,
    uses: 1 + (index % 9),
  }));
  return { boxes, links };
};

describe("the layout of a map", () => {
  it("puts who uses above what is used, under all of its users", () => {
    const layer = layersOf(
      ["web", "api", "store", "words"],
      [
        link("web>api"),
        link("api>store"),
        link("web>store"),
        link("store>words"),
      ],
    );
    expect([...layer].sort()).toEqual([
      ["api", 1],
      ["store", 2],
      ["web", 0],
      ["words", 3],
    ]);
  });

  it("breaks a circle where it is used the least", () => {
    const links = [link("a>b", 9), link("b>c", 9), link("c>a", 1)];
    expect(orderWithoutCycles(["c", "b", "a"], links)).toEqual(["a", "b", "c"]);
  });

  it("never puts one box over another, and stays inside its size", () => {
    const { boxes, links } = busy();
    const layout = layOut(boxes, links, { view });
    for (const [index, one] of layout.boxes.entries()) {
      expect(one.x).toBeGreaterThanOrEqual(0);
      expect(one.x + one.width).toBeLessThanOrEqual(layout.width);
      expect(one.y + one.height).toBeLessThanOrEqual(layout.height);
      for (const two of layout.boxes.slice(index + 1))
        expect(
          one.x + one.width <= two.x ||
            two.x + two.width <= one.x ||
            one.y + one.height <= two.y ||
            two.y + two.height <= one.y,
        ).toBe(true);
    }
  });

  it("takes the lines between the boxes, never behind one", () => {
    const { boxes, links } = busy();
    const layout = layOut(boxes, links, { view });
    expect(layout.links.length).toBeGreaterThan(150);
    for (const { from, to, points } of layout.links)
      points.slice(1).forEach((point, index) => {
        const before = points[index]!;
        if (Math.abs(before.x - point.x) > 0.5) return;
        const x = point.x;
        const [top, bottom] = [before.y, point.y].sort((a, b) => a - b) as [
          number,
          number,
        ];
        for (const one of layout.boxes)
          if (one.id !== from && one.id !== to)
            expect(
              x <= one.x ||
                x >= one.x + one.width ||
                bottom <= one.y ||
                top >= one.y + one.height,
            ).toBe(true);
      });
  });

  it("orders a row to cross as few lines as it can", () => {
    const layout = layOut(
      [box("a"), box("b"), box("x"), box("y")],
      [link("a>y"), link("b>x")],
      { view: { width: 400, height: 600 } },
    );
    const x = new Map(layout.boxes.map((one) => [one.id, one.x]));
    expect(x.get("a")! < x.get("b")!).toBe(x.get("y")! < x.get("x")!);
  });

  it("keeps what is outside at the edges and what is alone at the end", () => {
    const layout = layOut(
      [
        box("one"),
        box("two"),
        box("user", { outside: true }),
        box("used", { outside: true }),
        box("alone"),
      ],
      [link("user>one"), link("one>two"), link("two>used")],
      { view },
    );
    const row = Object.fromEntries(
      layout.boxes.map(({ id, row }) => [id, row]),
    );
    expect(row).toEqual({ user: 0, one: 1, two: 2, used: 3, alone: 4 });
  });

  it("cuts a wide layer into rows that fit the space", () => {
    const boxes = Array.from({ length: 24 }, (_, index) => box(`f${index}`));
    const layout = layOut(boxes, [], { view });
    expect(new Set(layout.boxes.map(({ row }) => row)).size).toBeGreaterThan(3);
    expect(layout.width / layout.height).toBeLessThan(3);
  });

  it("gives the same drawing for the same map", () => {
    const { boxes, links } = busy();
    expect(layOut(boxes, links, { view })).toEqual(
      layOut(boxes, links, { view }),
    );
    expect(layOut([], [], { view })).toMatchObject({ boxes: [], links: [] });
  });

  it("writes lines that leave and arrive upright", () => {
    expect(
      pathOf([
        { x: 0, y: 0 },
        { x: 0, y: 10 },
        { x: 20, y: 30 },
      ]),
    ).toBe("M0 0L0 10C0 20 20 20 20 30");
    expect(pathOf([])).toBe("");
  });
});

describe("between", () => {
  const box = (x: number, y: number) => ({ x, y, width: 100, height: 40 });
  it("leaves and arrives by the sides that face each other", () => {
    expect(between(box(0, 0), box(200, 100))).toMatch(/^M50 40C.* 250 100$/u);
    expect(between(box(200, 100), box(0, 0))).toMatch(/^M250 100C.* 50 40$/u);
  });
  it("goes under two boxes that are side by side", () => {
    expect(between(box(0, 0), box(200, 10))).toBe("M50 40C50 96 250 96 250 50");
  });
});

describe("a big place", () => {
  const boxes = Array.from({ length: 300 }, (_, index) => ({
    id: `c${index}`,
    width: 150 + (index % 5) * 20,
    height: 60 + (index % 4) * 40,
    group: `m${index % 9 === 0 ? 0 : index % 12}`,
  }));
  const links = boxes.slice(12).map(({ id }, index) => ({
    from: id,
    to: `c${index % 3 ? index : (index * 7) % 300}`,
    uses: 1,
  }));
  const view = { width: 1100, height: 760 };
  const place = layOutPlace(boxes, links, { view, least: 0.7 });

  it("fills the screen instead of going down for ever", () => {
    const shape = place.width / place.height;
    expect(shape).toBeGreaterThan((view.width / view.height) * 0.5);
    expect(shape).toBeLessThan((view.width / view.height) * 1.7);
    expect(place.boxes).toHaveLength(300);
    expect(place.frames).toHaveLength(12);
  });

  it("keeps every box in its frame, and no frame over another", () => {
    const frame = new Map(place.frames.map((one) => [one.id, one]));
    for (const box of place.boxes) {
      const own = frame.get(box.group!)!;
      expect(box.x).toBeGreaterThanOrEqual(own.x);
      expect(box.y).toBeGreaterThanOrEqual(own.y);
      expect(box.x + box.width).toBeLessThanOrEqual(own.x + own.width);
      expect(box.y + box.height).toBeLessThanOrEqual(own.y + own.height);
    }
    for (const [index, one] of place.frames.entries())
      for (const other of place.frames.slice(index + 1))
        expect(
          one.x + one.width <= other.x ||
            other.x + other.width <= one.x ||
            one.y + one.height <= other.y ||
            other.y + other.height <= one.y,
        ).toBe(true);
  });

  it("leaves for later the lines between frames, and small places as they were", () => {
    const group = new Map(boxes.map((box) => [box.id, box.group]));
    for (const link of place.links)
      expect(Boolean(link.far)).toBe(
        group.get(link.from) !== group.get(link.to),
      );
    const few = boxes.slice(0, 20);
    expect(layOutPlace(few, links, { view })).toEqual(
      layOut(few, links, { view }),
    );
  });
});
