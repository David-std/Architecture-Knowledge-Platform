import { describe, expect, it } from "vitest";
import { diagonals, TILE } from "./diagonals";

describe("the diagonals behind the sign-in", () => {
  it("breaks some lines and leaves others whole", () => {
    const paths = diagonals().match(/<path[^>]*>/gu) ?? [];
    const broken = paths.filter((path) => path.includes("dasharray"));
    expect(broken.length).toBeGreaterThan(0);
    expect(broken.length).toBeLessThan(paths.length);
  });

  it("fits a whole number of dashes, so that they meet across tiles", () => {
    for (const [, parts] of diagonals().matchAll(/dasharray="([\d. ]+)"/gu)) {
      const each = parts!.split(" ").reduce((sum, part) => sum + +part, 0);
      const times = (TILE * Math.SQRT2) / each;
      expect(Math.abs(times - Math.round(times))).toBeLessThan(0.01);
    }
  });
});
