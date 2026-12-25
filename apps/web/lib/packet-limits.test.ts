import { describe, expect, it } from "vitest";
import { packetLimit } from "./packet-limits";

describe("packetLimit", () => {
  it("says known limits in the console's words and keeps the others", () => {
    expect(
      packetLimit("No source-backed material matched the request."),
    ).toMatch(/^Ningún documento con una fuente/u);
    expect(packetLimit("retry policy (OPEN)")).toBe("retry policy (OPEN)");
  });
});
