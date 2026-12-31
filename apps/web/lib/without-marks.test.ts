import { describe, expect, it } from "vitest";
import { withoutMarks } from "./without-marks";

describe("Markdown read in one line", () => {
  it("leaves out the marks and keeps the words", () => {
    expect(
      withoutMarks(
        "## Cobros\n**Nunca** dos veces, ver `cobrar` y [la guía](x.md)",
      ),
    ).toBe("Cobros\nNunca dos veces, ver cobrar y la guía");
  });
  it("reads a table cell after cell", () => {
    expect(withoutMarks("| a | b |\n|---|:--:|\n| 1 | 2 |")).toBe(
      "a · b\n1 · 2",
    );
  });
  it("does not touch what only looks like marks", () => {
    const text = "2 ** 3 y snake__case, a | b";
    expect(withoutMarks(text)).toBe(text);
  });
});
