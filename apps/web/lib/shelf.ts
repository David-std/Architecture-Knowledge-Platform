/**
 * The library's shelves, drawn twice: at rest in half light, and lit, for the
 * part a lens passes over. Both place the same books in the same spots.
 */
const WIDTH = 1200;
const HEIGHT = 390;
const ROWS = 3;
const ROW = HEIGHT / ROWS;
const LIT = ["#a83a16", "#231f1b", "#c9882f", "#fbf3e4", "#6a3b22", "#d9b98f"];
const DIM = ["#ddd0be", "#cfc2b0", "#e2d6c5", "#ece4d8", "#d5c7b4", "#e6dccd"];

/** A fixed sequence that looks unplanned; the same on server and browser. */
export function sequence(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 16_807) % 2_147_483_647;
    return state % below;
  };
}

export function shelf(lit: boolean): string {
  const next = sequence(20_261_222);
  const colours = lit ? LIT : DIM;
  const line = lit ? "#231f1b" : "#cdbfac";
  const parts = [
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="${lit ? "#f6d9a0" : "#f3ede4"}"/>`,
  ];
  for (let row = 0; row < ROWS; row += 1) {
    const floor = ROW * (row + 1) - 8;
    for (let left = 14; left < WIDTH - 40;) {
      const wide = 13 + next(5) * 5;
      const tall = 62 + next(8) * 5;
      const colour = colours[next(colours.length)]!;
      const kind = next(13);
      if (kind === 0) {
        // A gap, as on any shelf that is used.
        left += 26;
        continue;
      }
      if (kind === 1) {
        // One leaning on the others.
        parts.push(
          `<rect x="${left}" y="${floor - tall}" width="${wide}" height="${tall}" fill="${colour}" transform="rotate(9 ${left} ${floor})"/>`,
        );
        left += wide + 16;
        continue;
      }
      parts.push(
        `<rect x="${left}" y="${floor - tall}" width="${wide}" height="${tall}" rx="1.5" fill="${colour}"/>`,
        `<rect x="${left}" y="${floor - tall + 10}" width="${wide}" height="3" fill="${line}" opacity=".32"/>`,
      );
      if (wide > 22)
        parts.push(
          `<rect x="${left + 6}" y="${floor - tall * 0.62}" width="${wide - 12}" height="15" fill="${lit ? "#fbf3e4" : "#f6f1ea"}" opacity=".85"/>`,
        );
      left += wide + 2;
    }
    parts.push(
      `<rect x="0" y="${floor}" width="${WIDTH}" height="8" fill="${line}"/>`,
    );
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" preserveAspectRatio="xMidYMid slice">${parts.join("")}</svg>`;
}

/** As a CSS background. */
export const shelfImage = (lit: boolean): string =>
  `url("data:image/svg+xml,${encodeURIComponent(shelf(lit))}")`;
