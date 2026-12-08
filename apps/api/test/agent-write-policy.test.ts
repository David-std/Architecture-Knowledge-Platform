import { describe, expect, it } from "vitest";
import { isWriteAction } from "../src/agent-write-policy.js";

describe("agent write policy", () => {
  it("screens every principal action except the read actions", () => {
    expect(isWriteAction("workspace:read")).toBe(false);
    expect(isWriteAction("knowledge:read")).toBe(false);
    for (const action of [
      "workspace:event:append",
      "workspace:handoff",
      "workspace:claim",
      "knowledge:propose",
    ])
      expect(isWriteAction(action)).toBe(true);
  });
});
