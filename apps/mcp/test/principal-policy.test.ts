import { describe, expect, it } from "vitest";
import { assertNoPersonTokenGovernanceOverride } from "../src/principal-policy.js";

describe("MCP person-token governance setting", () => {
  it("refuses the removed allow override instead of ignoring it", () => {
    expect(() => assertNoPersonTokenGovernanceOverride({})).not.toThrow();
    expect(() =>
      assertNoPersonTokenGovernanceOverride({
        AKP_MCP_PERSON_TOKEN_GOVERNANCE: "deny",
      }),
    ).not.toThrow();
    expect(() =>
      assertNoPersonTokenGovernanceOverride({
        AKP_MCP_PERSON_TOKEN_GOVERNANCE: "allow",
      }),
    ).toThrow("no longer supported");
  });
});
