import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CredentialInToolArgumentsError,
  READ_TOOLS,
  WRITE_TOOLS,
  assertNoCredentialInWrite,
} from "../src/principal-policy.js";

describe("MCP credential screen on write tools", () => {
  const event = {
    sessionId: "s1",
    eventType: "NOTE",
    payload: { steps: ["Join the bridge with PIN 6612-0045."] },
  };

  it("rejects a credential in a write tool's arguments, naming the field only", () => {
    let error: unknown;
    try {
      assertNoCredentialInWrite("akp_append_workspace_event", event);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(CredentialInToolArgumentsError);
    expect((error as Error).message).toContain("$.payload.steps[0]");
    expect((error as Error).message).not.toContain("6612-0045");
  });

  it("lets plain writes and every read through", () => {
    expect(() =>
      assertNoCredentialInWrite("akp_append_workspace_event", {
        ...event,
        payload: { steps: ["Ask the on-call lead for the bridge PIN."] },
      }),
    ).not.toThrow();
    expect(() =>
      assertNoCredentialInWrite("akp_search", {
        query: "bridge PIN 6612-0045",
      }),
    ).not.toThrow();
  });

  it("classifies every registered tool as a write or a read, never both", () => {
    const source = readFileSync(
      new URL("../src/server.ts", import.meta.url),
      "utf8",
    );
    const registered = [
      ...source.matchAll(/registerTool\(\s*"(akp_[a-z_]+)"/g),
    ].map((match) => match[1]!);
    expect(registered.length).toBeGreaterThan(40);
    for (const tool of registered)
      expect(
        Number(WRITE_TOOLS.has(tool)) + Number(READ_TOOLS.has(tool)),
        tool,
      ).toBe(1);
  });
});
