import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  path.join(__dirname, "../app/styles/tokens.css"),
  "utf8",
);
const tokens = new Map(
  [...css.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})\s*;/giu)].map((match) => [
    match[1]!,
    match[2]!,
  ]),
);

function luminance(hex: string): number {
  const [red, green, blue] = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

/** WCAG 2 contrast ratio between two tokens or literal colours. */
function contrast(front: string, back: string): number {
  const colour = (name: string) => {
    const value = name.startsWith("#") ? name : tokens.get(name);
    if (!value) throw new Error(`Token --${name} is not a plain colour`);
    return luminance(value);
  };
  const [light, dark] = [colour(front), colour(back)].sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
}

const SURFACES = [
  "bg",
  "panel",
  "surface",
  "surface-hover",
  "selected",
  "bg-subtle",
];

const TEXT: Array<[front: string, back: string]> = [
  ...["text", "text-secondary", "text-muted"].flatMap((front) =>
    SURFACES.map((back): [string, string] => [front, back]),
  ),
  ["text-dim", "bg"],
  ["rail-text", "rail"],
  ["rail-text-active", "rail"],
  ["#ffffff", "primary"],
  ["#ffffff", "primary-hover"],
  ...["bg", "surface", "accent-light"].map((back): [string, string] => [
    "accent",
    back,
  ]),
  ["accent-hover", "bg"],
  ...["critical", "amber", "success"].flatMap(
    (state): Array<[string, string]> => [
      [`${state}-text`, `${state}-bg`],
      [`${state}-text`, "bg"],
    ],
  ),
];

describe("colour contrast of the design tokens", () => {
  it("measures black on white as 21:1", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
  });

  it.each(TEXT)("text %s on %s reaches 4.5:1", (front, back) => {
    expect(contrast(front, back)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(["surface", "bg"])("control borders on %s reach 3:1", (back) => {
    expect(contrast("border-strong", back)).toBeGreaterThanOrEqual(3);
  });
});
