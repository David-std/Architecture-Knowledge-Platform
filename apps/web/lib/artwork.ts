/**
 * The console's own illustration: a reading pavilion at dusk, in the palette
 * of the console. Used at sign-in and beside the name of the space.
 */
export const INK = "#231f1b";
export const OXIDE = "#a83a16";
export const OCHRE = "#c9882f";
export const GLOW = "#f3cf8b";
export const PAPER = "#f3ebe0";

export const rect = (
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string,
  extra = "",
) =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${fill}"${extra}/>`;

/** A lit bay with shelves; the books follow a fixed rhythm. */
function bay(x: number, y: number, width: number, height: number): string {
  const parts = [rect(x, y, width, height, GLOW)];
  const spines = [OXIDE, INK, OCHRE, PAPER, INK, OXIDE, PAPER];
  const shelf = height / 4;
  for (let row = 0; row < 4; row += 1) {
    const base = y + shelf * (row + 1);
    let left = x + 6;
    for (let index = 0; left < x + width - 14; index += 1) {
      const book = 7 + ((index * 5 + row * 3) % 4) * 2;
      const tall = shelf * (0.5 + ((index * 7 + row * 5) % 5) * 0.075);
      if ((index + row * 2) % 6 !== 5)
        parts.push(
          rect(
            left,
            Math.round(base - tall - 4),
            book,
            Math.round(tall),
            spines[(index + row) % spines.length]!,
          ),
        );
      left += book + 2;
    }
    parts.push(rect(x, Math.round(base) - 4, width, 4, INK));
  }
  return parts.join("");
}

function louvers(from: number, to: number, y: number, height: number): string {
  const parts: string[] = [];
  for (let x = from, index = 0; x < to; x += 24, index += 1)
    parts.push(rect(x, y, 13, height, index % 5 === 3 ? OXIDE : INK));
  return parts.join("");
}

function cypress(x: number, ground: number, height: number): string {
  const top = ground - height;
  const half = height * 0.085;
  return (
    rect(x - 3, ground - 34, 6, 34, INK) +
    `<path d="M${x} ${top}C${x + half * 1.5} ${top + height * 0.4} ${x + half * 1.3} ${ground - 40} ${x} ${ground - 18}C${x - half * 1.3} ${ground - 40} ${x - half * 1.5} ${top + height * 0.4} ${x} ${top}Z" fill="#40372a"/>`
  );
}

/** The place at four times of the day: sky, sun, hills, wall and water. */
export const LIGHTS = {
  dawn: [
    "#f0dccb",
    "#d98a5b",
    250,
    300,
    "#dfb9a0",
    "#c79a86",
    "#64463a",
    "#7b5a4c",
  ],
  day: [
    "#dfe3d4",
    "#e3b65a",
    905,
    150,
    "#c9cba9",
    "#a3a681",
    "#5a3a26",
    "#6f7a6b",
  ],
  dusk: [
    "#ecdac0",
    OCHRE,
    905,
    215,
    "#dcbd98",
    "#c89f79",
    "#5a3a26",
    "#6d4c37",
  ],
  night: [
    "#3c4048",
    "#e9dcc0",
    960,
    170,
    "#343740",
    "#2c2d33",
    "#33251c",
    "#26282e",
  ],
} as const;
export type Light = keyof typeof LIGHTS;
export const isLight = (value: unknown): value is Light =>
  typeof value === "string" && Object.hasOwn(LIGHTS, value);

export const LIGHT_ORDER = Object.keys(LIGHTS) as Light[];

/**
 * Where the illustration is served. The number changes with the drawing, so
 * that no browser goes on showing the one it kept.
 */
export const artworkUrl = (light: Light) => `/api/artwork?luz=${light}&v=2`;

/** Which light goes with an hour of the day. */
export const lightAt = (hour: number): Light =>
  hour < 6 || hour >= 21
    ? "night"
    : hour < 10
      ? "dawn"
      : hour < 17
        ? "day"
        : "dusk";

export function artwork(light: Light = "dusk"): string {
  const [sky, sun, sunX, sunY, far, near, wall, water] = LIGHTS[light];
  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice">',
    rect(0, 0, 1200, 800, sky),
    `<circle cx="${sunX}" cy="${sunY}" r="${light === "night" ? 58 : 96}" fill="${sun}"/>`,
    `<path d="M0 430L210 300L430 410L640 330L900 420L1200 290V620H0Z" fill="${far}"/>`,
    `<path d="M0 500L260 420L560 500L860 440L1200 490V640H0Z" fill="${near}"/>`,
    // Upper volume with a long lit window.
    rect(400, 214, 430, 126, OXIDE),
    rect(430, 246, 370, 62, GLOW),
    ...[492, 554, 616, 678, 740].map((x) => rect(x, 246, 6, 62, OXIDE)),
    // Roof, ground floor and the slab it stands on.
    rect(120, 340, 960, 24, INK),
    rect(160, 364, 880, 206, wall),
    bay(462, 372, 168, 198),
    bay(646, 372, 168, 198),
    louvers(172, 452, 364, 206),
    louvers(828, 1036, 364, 206),
    rect(90, 570, 1020, 18, INK),
    // Still water with the light of the bays on it.
    rect(0, 588, 1200, 212, water),
    rect(462, 600, 352, 10, GLOW, ' opacity=".75"'),
    rect(486, 624, 300, 7, GLOW, ' opacity=".5"'),
    rect(520, 648, 236, 6, GLOW, ' opacity=".34"'),
    rect(558, 676, 160, 5, GLOW, ' opacity=".22"'),
    rect(150, 604, 260, 6, INK, ' opacity=".35"'),
    rect(860, 612, 210, 6, INK, ' opacity=".35"'),
    // Cypresses at the sides give the building its scale.
    cypress(58, 588, 330),
    cypress(1108, 588, 390),
    cypress(1166, 588, 270),
    "</svg>",
  ];
  return parts.join("");
}
