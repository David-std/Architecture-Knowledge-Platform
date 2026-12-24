/**
 * Places the parts of a map in rows: who uses on top, what is used below.
 * The same input always gives the same drawing, so a place looks the same to
 * everyone who opens it.
 */
export interface LayoutBox {
  id: string;
  width: number;
  height: number;
  /** Not part of the place: it goes in a row of its own at the edge. */
  outside?: boolean;
  /** Drawn together with the others of its group, in a frame. */
  group?: string;
}
export interface LayoutLink {
  from: string;
  to: string;
  uses: number;
}
export interface Point {
  x: number;
  y: number;
}
export interface PlacedBox extends LayoutBox, Point {
  row: number;
}
export interface PlacedLink extends LayoutLink {
  points: Point[];
  /** It goes from one frame to another: seen when one of its ends is. */
  far?: boolean;
}
export interface Frame extends Point {
  id: string;
  width: number;
  height: number;
}
export interface Layout {
  width: number;
  height: number;
  boxes: PlacedBox[];
  links: PlacedLink[];
  frames: Frame[];
}
export interface LayoutOptions {
  /** The space it will be seen in: rows are cut to make the best use of it. */
  view: { width: number; height: number };
  /** From this scale on, seeing it whole is what counts. */
  least?: number;
  /** Smaller than that, it is as wide as the space at this scale. */
  readable?: number;
  gapX?: number;
  gapY?: number;
  /** Between the rows of one layer, which only lines of others cross. */
  gapWithin?: number;
}

const SWEEPS = 12;
const byId = (left: string, right: string) =>
  left < right ? -1 : left > right ? 1 : 0;

/**
 * An order in which as few uses as possible go backwards: what only uses
 * first, what is only used last, and in a circle whoever uses the most.
 */
export function orderWithoutCycles(
  ids: readonly string[],
  links: readonly LayoutLink[],
): string[] {
  const left = new Set([...ids].sort(byId));
  const own = links.filter(
    ({ from, to }) => from !== to && left.has(from) && left.has(to),
  );
  const first: string[] = [];
  const last: string[] = [];
  const weigh = (id: string) => {
    let out = 0;
    let into = 0;
    for (const link of own) {
      if (link.from === id && left.has(link.to)) out += link.uses;
      if (link.to === id && left.has(link.from)) into += link.uses;
    }
    return { id, out, into };
  };
  while (left.size) {
    const now = [...left].map(weigh);
    const sinks = now.filter(({ out }) => !out);
    const sources = now.filter(({ into, out }) => !into && out);
    if (sinks.length || sources.length) {
      last.unshift(...sinks.map(({ id }) => id));
      first.push(...sources.map(({ id }) => id));
      for (const { id } of [...sinks, ...sources]) left.delete(id);
      continue;
    }
    const next = now.reduce((best, one) =>
      one.out - one.into > best.out - best.into ? one : best,
    );
    first.push(next.id);
    left.delete(next.id);
  }
  return [...first, ...last];
}

/** The layer of each one: under everything that uses it. */
export function layersOf(
  ids: readonly string[],
  links: readonly LayoutLink[],
): Map<string, number> {
  const order = orderWithoutCycles(ids, links);
  const position = new Map(order.map((id, index) => [id, index]));
  const users = new Map<string, string[]>();
  for (const { from, to } of links) {
    const [a, b] = [position.get(from), position.get(to)];
    if (a === undefined || b === undefined || a === b) continue;
    // One that goes backwards counts as if it went down.
    const [upper, lower] = a < b ? [from, to] : [to, from];
    users.set(lower, [...(users.get(lower) ?? []), upper]);
  }
  const layer = new Map<string, number>();
  for (const id of order)
    layer.set(
      id,
      Math.max(-1, ...(users.get(id) ?? []).map((user) => layer.get(user)!)) +
        1,
    );
  return layer;
}

/** Cuts a layer into rows of similar width, none wider than asked. */
function cut(boxes: LayoutBox[], widest: number, gapX: number): LayoutBox[][] {
  const total = boxes.reduce((sum, box) => sum + box.width + gapX, -gapX);
  const goal = total / Math.max(1, Math.ceil(total / widest));
  const rows: LayoutBox[][] = [[]];
  let used = 0;
  for (const box of boxes) {
    const row = rows.at(-1)!;
    if (
      row.length &&
      (used + box.width / 2 > goal || used + box.width > widest)
    ) {
      rows.push([box]);
      used = box.width + gapX;
    } else {
      row.push(box);
      used += box.width + gapX;
    }
  }
  return rows.filter((row) => row.length);
}

/** With more than these, a place is drawn to fill the screen and not to be
 * read at once: one gets closer to what is of interest. */
const MANY = 40;
const FRAME = { side: 20, title: 44, bottom: 20, between: 90 };

/**
 * A big place by groups: each one laid out as a small place in a frame, and
 * the frames set side by side to fill the space it will be seen in. What
 * goes from one to another is not drawn until someone asks: together they
 * hide everything else.
 */
export function layOutPlace(
  boxes: readonly LayoutBox[],
  links: readonly LayoutLink[],
  options: LayoutOptions,
): Layout {
  const groups = new Map<string, LayoutBox[]>();
  for (const box of boxes)
    if (box.group !== undefined)
      groups.set(box.group, [...(groups.get(box.group) ?? []), box]);
  if (boxes.length <= MANY) return layOut(boxes, links, options);
  const shape = options.view.width / options.view.height;
  if (groups.size < 2) return layOut(boxes, links, { ...options, least: 0 });

  const groupOf = new Map(boxes.map(({ id, group = "" }) => [id, group]));
  const own = new Map<string, LayoutLink[]>();
  const far: PlacedLink[] = [];
  for (const link of links) {
    const [from, to] = [groupOf.get(link.from), groupOf.get(link.to)];
    if (from === undefined || to === undefined) continue;
    if (from === to) own.set(from, [...(own.get(from) ?? []), link]);
    else far.push({ ...link, points: [], far: true });
  }
  const inner = [...groups]
    .map(([id, held]) => {
      const area = held.reduce(
        (sum, { width, height }) => sum + (width + 26) * (height + 44),
        0,
      );
      const width = Math.sqrt(area * 1.5);
      return {
        id,
        layout: layOut(held, own.get(id) ?? [], {
          ...options,
          least: 0,
          view: { width, height: width / 1.5 },
        }),
      };
    })
    .map(({ id, layout }) => ({
      id,
      layout,
      width: layout.width + FRAME.side * 2,
      height: layout.height + FRAME.title + FRAME.bottom,
    }))
    .sort(
      (one, other) =>
        other.height - one.height ||
        other.width - one.width ||
        byId(one.id, other.id),
    );

  // The width of the whole that leaves it biggest on the screen.
  const all = inner.reduce((sum, { width, height }) => sum + width * height, 0);
  const widest = Math.max(...inner.map(({ width }) => width));
  let best: { places: Point[]; width: number; height: number } | null = null;
  for (let step = 0.7; step <= 1.8; step += 0.05) {
    const tried = pack(inner, Math.max(widest, Math.sqrt(all * shape) * step));
    const fits = ({ width, height }: { width: number; height: number }) =>
      Math.min(options.view.width / width, options.view.height / height);
    if (!best || fits(tried) > fits(best)) best = tried;
  }
  const { places, width, height } = best!;
  return {
    width,
    height,
    frames: inner.map(({ id, width: wide, height: high }, index) => ({
      id,
      ...places[index]!,
      width: wide,
      height: high,
    })),
    boxes: inner.flatMap(({ layout }, index) =>
      layout.boxes.map((box) => ({
        ...box,
        x: box.x + places[index]!.x + FRAME.side,
        y: box.y + places[index]!.y + FRAME.title,
      })),
    ),
    links: [
      ...inner.flatMap(({ layout }, index) =>
        layout.links.map((link) => ({
          ...link,
          points: link.points.map(({ x, y }) => ({
            x: x + places[index]!.x + FRAME.side,
            y: y + places[index]!.y + FRAME.title,
          })),
        })),
      ),
      ...far,
    ],
  };
}

/** Each frame where it ends highest, over the ones already set. */
function pack(
  frames: ReadonlyArray<{ width: number; height: number }>,
  widest: number,
): { places: Point[]; width: number; height: number } {
  // The outline of what is set: from each x on, down to where it is taken.
  let outline = [{ x: 0, y: 0 }];
  const places: Point[] = [];
  let [right, bottom] = [0, 0];
  for (const { width, height } of frames) {
    const under = (x: number) =>
      Math.max(
        ...outline.flatMap((step, index) => {
          const end = outline[index + 1]?.x ?? Infinity;
          return step.x < x + width && end > x ? [step.y] : [];
        }),
      );
    const [place] = outline
      .map(({ x }) => ({ x, y: under(x) }))
      .filter(({ x }) => x === 0 || x + width <= widest)
      .sort((one, other) => one.y - other.y || one.x - other.x);
    places.push(place!);
    const end = place!.x + width + FRAME.between;
    const low = place!.y + height + FRAME.between;
    const after = [...outline].reverse().find(({ x }) => x <= end)!.y;
    outline = [
      ...outline.filter(({ x }) => x < place!.x),
      { x: place!.x, y: low },
      { x: end, y: after },
      ...outline.filter(({ x }) => x > end),
    ];
    right = Math.max(right, place!.x + width);
    bottom = Math.max(bottom, place!.y + height);
  }
  return { places, width: right, height: bottom };
}

export function layOut(
  boxes: readonly LayoutBox[],
  given: readonly LayoutLink[],
  {
    view,
    least = 0,
    readable = 1,
    gapX = 26,
    gapY = 52,
    gapWithin = 26,
  }: LayoutOptions,
): Layout {
  const known = new Map(boxes.map((box) => [box.id, box]));
  const links = given.filter(
    ({ from, to }) => from !== to && known.has(from) && known.has(to),
  );
  if (!boxes.length)
    return { width: 0, height: 0, boxes: [], links: [], frames: [] };
  const linked = new Set(links.flatMap(({ from, to }) => [from, to]));
  const inside = boxes.filter((box) => !box.outside && linked.has(box.id));
  const loose = boxes.filter((box) => !linked.has(box.id));
  const layer = layersOf(
    inside.map(({ id }) => id),
    links,
  );
  const layers: LayoutBox[][] = [];
  for (const box of inside) (layers[layer.get(box.id)!] ??= []).push(box);

  const above: LayoutBox[] = [];
  const below: LayoutBox[] = [];
  for (const box of boxes) {
    if (!box.outside || !linked.has(box.id)) continue;
    const net = links.reduce(
      (sum, { from, to, uses }) =>
        sum + (from === box.id ? uses : to === box.id ? -uses : 0),
      0,
    );
    (net > 0 ? above : below).push(box);
  }
  const groups = [above, ...layers, below, loose].filter(
    (group) => group?.length,
  );

  // Few layers in a wide space want long rows; many want them short.
  const widths = boxes.map(({ width }) => width);
  const narrowest = Math.max(...widths);
  const everything = widths.reduce((sum, width) => sum + width + gapX, 0);
  let best: { rows: LayoutBox[][]; gaps: number[]; worth: number } | null =
    null;
  for (let columns = 2; columns <= 14; columns += 1) {
    const widest = Math.min(everything, columns * (narrowest * 0.8 + gapX));
    const cuts = groups.map((group) => cut(group, widest, gapX));
    const rows = cuts.flat();
    const gaps = cuts.flatMap((cut) =>
      cut.map((_, index) => (index < cut.length - 1 ? gapWithin : gapY)),
    );
    const width = Math.max(
      ...rows.map((row) =>
        row.reduce((sum, box) => sum + box.width + gapX, -gapX),
      ),
    );
    const height = rows.reduce(
      (sum, row, index) =>
        sum + Math.max(...row.map((box) => box.height)) + gaps[index]!,
      -gapY,
    );
    const whole = Math.min(view.width / width, view.height / height);
    const worth =
      whole >= least
        ? 1 + whole
        : width * readable <= view.width
          ? (width * readable) / view.width
          : -width;
    if (!best || worth > best.worth + 1e-6) best = { rows, gaps, worth };
  }
  const { rows, gaps } = best!;

  const middle = new Map<string, number>();
  const rowOf = new Map<string, number>();
  const spread = (row: LayoutBox[]) => {
    let x = -row.reduce((sum, box) => sum + box.width + gapX, -gapX) / 2;
    for (const box of row) {
      middle.set(box.id, x + box.width / 2);
      x += box.width + gapX;
    }
  };
  rows.forEach((row, index) => {
    for (const box of row) rowOf.set(box.id, index);
    spread(row);
  });
  const near = new Map<string, Array<{ id: string; weight: number }>>();
  for (const { from, to } of links) {
    const weight = 1 / Math.max(1, Math.abs(rowOf.get(from)! - rowOf.get(to)!));
    near.set(from, [...(near.get(from) ?? []), { id: to, weight }]);
    near.set(to, [...(near.get(to) ?? []), { id: from, weight }]);
  }
  const pull = (id: string) => {
    const around = near.get(id);
    if (!around) return middle.get(id)!;
    const total = around.reduce((sum, one) => sum + one.weight, 0);
    return (
      around.reduce((sum, one) => sum + middle.get(one.id)! * one.weight, 0) /
      total
    );
  };
  const crossings = () => countCrossings(links, rowOf, middle);
  let fewest = crossings();
  let kept = rows.map((row) => [...row]);
  for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
    const order = rows.map((_, index) => index);
    if (sweep % 2) order.reverse();
    for (const index of order) {
      const wanted = new Map(rows[index]!.map(({ id }) => [id, pull(id)]));
      rows[index]!.sort(
        (left, right) =>
          wanted.get(left.id)! - wanted.get(right.id)! ||
          byId(left.id, right.id),
      );
      spread(rows[index]!);
    }
    const now = crossings();
    if (now < fewest) {
      fewest = now;
      kept = rows.map((row) => [...row]);
    }
  }
  kept.forEach(spread);

  const wide = Math.max(
    ...kept.map((row) =>
      row.reduce((sum, box) => sum + box.width + gapX, -gapX),
    ),
  );
  // Room at the sides for the lines that go round the rows.
  const margin = 28;
  const placed = new Map<string, PlacedBox>();
  const bands: Array<{ top: number; bottom: number }> = [];
  let y = 0;
  kept.forEach((row, index) => {
    const height = Math.max(...row.map((box) => box.height));
    for (const box of row)
      placed.set(box.id, {
        ...box,
        row: index,
        x: middle.get(box.id)! - box.width / 2 + wide / 2 + margin,
        y,
      });
    bands.push({ top: y, bottom: y + height });
    y += height + gaps[index]!;
  });
  return {
    width: wide + margin * 2,
    height: y - gapY,
    boxes: boxes.map(({ id }) => placed.get(id)!),
    links: route(links, placed, kept, bands, gapX, gapY),
    frames: [],
  };
}

function countCrossings(
  links: readonly LayoutLink[],
  row: ReadonlyMap<string, number>,
  x: ReadonlyMap<string, number>,
): number {
  const lines = links.map(({ from, to }) => {
    const [a, b] = row.get(from)! <= row.get(to)! ? [from, to] : [to, from];
    return {
      top: row.get(a)!,
      bottom: row.get(b)!,
      a: x.get(a)!,
      b: x.get(b)!,
    };
  });
  const at = (line: (typeof lines)[number], y: number) =>
    line.a +
    ((line.b - line.a) * (y - line.top)) / Math.max(1, line.bottom - line.top);
  let count = 0;
  for (let i = 0; i < lines.length; i += 1)
    for (let j = i + 1; j < lines.length; j += 1) {
      const [one, two] = [lines[i]!, lines[j]!];
      const top = Math.max(one.top, two.top);
      const bottom = Math.min(one.bottom, two.bottom);
      if (top >= bottom) continue;
      if (
        (at(one, top) - at(two, top)) * (at(one, bottom) - at(two, bottom)) <
        0
      )
        count += 1;
    }
  return count;
}

/**
 * Lines leave from below a box and arrive from above, and cross the rows in
 * between through the space between two boxes, never behind one.
 */
function route(
  links: readonly LayoutLink[],
  placed: ReadonlyMap<string, PlacedBox>,
  rows: readonly LayoutBox[][],
  bands: ReadonlyArray<{ top: number; bottom: number }>,
  gapX: number,
  gapY: number,
): PlacedLink[] {
  const centre = (id: string) => {
    const box = placed.get(id)!;
    return box.x + box.width / 2;
  };
  const goesDown = ({ from, to }: LayoutLink) =>
    placed.get(from)!.row < placed.get(to)!.row;
  // Where each line touches its two boxes, in the order of where it goes.
  const ports = new Map<string, Array<{ link: LayoutLink; other: string }>>();
  const touch = (key: string, link: LayoutLink, other: string) =>
    void ports.set(key, [...(ports.get(key) ?? []), { link, other }]);
  for (const link of links) {
    const same = placed.get(link.from)!.row === placed.get(link.to)!.row;
    const down = same || goesDown(link);
    touch(`${link.from}\0${down ? "bottom" : "top"}`, link, link.to);
    touch(
      `${link.to}\0${same ? "bottom" : down ? "top" : "bottom"}`,
      link,
      link.from,
    );
  }
  const portOf = new Map<string, number>();
  for (const [key, ends] of ports) {
    const id = key.split("\0")[0]!;
    const box = placed.get(id)!;
    ends.sort(
      (left, right) =>
        centre(left.other) - centre(right.other) ||
        byId(left.other, right.other),
    );
    const step = Math.min(14, (box.width - 32) / Math.max(1, ends.length - 1));
    ends.forEach(({ link }, index) =>
      portOf.set(
        `${id}\0${link.from}\0${link.to}`,
        centre(id) + (index - (ends.length - 1) / 2) * step,
      ),
    );
  }
  const passing = new Map<string, Array<{ point: Point[]; from: number }>>();
  const drawn = links.map((link) => {
    const [a, b] = [placed.get(link.from)!, placed.get(link.to)!];
    const startX = portOf.get(`${a.id}\0${link.from}\0${link.to}`)!;
    const endX = portOf.get(`${b.id}\0${link.from}\0${link.to}`)!;
    if (a.row === b.row) {
      const low = bands[a.row]!.bottom;
      return {
        ...link,
        points: [
          { x: startX, y: a.y + a.height },
          { x: startX, y: low },
          { x: (startX + endX) / 2, y: low + gapY * 0.45 },
          { x: endX, y: low },
          { x: endX, y: b.y + b.height },
        ],
      };
    }
    const down = a.row < b.row;
    const step = down ? 1 : -1;
    const points: Point[] = [
      { x: startX, y: down ? a.y + a.height : a.y },
      ...(down && a.y + a.height < bands[a.row]!.bottom
        ? [{ x: startX, y: bands[a.row]!.bottom }]
        : []),
    ];
    let x = startX;
    for (let row = a.row + step; row !== b.row; row += step) {
      const wanted = x + (endX - x) / (Math.abs(b.row - row) + 1);
      const boxes = rows[row]!.map(({ id }) => placed.get(id)!);
      const start = boxes[0]!.x;
      const end = boxes.at(-1)!.x + boxes.at(-1)!.width;
      let gap = -1;
      x = wanted;
      if (wanted > start - gapX / 2 && wanted < end + gapX / 2) {
        const spaces = [
          start - gapX / 2,
          ...boxes.map((box) => box.x + box.width + gapX / 2),
        ];
        gap = spaces.reduce(
          (nearest, space, index) =>
            Math.abs(space - wanted) < Math.abs(spaces[nearest]! - wanted)
              ? index
              : nearest,
          0,
        );
        x = spaces[gap]!;
      }
      const { top, bottom } = bands[row]!;
      const through = [
        { x, y: down ? top : bottom },
        { x, y: down ? bottom : top },
      ];
      points.push(...through);
      if (gap >= 0) {
        const key = `${row}\0${gap}`;
        passing.set(key, [
          ...(passing.get(key) ?? []),
          { point: through, from: startX + endX },
        ]);
      }
    }
    if (!down && b.y + b.height < bands[b.row]!.bottom)
      points.push({ x: endX, y: bands[b.row]!.bottom });
    points.push({ x: endX, y: down ? b.y : b.y + b.height });
    return { ...link, points };
  });
  for (const lines of passing.values()) {
    lines.sort((left, right) => left.from - right.from);
    const step = Math.min(4, (gapX - 8) / Math.max(1, lines.length - 1));
    lines.forEach(({ point }, index) => {
      const shift = (index - (lines.length - 1) / 2) * step;
      for (const one of point) one.x += shift;
    });
  }
  return drawn;
}

const n = (value: number) => Math.round(value * 10) / 10;

/** The points as a line that leaves and arrives upright. */
export function pathOf(points: readonly Point[]): string {
  const [first, ...rest] = points;
  if (!first) return "";
  let from = first;
  let path = `M${n(first.x)} ${n(first.y)}`;
  for (const point of rest) {
    if (Math.abs(point.x - from.x) < 0.5)
      path += `L${n(point.x)} ${n(point.y)}`;
    else {
      const half = (point.y - from.y) / 2;
      path += `C${n(from.x)} ${n(from.y + half)} ${n(point.x)} ${n(point.y - half)} ${n(point.x)} ${n(point.y)}`;
    }
    from = point;
  }
  return path;
}

/** The line between two boxes that someone moved, leaving the facing sides. */
export function between(
  from: Point & { width: number; height: number },
  to: Point & { width: number; height: number },
): string {
  const [a, b] = [from.x + from.width / 2, to.x + to.width / 2];
  // Side by side there is no room between them: it goes under both.
  if (from.y < to.y + to.height && to.y < from.y + from.height) {
    const [start, end] = [from.y + from.height, to.y + to.height];
    const low = Math.max(start, end) + 46;
    return `M${n(a)} ${n(start)}C${n(a)} ${n(low)} ${n(b)} ${n(low)} ${n(b)} ${n(end)}`;
  }
  const down = from.y < to.y;
  return pathOf([
    { x: a, y: down ? from.y + from.height : from.y },
    { x: b, y: down ? to.y : to.y + to.height },
  ]);
}
