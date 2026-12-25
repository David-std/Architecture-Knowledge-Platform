import { describe, expect, it } from "vitest";
import { agentActionPhrase, agentExpired } from "./agent-types";

describe("agents in words", () => {
  it("reads a permission as part of a sentence and keeps an unknown one", () => {
    expect(agentActionPhrase("knowledge:propose")).toBe("proponer cambios");
    expect(agentActionPhrase("future:action")).toBe("future:action");
  });

  it("does not call active an agent whose date has passed", () => {
    const now = Date.parse("2026-12-22T17:00:00.000Z");
    expect(agentExpired({ expiresAt: "2026-12-22T16:59:59.000Z" }, now)).toBe(
      true,
    );
    expect(agentExpired({ expiresAt: "2026-12-22T17:30:00.000Z" }, now)).toBe(
      false,
    );
    expect(agentExpired({ expiresAt: null }, now)).toBe(false);
  });
});
