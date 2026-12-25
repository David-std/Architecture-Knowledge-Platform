/**
 * Pictures for the pages that have room for one, each with its own subject
 * and shape, in the palette of the pavilion and the reading rooms. Where one
 * has a window or a landscape, it is the hour it is.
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

const WOOD = "#5a3a26";
const PLANK = "#93603a";
const SAGE = "#8f9672";
const LEAF = "#4d5538";
const SAND = "#e2c497";
const CREAM = "#f3e3c6";
const COLOURS = [OXIDE, PAPER, OCHRE, SAGE, "#d9b98f", "#c8623a"];

const path = (d: string, fill: string, extra = "") =>
  `<path d="${d}" fill="${fill}"${extra}/>`;
const line = (d: string, stroke: string, width = 3, extra = "") =>
  `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"${extra}/>`;
const disc = (x: number, y: number, r: number, fill: string) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;

const picture = (width: number, height: number, parts: string[]) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid slice">${parts.join("")}</svg>`;

const arch = (x: number, floor: number, width: number, spring: number) =>
  `M${x - width / 2} ${floor}V${spring}A${width / 2} ${width / 2} 0 0 1 ${x + width / 2} ${spring}V${floor}Z`;

const cypress = (x: number, ground: number, tall: number, fill = "#40372a") => {
  const half = tall * 0.1;
  const top = ground - tall;
  return (
    rect(x - 2, ground - 10, 4, 10, INK) +
    path(
      `M${x} ${top}C${x + half * 1.5} ${top + tall * 0.4} ${x + half * 1.3} ${ground - 12} ${x} ${ground - 6}C${x - half * 1.3} ${ground - 12} ${x - half * 1.5} ${top + tall * 0.4} ${x} ${top}Z`,
      fill,
    )
  );
};

const plant = (x: number, base: number, size = 1) => {
  const leaf = (lean: number, tall: number) =>
    path(
      `M${x} ${base - 26 * size}Q${x + lean * 1.3 * size} ${base - (26 + tall * 0.5) * size} ${x + lean * size} ${base - (26 + tall) * size}Q${x + lean * 0.1 * size} ${base - (26 + tall * 0.6) * size} ${x} ${base - 26 * size}Z`,
      LEAF,
    );
  return (
    [leaf(-30, 40), leaf(30, 44), leaf(-14, 62), leaf(15, 66)].join("") +
    path(
      `M${x - 16 * size} ${base - 28 * size}H${x + 16 * size}L${x + 11 * size} ${base}H${x - 11 * size}Z`,
      OCHRE,
    )
  );
};

/** A small lit pavilion; `at` is the middle of its floor. */
const pavilion = (x: number, floor: number, wide: number, wall: string) => {
  const tall = wide * 0.42;
  const bays = Math.max(2, Math.round(wide / 34));
  const bay = (wide - 12) / bays;
  return [
    rect(x - wide / 2, floor - tall, wide, tall, wall),
    ...Array.from({ length: bays }, (_, index) =>
      rect(
        x - wide / 2 + 6 + index * bay + bay * 0.16,
        floor - tall * 0.78,
        bay * 0.68,
        tall * 0.78,
        index % 3 === 1 ? OCHRE : GLOW,
      ),
    ),
    rect(x - wide / 2 - 9, floor - tall - 8, wide + 18, 8, INK),
    rect(x - wide / 2 - 6, floor, wide + 12, 5, INK),
  ].join("");
};

const hills = (
  light: Light,
  width: number,
  height: number,
  horizon: number,
  sunAt: [number, number, number],
) => {
  const [sky, sun, , , far, near] = LIGHTS[light];
  const at = (share: number) => width * share;
  return [
    rect(0, 0, width, height, sky),
    disc(
      sunAt[0],
      sunAt[1],
      light === "night" ? sunAt[2] * 0.7 : sunAt[2],
      sun,
    ),
    path(
      `M0 ${horizon - 34}L${at(0.18)} ${horizon - 92}L${at(0.38)} ${horizon - 38}L${at(0.58)} ${horizon - 78}L${at(0.78)} ${horizon - 30}L${width} ${horizon - 84}V${height}H0Z`,
      far,
    ),
    path(
      `M0 ${horizon - 16}L${at(0.24)} ${horizon - 44}L${at(0.48)} ${horizon - 12}L${at(0.72)} ${horizon - 38}L${width} ${horizon - 18}V${height}H0Z`,
      near,
    ),
  ].join("");
};

/** An arched window onto the hills. */
const pane = (
  light: Light,
  id: string,
  x: number,
  floor: number,
  width: number,
  spring: number,
  band: string,
) => {
  const [sky, sun, , , far, near] = LIGHTS[light];
  const left = x - width / 2;
  const top = spring - width / 2;
  const deep = floor - top;
  return [
    path(arch(x, floor, width + 14, spring), band),
    `<clipPath id="${id}"><path d="${arch(x, floor, width, spring)}"/></clipPath><g clip-path="url(#${id})">`,
    rect(left, top, width, deep, sky),
    disc(x + width * 0.2, top + deep * 0.34, width * 0.1, sun),
    path(
      `M${left} ${top + deep * 0.68}L${x - width * 0.1} ${top + deep * 0.48}L${left + width} ${top + deep * 0.72}V${floor}H${left}Z`,
      far,
    ),
    path(
      `M${left} ${top + deep * 0.8}L${x + width * 0.24} ${top + deep * 0.64}L${left + width} ${top + deep * 0.78}V${floor}H${left}Z`,
      near,
    ),
    rect(x - 2, top, 4, deep, "#40291c"),
    rect(left, spring - 2, width, 4, "#40291c"),
    "</g>",
    rect(left - 10, floor, width + 20, 7, INK),
  ].join("");
};

const lamp = (x: number, base: number, size = 1) =>
  [
    path(
      `M${x - 17 * size} ${base - 34 * size}L${x - 36 * size} ${base}H${x + 36 * size}L${x + 17 * size} ${base - 34 * size}Z`,
      GLOW,
      ' opacity=".45"',
    ),
    rect(x - 1.5, base - 36 * size, 3, 36 * size, INK),
    rect(x - 10 * size, base - 4, 20 * size, 4, INK),
    path(
      `M${x - 22 * size} ${base - 33 * size}A22 19 0 0 1 ${x + 22 * size} ${base - 33 * size}Z`,
      OXIDE,
    ),
    rect(x - 22 * size, base - 34 * size, 44 * size, 3, INK),
  ].join("");

/** The workshop: a helper at the bench, plugged into the wall. */
function workshop(light: Light): string {
  const bench = 196;
  const parts = [
    rect(0, 0, 900, 280, SAND),
    rect(0, 0, 900, 10, INK),
    pane(light, "w", 128, 168, 128, 96, CREAM),
    // The board of tools.
    rect(246, 44, 150, 104, "#c9a26c"),
    rect(246, 44, 150, 5, WOOD),
    line("M270 66V104M264 66H276", INK, 5),
    line("M306 64V96", WOOD, 6),
    rect(297, 94, 18, 26, OXIDE),
    line("M340 66L352 112M352 66L340 112", INK, 4),
    disc(376, 78, 11, OCHRE),
    disc(376, 78, 5, "#c9a26c"),
    rect(372, 90, 8, 34, OCHRE),
  ];
  // The panel where everything is plugged in.
  parts.push(rect(640, 40, 220, 112, INK), rect(646, 46, 208, 100, "#3b322b"));
  for (let row = 0; row < 3; row += 1)
    for (let column = 0; column < 6; column += 1) {
      const x = 668 + column * 33;
      const y = 66 + row * 30;
      const used = [1, 8, 15, 10].includes(row * 6 + column);
      parts.push(
        disc(x, y, 10, used ? OCHRE : CREAM),
        disc(x - 3.4, y, 2, INK),
        disc(x + 3.4, y, 2, INK),
      );
    }
  parts.push(
    line("M701 66C701 176 612 150 566 168", OXIDE, 4),
    line("M734 96C734 190 470 214 420 176", INK, 4),
    line("M800 96C806 170 780 176 790 194", SAGE, 4),
    // The bench.
    rect(0, 240, 900, 40, "#8a5636"),
    rect(0, 238, 900, 4, INK),
    rect(40, bench, 820, 9, INK),
    rect(56, bench + 9, 788, 7, "#3b2c22"),
    ...[70, 440, 822].map((x) => rect(x, bench + 9, 9, 48, INK)),
    // A screen with an order on it.
    rect(312, 128, 112, 66, INK),
    rect(318, 134, 100, 54, "#33291f"),
    line("M328 148L335 154L328 160", GLOW, 3),
    rect(342, 158, 34, 3, GLOW),
    rect(328, 170, 58, 3, "#8f7a5c"),
    rect(300, 192, 136, 5, WOOD),
    // The helper.
    line("M540 104V88", INK, 4),
    disc(540, 84, 6, OXIDE),
    rect(506, 104, 68, 48, OXIDE, ' rx="9"'),
    rect(514, 114, 52, 26, INK, ' rx="6"'),
    disc(529, 127, 5, GLOW),
    disc(551, 127, 5, GLOW),
    rect(514, 156, 52, 40, "#c8623a", ' rx="6"'),
    rect(530, 166, 20, 14, CREAM, ' rx="3"'),
    line("M514 166C494 170 488 180 478 188", INK, 5),
    line("M566 166C586 168 590 178 598 186", INK, 5),
    // What it is working on.
    rect(462, 188, 26, 8, PAPER),
    rect(458, 181, 30, 7, OCHRE),
    rect(594, 184, 40, 12, PAPER),
    rect(600, 188, 24, 2, INK),
    lamp(214, bench, 1.15),
    plant(760, bench, 0.8),
    rect(94, 182, 40, 7, SAGE),
    rect(98, 175, 34, 7, OXIDE),
    rect(92, 189, 44, 7, INK),
  );
  return picture(900, 280, parts);
}

/** A path that splits, with a post that says where each way goes. */
function ways(light: Light): string {
  const [, , , , , near, , water] = LIGHTS[light];
  const ground = light === "night" ? "#23262b" : "#9d8f64";
  const way = light === "night" ? "#5b5a58" : CREAM;
  const parts = [
    hills(light, 420, 620, 250, [300, 92, 44]),
    path("M0 236Q110 210 210 232T420 224V620H0Z", near),
    path("M0 300Q120 262 230 290T420 276V620H0Z", ground),
    // Three ways out of one.
    path(
      "M176 620C184 520 196 478 204 440C170 396 96 372 60 300L74 294C116 356 188 380 214 420C214 372 206 332 210 284H224C222 332 232 372 230 420C252 376 312 356 346 288L360 293C330 372 262 396 240 440C250 480 262 520 282 620Z",
      way,
    ),
    pavilion(214, 286, 92, "#5a3a26"),
    cypress(150, 292, 92),
    cypress(282, 290, 78),
    pavilion(54, 300, 54, WOOD),
    cypress(378, 292, 112),
    cypress(20, 312, 86),
    // Water to one side.
    path("M420 372Q356 384 338 428T420 494Z", water),
    path("M420 404Q378 408 366 430T420 458Z", GLOW, ' opacity=".3"'),
    // The post.
    rect(118, 372, 10, 176, INK),
    path("M124 384H196L212 399L196 414H124Z", OXIDE),
    path("M122 424H60L44 439L60 454H122Z", OCHRE),
    path("M124 464H180L194 477L180 490H124Z", PAPER),
    rect(134, 397, 44, 4, CREAM),
    rect(66, 437, 42, 4, INK),
    rect(134, 475, 34, 4, INK),
    path("M96 552Q122 536 150 552Z", LEAF),
    path("M70 566Q96 540 128 566Z", "#40372a"),
    cypress(394, 604, 168),
    path("M300 612Q336 580 380 612Z", LEAF),
    path("M0 600Q34 566 84 606V620H0Z", "#40372a"),
  ];
  return picture(420, 620, parts);
}

/** Islands with a house each, and the bridges between them. */
function bridges(light: Light): string {
  const [, sun, , , , , , water] = LIGHTS[light];
  const sea = 178;
  const isles: Array<[x: number, wide: number, house: number, wall: string]> = [
    [120, 170, 84, WOOD],
    [390, 210, 118, OXIDE],
    [660, 150, 66, "#77503a"],
    [900, 200, 104, WOOD],
    [1130, 150, 74, OXIDE],
  ];
  const parts = [
    hills(light, 1200, 280, 172, [800, 74, 40]),
    rect(0, sea, 1200, 102, water),
    rect(742, 190, 116, 4, sun, ' opacity=".5"'),
    rect(764, 202, 72, 3, sun, ' opacity=".35"'),
    rect(782, 213, 38, 3, sun, ' opacity=".25"'),
  ];
  isles.slice(1).forEach(([x, wide], index) => {
    const [before, width] = isles[index]!;
    const from = before + width / 2 - 26;
    const to = x - wide / 2 + 26;
    const middle = (from + to) / 2;
    const span = to - from;
    parts.push(
      line(
        `M${from} ${sea + 6}Q${middle} ${sea - span * 0.42} ${to} ${sea + 6}`,
        INK,
        7,
      ),
      line(
        `M${from} ${sea - 8}Q${middle} ${sea - span * 0.42 - 14} ${to} ${sea - 8}`,
        OCHRE,
        3,
      ),
      ...[0.2, 0.35, 0.5, 0.65, 0.8].map((share) => {
        const px = from + span * share;
        const rise = 4 * share * (1 - share) * span * 0.21;
        return rect(px - 1, sea + 5 - rise - 15, 2.5, 15, INK);
      }),
    );
  });
  for (const [x, wide, house, wall] of isles)
    parts.push(
      path(
        `M${x - wide / 2} ${sea + 8}Q${x - wide * 0.3} ${sea - 10} ${x} ${sea - 10}T${x + wide / 2} ${sea + 8}Q${x + wide * 0.3} ${sea + 26} ${x} ${sea + 26}T${x - wide / 2} ${sea + 8}Z`,
        light === "night" ? "#2f3328" : "#6f7350",
      ),
      pavilion(x, sea - 6, house, wall),
      cypress(x - house / 2 - 18, sea - 2, 58),
      cypress(x + house / 2 + 17, sea, 42),
      rect(x - house * 0.4, sea + 34, house * 0.8, 4, GLOW, ' opacity=".4"'),
      rect(x - house * 0.25, sea + 44, house * 0.5, 3, GLOW, ' opacity=".25"'),
    );
  // A boat, for whoever does not take the bridge.
  parts.push(
    path("M520 238H584L572 252H532Z", OXIDE),
    line("M552 238V204", INK, 3),
    path("M555 206L578 232H555Z", PAPER),
  );
  return picture(1200, 280, parts);
}

/** A building in section, on the paper it was planned on. */
function plan(): string {
  const parts = [rect(0, 0, 760, 420, "#2b2520")];
  for (let x = 0; x <= 760; x += 20)
    parts.push(
      rect(x, 0, 1, 420, PAPER, ` opacity="${x % 100 ? ".05" : ".11"}"`),
    );
  for (let y = 0; y <= 420; y += 20)
    parts.push(
      rect(0, y, 760, 1, PAPER, ` opacity="${y % 100 ? ".05" : ".11"}"`),
    );
  const room = (
    x: number,
    y: number,
    w: number,
    h: number,
    fill: string,
    lines: number,
  ) => {
    const ink = fill === PAPER || fill === GLOW || fill === OCHRE ? INK : CREAM;
    return [
      rect(x, y, w, h, fill),
      rect(x, y, w, 6, ink, ' opacity=".35"'),
      ...Array.from({ length: lines }, (_, index) =>
        rect(
          x + 12,
          y + 18 + index * 12,
          (w - 24) * [0.9, 0.55, 0.75, 0.4][index % 4]!,
          4,
          ink,
          ' opacity=".55"',
        ),
      ),
    ].join("");
  };
  parts.push(
    // What holds to what.
    line(
      "M205 150H280M400 150H480M340 200V240M205 280H280M400 280H480M540 200V240",
      OCHRE,
      3,
    ),
    line("M145 200V240", OCHRE, 3, ' stroke-dasharray="7 7"'),
    // Its rooms.
    room(85, 100, 120, 100, OXIDE, 5),
    room(280, 100, 120, 100, PAPER, 5),
    room(480, 100, 120, 100, OCHRE, 5),
    room(85, 240, 120, 80, "#6f7350", 3),
    room(280, 240, 120, 80, "#c8623a", 3),
    room(480, 240, 120, 80, GLOW, 3),
    ...[
      [205, 150],
      [280, 150],
      [400, 150],
      [480, 150],
      [340, 200],
      [340, 240],
      [205, 280],
      [280, 280],
      [400, 280],
      [480, 280],
      [540, 200],
      [540, 240],
    ].map(([x, y]) => disc(x!, y!, 5, CREAM)),
    // Roof, ground and measures.
    line("M60 84H625L560 44H125Z", CREAM, 3),
    line("M40 334H645", CREAM, 4),
    line(
      "M85 358H600M85 350V366M280 350V366M480 350V366M600 350V366",
      CREAM,
      1.5,
      ' opacity=".6"',
    ),
    // The crane that brings the next piece.
    line(
      "M690 334V52M668 334H712M690 60L604 76M690 60L738 72M690 40V60",
      OCHRE,
      4,
    ),
    line(
      "M690 100L702 120L678 140L702 160L678 180L702 200L678 220L702 240L678 260L702 280L678 300L702 320",
      OCHRE,
      1.5,
    ),
    line("M640 70V96", CREAM, 1.5),
    rect(622, 96, 36, 26, OXIDE),
  );
  return picture(760, 420, parts);
}

/** The counter where requests are handed in, sorted and stamped. */
function counter(light: Light): string {
  const top = 168;
  const parts = [
    rect(0, 0, 1200, 240, "#b7bb98"),
    rect(0, 0, 1200, 10, INK),
    pane(light, "a", 110, 150, 118, 86, "#dcdcc2"),
    pane(light, "b", 1090, 150, 118, 86, "#dcdcc2"),
  ];
  // Pigeonholes, some with something waiting in them.
  parts.push(rect(212, 30, 776, 128, WOOD));
  let turn = 0;
  for (let row = 0; row < 3; row += 1)
    for (let column = 0; column < 14; column += 1) {
      const x = 220 + column * 55;
      const y = 37 + row * 40;
      parts.push(rect(x, y, 49, 33, "#33231a"));
      const how = (column * 5 + row * 7) % 4;
      for (let paper = 0; paper < how; paper += 1) {
        const colour = COLOURS[turn++ % COLOURS.length]!;
        parts.push(rect(x + 6 + paper * 3, y + 22 - paper * 7, 34, 11, colour));
      }
    }
  parts.push(
    rect(0, 212, 1200, 28, "#77503a"),
    rect(0, top, 1200, 9, INK),
    rect(0, top + 9, 1200, 35, PLANK),
    ...Array.from({ length: 10 }, (_, index) =>
      rect(18 + index * 120, top + 15, 100, 23, "#7f5030"),
    ),
    // On the counter: a bell, a stamp, tickets and a lamp.
    path(`M560 ${top}A28 24 0 0 1 616 ${top}Z`, OCHRE),
    rect(584, top - 32, 8, 8, INK),
    rect(552, top - 4, 72, 4, INK),
    rect(690, top - 12, 44, 12, INK),
    rect(704, top - 34, 16, 22, OXIDE),
    disc(712, top - 38, 10, OXIDE),
    lamp(330, top, 1.1),
    lamp(884, top, 1.1),
    ...[0, 1, 2, 3].map((index) =>
      rect(
        430 + (index % 2) * 5,
        top - 7 * (index + 1),
        62,
        6,
        COLOURS[index]!,
      ),
    ),
    path(`M780 ${top - 3}L838 ${top - 22}L846 ${top - 4}L790 ${top}Z`, PAPER),
    line(`M797 ${top - 7}L828 ${top - 16}`, OXIDE, 3),
    plant(190, top, 0.85),
    plant(1012, top, 0.85),
  );
  return picture(1200, 240, parts);
}

/** The scales, the rule and the samples: where things are measured. */
function measure(light: Light): string {
  const bench = 204;
  const parts = [
    rect(0, 0, 900, 280, "#d9a45f"),
    rect(0, 0, 900, 10, INK),
    pane(light, "m", 760, 164, 130, 94, CREAM),
    // A chart on the wall.
    rect(74, 40, 190, 120, PAPER),
    rect(74, 40, 190, 5, WOOD),
    ...[34, 52, 44, 70, 82].map((tall, index) =>
      rect(
        96 + index * 31,
        146 - tall,
        20,
        tall,
        index === 4 ? OXIDE : "#d9b98f",
      ),
    ),
    rect(90, 146, 160, 3, INK),
    rect(0, 246, 900, 34, "#8a5636"),
    rect(0, 244, 900, 4, INK),
    rect(40, bench, 820, 9, INK),
    rect(56, bench + 9, 788, 7, "#3b2c22"),
    ...[72, 446, 820].map((x) => rect(x, bench + 9, 9, 42, INK)),
    // The scales, almost level.
    rect(424, bench - 6, 76, 6, INK),
    rect(458, 62, 8, 138, INK),
    disc(462, 60, 9, OXIDE),
    line("M352 88L572 76", INK, 6),
    line("M352 88L322 146M352 88L382 146", INK, 2),
    line("M572 76L542 134M572 76L602 134", INK, 2),
    path("M312 146H392A40 22 0 0 1 312 146Z", OCHRE),
    path("M532 134H612A40 22 0 0 1 532 134Z", OCHRE),
    rect(330, 130, 44, 8, OXIDE),
    rect(334, 122, 38, 8, PAPER),
    rect(330, 138, 46, 8, INK),
    disc(560, 123, 11, SAGE),
    disc(582, 125, 9, OXIDE),
    // Flasks and a rule.
    path(
      "M222 204L206 204A6 6 0 0 1 200 195L222 156V138H238V156L260 195A6 6 0 0 1 254 204Z",
      CREAM,
    ),
    path(
      "M212 180H248L260 195A6 6 0 0 1 254 204H206A6 6 0 0 1 200 195Z",
      OXIDE,
    ),
    rect(218, 134, 24, 5, INK),
    path("M152 204A20 20 0 1 1 164 204ZM150 168V148H166V168Z", CREAM),
    path("M139 184H177A20 20 0 0 1 164 204H152A20 20 0 0 1 139 184Z", OCHRE),
    rect(146, 144, 24, 5, INK),
    rect(640, bench - 12, 170, 12, CREAM),
    ...Array.from({ length: 16 }, (_, index) =>
      rect(648 + index * 10, bench - 12, 1.5, index % 4 ? 5 : 8, INK),
    ),
    lamp(100, bench),
  ];
  return picture(900, 280, parts);
}

/** A tall window over the table where one sits down to read. */
function lookout(light: Light): string {
  const table = 420;
  const parts = [
    rect(0, 0, 440, 520, "#a83a16"),
    rect(0, 0, 440, 12, INK),
    path(arch(220, 372, 292, 184), "#c8623a"),
    `<clipPath id="o"><path d="${arch(220, 372, 268, 184)}"/></clipPath><g clip-path="url(#o)">`,
    `<g transform="translate(66 40)">${hills(light, 308, 340, 236, [214, 92, 34])}</g>`,
    path(
      "M66 316Q150 288 230 308T374 300V372H66Z",
      light === "night" ? "#23262b" : "#8a8a5e",
    ),
    pavilion(236, 318, 104, WOOD),
    cypress(160, 326, 84),
    cypress(312, 324, 104),
    cypress(98, 334, 62),
    rect(217, 40, 6, 340, "#40291c"),
    rect(66, 182, 308, 5, "#40291c"),
    "</g>",
    rect(62, 370, 316, 10, INK),
    // The table, with what is being read.
    rect(0, 470, 440, 50, "#4a2f21"),
    rect(24, table, 392, 10, INK),
    rect(40, table + 10, 360, 8, "#3b2c22"),
    rect(46, table + 10, 10, 90, INK),
    rect(384, table + 10, 10, 90, INK),
    lamp(112, table, 1.5),
    path(
      `M232 ${table - 4}Q212 ${table - 18} 186 ${table - 11}V${table - 29}Q212 ${table - 36} 232 ${table - 22}Q252 ${table - 36} 278 ${table - 29}V${table - 11}Q252 ${table - 18} 232 ${table - 4}Z`,
      PAPER,
    ),
    path(
      `M182 ${table - 10}Q212 ${table - 17} 232 ${table - 3}Q252 ${table - 17} 282 ${table - 10}V${table}H182Z`,
      OCHRE,
    ),
    rect(306, table - 10, 62, 10, SAGE),
    rect(312, table - 20, 52, 10, PAPER),
    rect(308, table - 29, 58, 9, INK),
    plant(388, 372, 0.8),
  ];
  return picture(440, 520, parts);
}

/** The way in: a wall, a gate that is watched and the house behind it. */
function gate(light: Light): string {
  const ground = 236;
  const wall = "#a83a16";
  const parts = [
    hills(light, 760, 320, 176, [600, 62, 34]),
    rect(0, ground, 760, 84, light === "night" ? "#23262b" : "#9d8f64"),
    pavilion(380, 178, 150, WOOD),
    cypress(270, 190, 96),
    cypress(492, 190, 112),
    path(
      "M340 320L364 236H396L420 320Z",
      light === "night" ? "#5b5a58" : CREAM,
    ),
    // The wall, open only in the middle.
    ...[
      [0, 296],
      [464, 296],
    ].flatMap(([x, wide]) => [
      rect(x!, 164, wide!, 72, wall),
      rect(x!, 156, wide!, 9, INK),
      ...Array.from({ length: Math.floor(wide! / 37) }, (_, index) =>
        rect(x! + 14 + index * 37, 182, 10, 34, "#7d2a10"),
      ),
      rect(x!, 236, wide!, 5, INK),
    ]),
    // The gate, with one leaf open.
    ...[296, 440].flatMap((x) => [
      rect(x, 118, 24, 122, "#7d2a10"),
      rect(x - 5, 110, 34, 9, INK),
      rect(x + 5, 92, 14, 18, GLOW),
      rect(x + 3, 88, 18, 5, INK),
    ]),
    line("M320 128Q380 84 440 128", INK, 7),
    ...[326, 338, 350].map((x) => rect(x, 138, 4, 98, INK)),
    rect(322, 150, 36, 4, INK),
    rect(322, 206, 36, 4, INK),
    path("M440 136L412 148V248L440 238Z", INK, ' opacity=".9"'),
    disc(418, 198, 4, OCHRE),
    // Who watches: a desk, a lamp and the book of visits.
    rect(560, 226, 128, 8, INK),
    rect(570, 234, 7, 42, INK),
    rect(672, 234, 7, 42, INK),
    lamp(588, 226, 0.95),
    path(
      "M640 223Q628 214 612 218V207Q628 203 640 212Q652 203 668 207V218Q652 214 640 223Z",
      PAPER,
    ),
    path("M610 219Q628 215 640 225Q652 215 670 219V226H610Z", OCHRE),
    // And whoever arrives.
    rect(170, 210, 46, 34, "#c8623a", ' rx="7"'),
    rect(174, 184, 38, 28, OXIDE, ' rx="7"'),
    rect(179, 191, 28, 14, INK, ' rx="4"'),
    disc(187, 198, 3, GLOW),
    disc(199, 198, 3, GLOW),
    rect(191, 174, 4, 10, INK),
    disc(193, 173, 4, OXIDE),
    line("M216 220L238 212", INK, 4),
    rect(234, 200, 26, 18, PAPER),
    rect(239, 206, 16, 2, OXIDE),
    rect(239, 211, 11, 2, INK),
    cypress(56, 262, 120),
    cypress(724, 268, 132),
    path("M96 276Q128 250 168 276Z", LEAF),
  ];
  return picture(760, 320, parts);
}

const SCENES = {
  workshop,
  ways,
  bridges,
  plan,
  counter,
  measure,
  lookout,
  gate,
} satisfies Record<string, (light: Light) => string>;

export type SceneName = keyof typeof SCENES;
export const isScene = (value: unknown): value is SceneName =>
  typeof value === "string" && Object.hasOwn(SCENES, value);

export const scene = (name: SceneName, light: Light = "dusk"): string =>
  SCENES[name](light);

/** Served by the same address as the other illustrations. */
export const sceneUrl = (name: SceneName, light: Light) =>
  `/api/artwork?escena=${name}&luz=${light}&v=1`;
