/**
 * The cover of a knowledge base: its reading room, seen from inside. Every
 * base has its own, with other walls, arches, books and lamps, always the same
 * for the same base; outside its windows it is the hour it is.
 *
 * It is a strip: wide screens show all of it, a phone only the middle. The top
 * and the bottom may be cut.
 */
import {
  GLOW,
  INK,
  LIGHTS,
  OCHRE,
  OXIDE,
  PAPER,
  rect,
  type Light,
} from "./artwork";
import { sequence } from "./shelf";

const WIDTH = 1600;
const HEIGHT = 240;
const MIDDLE = WIDTH / 2;
/** Where arches start to curve, where the floor starts, where tables reach. */
const SPRING = 116;
const FLOOR = 204;
const TABLE = 168;
const PIER = 24;
const WOOD = "#5a3a26";
const SAGE = "#8f9672";

/** Wall, the band around its arches, and the floor. */
const ROOMS = [
  ["#e2c497", "#f3e3c6", "#8a5636"],
  ["#a83a16", "#c8623a", "#4a2f21"],
  ["#b7bb98", "#dcdcc2", "#77503a"],
  ["#c9882f", "#e6b768", "#5a3a26"],
] as const;
/** What someone put at the head of a base instead of its own room. */
export interface BaseCover {
  design?: string;
  /** When the uploaded picture was put, for its address to change with it. */
  image?: string;
}

/** Rooms to choose from: walls, how the bays go, and what opens in the middle. */
export const DESIGNS = [
  {
    id: "arena",
    room: ["#e2c497", "#f3e3c6", "#8a5636"],
    rhythm: 0,
    outside: true,
    seed: 11,
  },
  {
    id: "teja",
    room: ["#a83a16", "#c8623a", "#4a2f21"],
    rhythm: 1,
    outside: true,
    seed: 29,
  },
  {
    id: "salvia",
    room: ["#b7bb98", "#dcdcc2", "#77503a"],
    rhythm: 2,
    outside: false,
    seed: 47,
  },
  {
    id: "ocre",
    room: ["#c9882f", "#e6b768", "#5a3a26"],
    rhythm: 1,
    outside: false,
    seed: 63,
  },
  {
    id: "tinta",
    room: ["#2c3440", "#55617a", "#3a2a20"],
    rhythm: 0,
    outside: true,
    seed: 81,
  },
  {
    id: "bosque",
    room: ["#3f4a35", "#7c8a63", "#4a2f21"],
    rhythm: 2,
    outside: true,
    seed: 97,
  },
  {
    id: "rosa",
    room: ["#d9a793", "#f0d5c5", "#7a4a3a"],
    rhythm: 1,
    outside: true,
    seed: 113,
  },
  {
    id: "ciruela",
    room: ["#5a3040", "#94596a", "#3b2420"],
    rhythm: 2,
    outside: false,
    seed: 131,
  },
  {
    id: "cal",
    room: ["#efe8db", "#d3c4a9", "#a3774f"],
    rhythm: 0,
    outside: false,
    seed: 149,
  },
  {
    id: "laguna",
    room: ["#5f8482", "#a9c3ba", "#5a3a26"],
    rhythm: 1,
    outside: true,
    seed: 167,
  },
  {
    id: "carbon",
    room: ["#2a2521", "#a83a16", "#5a3a26"],
    rhythm: 2,
    outside: true,
    seed: 181,
  },
  {
    id: "trigo",
    room: ["#d8b25a", "#f3e3c6", "#6a3b22"],
    rhythm: 0,
    outside: true,
    seed: 199,
  },
] as const;
export type Design = (typeof DESIGNS)[number];
export const designOf = (id: string | null | undefined): Design | undefined =>
  DESIGNS.find((design) => design.id === id);

const BOOKS = [OXIDE, PAPER, OCHRE, SAGE, "#d9b98f", "#c8623a"];
/** Widths of the bays from the middle one outwards; the last ones repeat. */
const RHYTHMS = [
  [204, 122, 176],
  [196, 158, 158],
  [208, 116, 116, 184],
] as const;

type Next = (below: number) => number;

/** The number a base's room is drawn from. */
export function roomSeed(base: string): number {
  let hash = 7;
  for (const character of base)
    hash = (hash * 31 + character.codePointAt(0)!) % 2_147_483_629;
  return hash + 1;
}

export const isRoomSeed = (value: string | null): value is string =>
  value !== null && /^[1-9]\d{0,9}$/.test(value);

/** Served by the same address as the other illustration. */
export const readingRoomUrl = (light: Light, base: string) =>
  `/api/artwork?sala=${roomSeed(base)}&luz=${light}&v=1`;

/** The cover of a base: its picture, the room chosen for it, or its own. */
export const coverUrl = (
  light: Light,
  base: string,
  cover: BaseCover | null | undefined,
): string =>
  cover?.image
    ? `/api/covers/${base}?v=${cover.image}`
    : designOf(cover?.design)
      ? `/api/artwork?diseno=${cover!.design}&luz=${light}&v=1`
      : readingRoomUrl(light, base);

const arch = (x: number, width: number, grow = 0, floor = FLOOR) => {
  const half = width / 2 + grow;
  return `M${x - half} ${floor}V${SPRING}A${half} ${half} 0 0 1 ${x + half} ${SPRING}V${floor}Z`;
};

function spines(
  next: Next,
  from: number,
  to: number,
  base: number,
  room: number,
): string {
  const parts: string[] = [];
  for (let left = from; left < to - 6;) {
    const wide = Math.min(6 + next(4) * 2, to - left);
    const tall = Math.round(room * (0.6 + next(5) * 0.08));
    if (next(9) === 0) {
      left += 9;
      continue;
    }
    parts.push(rect(left, base - tall, wide, tall, BOOKS[next(BOOKS.length)]!));
    if (wide > 9)
      parts.push(rect(left, base - tall + 5, wide, 2, INK, ' opacity=".35"'));
    left += wide + 1;
  }
  return parts.join("");
}

function shelves(next: Next, x: number, width: number): string {
  const left = x - width / 2;
  const parts = [rect(left, 0, width, FLOOR, "#33231a")];
  for (let base = FLOOR - 6; base > 30; base -= 29)
    parts.push(
      spines(next, left + 4, left + width - 4, base, 25),
      rect(left, base, width, 4, WOOD),
    );
  if (width > 120) parts.push(rect(x - 2, 0, 4, FLOOR, WOOD));
  return parts.join("");
}

function view(light: Light, x: number, width: number): string {
  const [sky, sun, , , far, near] = LIGHTS[light];
  const left = x - width / 2;
  const frame = "#40291c";
  return [
    rect(left, 0, width, FLOOR, sky),
    `<circle cx="${x + width * 0.2}" cy="82" r="${light === "night" ? 10 : 17}" fill="${sun}"/>`,
    `<path d="M${left} 140L${x - width * 0.12} 104L${left + width} 148V204H${left}Z" fill="${far}"/>`,
    `<path d="M${left} 158L${x + width * 0.22} 130L${left + width} 152V204H${left}Z" fill="${near}"/>`,
    rect(x - 2, 0, 4, FLOOR, frame),
    ...(width > 120
      ? [-1, 1].map((side) =>
          rect(x + (side * width) / 4 - 1.5, 0, 3, FLOOR, frame),
        )
      : []),
    rect(left, SPRING - 2, width, 4, frame),
    rect(left, 176, width, 28, WOOD),
  ].join("");
}

/** The next room and, through its door, the one after it and the outside. */
function rooms(light: Light, x: number, width: number): string {
  const door = (wide: number, spring: number, floor: number, fill: string) =>
    `<path d="M${x - wide / 2} ${floor}V${spring}A${wide / 2} ${wide / 2} 0 0 1 ${x + wide / 2} ${spring}V${floor}Z" fill="${fill}"/>`;
  const way = width * 0.4;
  const far = width * 0.17;
  const parts = [
    rect(x - width / 2, 0, width, FLOOR, "#d9a45f"),
    rect(x - width / 2, 182, width, 22, "#8a5636"),
  ];
  // Low cases against the far wall, at both sides of the door.
  const free = (width - way) / 2 - 14;
  if (free > 30)
    for (const left of [x - width / 2 + 2, x + way / 2 + 12]) {
      parts.push(rect(left, 116, free, 66, WOOD));
      for (const [row, base] of [136, 157, 178].entries())
        for (let book = 0; book * 7 < free - 9; book += 1)
          parts.push(
            rect(
              left + 4 + book * 7,
              base - 14 + ((book * 3 + row) % 4),
              6,
              14 - ((book * 3 + row) % 4),
              BOOKS[(book * 5 + row) % BOOKS.length]!,
            ),
          );
    }
  parts.push(
    door(way + 10, 122, 182, "#f3e3c6"),
    door(way, 122, 182, "#a3643a"),
    `<path d="M${x - way / 2} 182L${x - far / 2} 170H${x + far / 2}L${x + way / 2} 182Z" fill="#6a3b22"/>`,
    door(far, 134, 170, LIGHTS[light][0]),
    `<path d="M${x - way / 2} 182H${x + way / 2}L${x + way * 0.8} ${FLOOR}H${x - way * 0.8}Z" fill="${OXIDE}"/>`,
  );
  return parts.join("");
}

/** The catalogue: a wall of drawers, with something kept on top. */
function drawers(next: Next, x: number, width: number, shade: string): string {
  const left = x - width / 2;
  const columns = Math.round(width / 25);
  const wide = width / columns;
  const parts = [
    rect(left, 0, width, FLOOR, shade),
    rect(left, 108, width, 96, "#7a4a2c"),
    rect(left, 104, width, 6, INK),
  ];
  const open = next(columns * 3);
  for (let row = 0; row < 5; row += 1)
    for (let column = 0; column < columns; column += 1) {
      const out = row * columns + column === open;
      const at = left + column * wide + 2;
      const top = 113 + row * 18;
      parts.push(
        rect(at, top, wide - 4, 15, out ? OCHRE : "#93603a"),
        rect(at + (wide - 4) / 2 - 5, top + 4, 10, 5, PAPER),
      );
      if (out) parts.push(rect(at + 2, top - 5, wide - 8, 5, PAPER));
    }
  if (next(2)) parts.push(globe(x, 104, 15));
  else
    parts.push(
      rect(x - 24, 95, 44, 9, OXIDE),
      rect(x - 19, 87, 40, 8, PAPER),
      rect(x - 22, 78, 36, 9, INK),
    );
  return parts.join("");
}

function globe(x: number, base: number, size: number): string {
  const y = base - size * 1.55;
  return [
    rect(x - size * 0.6, base - 4, size * 1.2, 4, INK),
    rect(x - 1.5, base - size * 0.6, 3, size * 0.6, INK),
    `<circle cx="${x}" cy="${y}" r="${size}" fill="${SAGE}"/>`,
    `<path d="M${x - size * 0.7} ${y - size * 0.4}L${x} ${y - size * 0.8}L${x + size * 0.3} ${y - size * 0.1}L${x - size * 0.2} ${y + size * 0.6}Z" fill="${GLOW}"/>`,
    `<path d="M${x - size * 0.5} ${y - size * 1.1}A${size * 1.2} ${size * 1.2} 0 0 1 ${x + size * 0.5} ${y + size * 1.1}" fill="none" stroke="${INK}" stroke-width="2.5"/>`,
  ].join("");
}

function ladder(x: number, lean: number): string {
  const top = 62;
  const at = (y: number) => x + (lean * (FLOOR + 8 - y)) / 150;
  const parts = [0, 24].map(
    (side) =>
      `<path d="M${at(FLOOR + 8) + side} ${FLOOR + 8}L${at(top) + side} ${top}" stroke="${GLOW}" stroke-width="4"/>`,
  );
  for (let y = top + 12; y < FLOOR; y += 17)
    parts.push(rect(at(y), y, 24, 3, GLOW));
  return parts.join("");
}

function lamp(x: number): string {
  return [
    `<path d="M${x - 17} ${TABLE - 30}L${x - 34} ${TABLE}H${x + 34}L${x + 17} ${TABLE - 30}Z" fill="${GLOW}" opacity=".5"/>`,
    rect(x - 1.5, TABLE - 32, 3, 32, INK),
    rect(x - 9, TABLE - 4, 18, 4, INK),
    `<path d="M${x - 20} ${TABLE - 29}A20 17 0 0 1 ${x + 20} ${TABLE - 29}Z" fill="${OXIDE}"/>`,
    rect(x - 20, TABLE - 30, 40, 3, INK),
  ].join("");
}

const openBook = (x: number) =>
  `<path d="M${x} ${TABLE - 3}Q${x - 14} ${TABLE - 13} ${x - 32} ${TABLE - 8}V${TABLE - 20}Q${x - 14} ${TABLE - 25} ${x} ${TABLE - 15}Q${x + 14} ${TABLE - 25} ${x + 32} ${TABLE - 20}V${TABLE - 8}Q${x + 14} ${TABLE - 13} ${x} ${TABLE - 3}Z" fill="${PAPER}"/>` +
  `<path d="M${x - 34} ${TABLE - 7}Q${x - 14} ${TABLE - 12} ${x} ${TABLE - 2}Q${x + 14} ${TABLE - 12} ${x + 34} ${TABLE - 7}V${TABLE}H${x - 34}Z" fill="${OXIDE}"/>` +
  `<path d="M${x} ${TABLE - 15}V${TABLE - 3}" stroke="${INK}" stroke-width="1.5"/>`;

function pile(next: Next, x: number): string {
  let base = TABLE;
  return Array.from({ length: 2 + next(3) }, () => {
    const wide = 30 + next(4) * 4;
    base -= 7;
    return rect(
      x - wide / 2 + next(5) - 2,
      base,
      wide,
      7,
      BOOKS[next(BOOKS.length)]!,
    );
  }).join("");
}

function chair(x: number): string {
  return [
    `<path d="M${x - 14} ${TABLE + 12}V${TABLE - 6}A14 10 0 0 1 ${x + 14} ${TABLE - 6}V${TABLE + 12}Z" fill="${WOOD}"/>`,
    rect(x - 16, TABLE + 22, 32, 5, OCHRE),
    rect(x - 14, TABLE + 12, 4, 40, WOOD),
    rect(x + 10, TABLE + 12, 4, 40, WOOD),
  ].join("");
}

/** A table with one to three lamps, an open book and some closed ones. */
function table(next: Next, x: number): string {
  const lamps = 1 + next(3);
  const places = lamps === 1 ? [0] : lamps === 2 ? [-84, 84] : [-108, 0, 108];
  const book = lamps === 1 ? (next(2) ? -76 : 76) : lamps === 2 ? 0 : 54;
  return [
    chair(x - 58),
    chair(x + 58),
    ...places.map((place) => lamp(x + place)),
    openBook(x + book),
    pile(next, x + (lamps === 2 ? -44 : -book)),
    rect(x - 146, TABLE, 292, 7, INK),
    rect(x - 132, TABLE + 7, 264, 6, "#3b2c22"),
    ...[-134, 126].map((leg) => rect(x + leg, TABLE + 7, 8, 48, INK)),
  ].join("");
}

function plant(x: number): string {
  const leaf = (lean: number, tall: number) =>
    `<path d="M${x} 194Q${x + lean * 1.3} ${194 - tall * 0.5} ${x + lean} ${194 - tall}Q${x + lean * 0.1} ${194 - tall * 0.6} ${x} 194Z" fill="#4d5538"/>`;
  return (
    [leaf(-30, 44), leaf(30, 48), leaf(-14, 66), leaf(15, 70)].join("") +
    `<path d="M${x - 16} 192H${x + 16}L${x + 11} 220H${x - 11}Z" fill="${OCHRE}"/>`
  );
}

export function readingRoom(
  seed: number,
  light: Light = "dusk",
  design?: Design,
): string {
  const next = sequence(seed);
  // The first numbers of close seeds are alike.
  for (let skip = 0; skip < 4; skip += 1) next(2);
  const chance = [next(ROOMS.length), next(RHYTHMS.length)] as const;
  const [wall, band, floor] = design?.room ?? ROOMS[chance[0]]!;
  const rhythm = RHYTHMS[design?.rhythm ?? chance[1]]!;
  const start = next(3);
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" preserveAspectRatio="xMidYMid slice">`,
    rect(0, 0, WIDTH, HEIGHT, wall),
    rect(0, 0, WIDTH, 12, INK),
  ];
  const ladders: string[] = [];

  const bay = (x: number, wide: number, kind: number, id: string) => {
    const width = wide - PIER;
    const inside =
      kind === 0
        ? shelves(next, x, width)
        : kind === 1
          ? view(light, x, width)
          : kind === 2
            ? drawers(next, x, width, band)
            : rooms(light, x, width);
    parts.push(
      `<path d="${arch(x, width, 6)}" fill="${band}"/>`,
      `<clipPath id="${id}"><path d="${arch(x, width)}"/></clipPath>`,
      `<g clip-path="url(#${id})">${inside}</g>`,
    );
    if (kind === 0 && width > 120 && next(3) > 0)
      ladders.push(ladder(x - 30, next(2) ? 26 : 14));
  };

  // The middle opens to the outside or to more rooms; shelves come every
  // other bay on both sides, with something else between them.
  const outside = next(2) === 1;
  bay(MIDDLE, rhythm[0], (design?.outside ?? outside) ? 1 : 3, "m");
  for (const side of [-1, 1]) {
    let edge = rhythm[0] / 2;
    for (let index = 0; edge < MIDDLE; index += 1) {
      const wide = rhythm[1 + (index % (rhythm.length - 1))]!;
      const kind =
        index % 2 === 0 ? 0 : 1 + ((start + (index >> 1) + (side + 1)) % 3);
      bay(
        MIDDLE + side * (edge + wide / 2),
        wide,
        kind,
        `${side < 0 ? "l" : "r"}${index}`,
      );
      edge += wide;
    }
  }

  parts.push(
    rect(0, FLOOR, WIDTH, HEIGHT - FLOOR, floor),
    rect(0, FLOOR, WIDTH, 4, INK),
    ...ladders,
  );
  for (const [index, x] of [-60, 370, 800, 1230, 1660].entries()) {
    parts.push(
      `<path d="M${x - 152} 219H${x + 152}L${x + 168} 232H${x - 168}Z" fill="${band}" opacity=".55"/>`,
      table(next, x),
    );
    if (index < 4)
      parts.push(next(2) ? plant(x + 215) : globe(x + 215, 220, 21));
  }
  return `${parts.join("")}</svg>`;
}
