import { describe, expect, it } from "vitest";
import { codeLabel, dateTimeLabel, noAnswerText, timeAgo } from "./labels";

describe("operator labels", () => {
  it("translates known codes and keeps unknown ones", () => {
    expect(codeLabel("AGENT_PROCESS")).toBe("Agente");
    expect(codeLabel("SOMETHING_NEW")).toBe("SOMETHING_NEW");
    expect(codeLabel("toString")).toBe("toString");
    expect(codeLabel(null)).toBe("—");
  });

  it("shows dates with their zone and keeps unreadable values", () => {
    expect(dateTimeLabel("2026-12-22T16:55:06.000Z")).toMatch(
      /22 dic 2026.*16:55 UTC/u,
    );
    expect(dateTimeLabel("not a date")).toBe("not a date");
  });

  it("explains each abstention without its code", () => {
    for (const reason of ["INSUFFICIENT_SUPPORT", "NO_SUPPORTED_MATCH", "X"])
      expect(noAnswerText({ reason }).title).not.toContain(reason);
  });
});

describe("timeAgo", () => {
  it("reads inside a sentence, also for something that just happened", () => {
    const now = Date.parse("2026-01-01T10:00:00Z");
    expect(timeAgo("2026-01-01T09:59:50Z", now)).toBe("ahora mismo");
    expect(timeAgo("2026-01-01T09:55:00Z", now)).toBe("hace 5 min");
  });
});
