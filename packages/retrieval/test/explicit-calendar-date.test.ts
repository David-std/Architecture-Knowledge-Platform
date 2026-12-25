import { describe, it, expect } from "vitest";
import {
  explicitFullCalendarDateKeys,
  explicitFullCalendarDateBindingsMatch,
} from "../src/explicit-calendar-date.js";

describe("explicit calendar-day binding (necessary but not sufficient)", () => {
  it.each([
    ["September 30, 2026", ["2026-09-30"]],
    ["30 de septiembre de 2026", ["2026-09-30"]],
    ["30 septiembre 2026", ["2026-09-30"]],
    ["2026-09-30", ["2026-09-30"]],
    ["30/09/2026", ["2026-09-30"]],
    ["February 29, 2024", ["2024-02-29"]],
    ["2026-02-29", []],
    ["February 29, 2026", []],
    ["2026-02-30", []],
    ["2026", []],
    ["01/02/2026", ["2026-02-01"]],
    ["v3.2.1", []],
    ["no dates", []],
  ])("parses only valid complete dates in %s", (value, expected) => {
    expect(explicitFullCalendarDateKeys(value)).toEqual(expected);
  });
  it("compares ES query day against ISO English original SOURCE without translating the answer", () => {
    expect(
      explicitFullCalendarDateBindingsMatch(
        "¿Cuál fue la carga de ZX-91 el 30 de septiembre de 2026?",
        "On 2026-09-30 ZX-91 charge was 82%.",
      ),
    ).toBe(true);
    expect(
      explicitFullCalendarDateBindingsMatch(
        "¿Cuál fue la carga de ZX-91 el 30 de septiembre de 2026?",
        "On 2026-09-29 ZX-91 charge was 82%.",
      ),
    ).toBe(false);
  });
  it("never accepts a different day merely because the year is present", () => {
    expect(
      explicitFullCalendarDateBindingsMatch(
        "What was the charge on September 30, 2026?",
        "The battery charge was 82% on September 29, 2026.",
      ),
    ).toBe(false);
  });
  it("requires every explicit date of a range, does not infer missing days", () => {
    expect(
      explicitFullCalendarDateBindingsMatch(
        "Compare 2026-09-29 and 2026-09-30",
        "The source lists 2026-09-29 only.",
      ),
    ).toBe(false);
  });
  it("does not invent a calendar day in a query mentioning only the year", () => {
    expect(
      explicitFullCalendarDateBindingsMatch(
        "What occurred in 2026?",
        "The year was 2025.",
      ),
    ).toBe(true);
  });
});
