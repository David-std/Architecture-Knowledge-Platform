import { describe, expect, it } from "vitest";
import { artwork, isLight, lightAt } from "./artwork";

describe("the cover", () => {
  it("follows the hour of the day", () => {
    expect([3, 7, 12, 19, 22].map(lightAt)).toEqual([
      "night",
      "dawn",
      "day",
      "dusk",
      "night",
    ]);
    const lights = ["dawn", "day", "dusk", "night"].filter(isLight);
    expect(new Set(lights.map((light) => artwork(light))).size).toBe(4);
    expect(isLight("constructor")).toBe(false);
  });
});
