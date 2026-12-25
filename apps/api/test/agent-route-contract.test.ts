import { apiOperations } from "@akp/contracts";
import { describe, expect, it } from "vitest";
import { agentProcessRouteAction } from "../src/auth.js";

describe("what the contract says agents can do", () => {
  it("is what the server lets them do", () => {
    const said = new Map<string, string | null>();
    const real = new Map<string, string | null>();
    for (const { method, route, agentAction } of apiOperations()) {
      said.set(`${method} ${route}`, agentAction);
      real.set(
        `${method} ${route}`,
        agentProcessRouteAction(method, route.replace(/\{[^}]+\}/gu, "x")),
      );
    }
    expect(Object.fromEntries(said)).toEqual(Object.fromEntries(real));
  });
});
