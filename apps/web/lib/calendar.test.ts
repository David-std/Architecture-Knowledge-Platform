import { describe, expect, it } from "vitest";
import { addDays, addMonths, dayLabel, instant, monthWeeks } from "./calendar";

describe("calendar", () => {
  it("moves by days and months without skipping short months", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
  });

  it("lays a month out in weeks that start on Monday", () => {
    const weeks = monthWeeks("2026-12-22");
    expect(weeks).toHaveLength(5);
    expect(weeks[0]).toEqual([
      null,
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
    ]);
    expect(weeks.flat().filter(Boolean)).toHaveLength(31);
    // A month whose first day is a Monday has no empty week before it.
    expect(monthWeeks("2026-06-10")[0]?.[0]).toBe("2026-06-01");
  });

  it("names a day and keeps what it cannot read", () => {
    expect(dayLabel("2026-12-22")).toBe("22 dic 2026");
    expect(dayLabel("2026-01-01T00:00:00.000Z")).toBe("1 ene 2026");
    expect(dayLabel("2026-01-01T17:12:00-05:00")).toBe("1 ene 2026, 17:12");
    expect(dayLabel("ayer")).toBe("ayer");
  });

  it("sends a day alone, or the instant it starts or ends", () => {
    expect(instant("2026-10-01")).toBe("2026-10-01");
    expect(instant("2026-10-01", "start")).toBe("2026-10-01T00:00:00Z");
    expect(instant("2026-10-01", "end")).toBe("2026-10-01T23:59:59Z");
    expect(instant("", "end")).toBe("");
  });
});
