import { describe, expect, it } from "vitest";
import { may } from "./permissions";

describe("may", () => {
  const me = {
    actor: {
      memberships: [
        { spaceId: "a", permissions: ["knowledge:read", "knowledge:curate"] },
        { spaceId: "b", permissions: ["knowledge:read"] },
      ],
    },
  };
  it("asks for the permission in the space it is about", () => {
    expect(may(me, "knowledge:curate", "a")).toBe(true);
    expect(may(me, "knowledge:curate", "b")).toBe(false);
    expect(may(me, "knowledge:curate")).toBe(true);
    expect(may({ actor: null }, "knowledge:read")).toBe(false);
  });
});
