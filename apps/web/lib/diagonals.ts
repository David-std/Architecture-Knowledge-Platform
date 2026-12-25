/**
 * The diagonals behind the sign-in, some of them broken. It is one square
 * tile that continues itself on every side, so it can move without a seam.
 */
export const TILE = 368;

const LENGTH = TILE * Math.SQRT2;
/** Lines go past the tile's edge, where their slanted ends are cut off. */
const PAST = 20;

const BORDER = "#d8cebe";
const INK = "#231f1b";
const OXIDE = "#a83a16";
const OCHRE = "#c9882f";

const n = (value: number) => Number(value.toFixed(3));

type Line = {
  /** Where along the top edge it enters. */
  at: number;
  width: number;
  stroke: string;
  opacity?: number;
  /** Stretches of ink and gap, and how often they repeat along the tile. */
  broken?: { times: number; parts: readonly number[] };
};

const LINES: readonly Line[] = [
  { at: 55, width: 1.5, stroke: BORDER },
  {
    at: 123,
    width: 6,
    stroke: OCHRE,
    opacity: 0.5,
    broken: { times: 5, parts: [0.72, 0.28] },
  },
  {
    at: 182,
    width: 1.5,
    stroke: BORDER,
    broken: { times: 26, parts: [0.55, 0.45] },
  },
  {
    at: 243,
    width: 3,
    stroke: OXIDE,
    opacity: 0.42,
    // A dash and a point, by turns.
    broken: { times: 9, parts: [0.62, 0.16, 0.06, 0.16] },
  },
  { at: 316, width: 18, stroke: INK, opacity: 0.1 },
];

/** A line crosses the tile in two pieces; its dashes run on between them. */
function draw({ at, width, stroke, opacity = 1, broken }: Line): string {
  const each = broken ? LENGTH / broken.times : 0;
  const dashes = (start: number) =>
    broken
      ? ` stroke-dasharray="${broken.parts.map((part) => n(part * each)).join(" ")}" stroke-dashoffset="${n((((start - PAST) * Math.SQRT2) % each) + each)}"`
      : "";
  const look = `stroke="${stroke}" stroke-width="${width}" stroke-opacity="${opacity}"`;
  return (
    `<path d="M${at + PAST} ${-PAST}L${-PAST} ${at + PAST}" ${look}${dashes(0)}/>` +
    `<path d="M${TILE + PAST} ${at - PAST}L${at - PAST} ${TILE + PAST}" ${look}${dashes(at)}/>`
  );
}

export const diagonals = () =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${TILE}" viewBox="0 0 ${TILE} ${TILE}" fill="none">${LINES.map(draw).join("")}</svg>`;

export const diagonalsImage = () =>
  `url("data:image/svg+xml,${encodeURIComponent(diagonals())}")`;
