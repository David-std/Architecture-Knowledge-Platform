import { describe, expect, it } from "vitest";
import { shelf } from "./shelf";

describe("shelf", () => {
  it("draws the same books lit and unlit, always in the same place", () => {
    const places = (svg: string) =>
      [...svg.matchAll(/<rect x="[\d.]+" y="[\d.]+" width="[\d.]+"/gu)].map(
        String,
      );
    expect(places(shelf(true))).toEqual(places(shelf(false)));
    expect(places(shelf(true)).length).toBeGreaterThan(80);
    expect(shelf(true)).toBe(shelf(true));
  });
});
