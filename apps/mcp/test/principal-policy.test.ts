import { describe, expect, it } from "vitest";
import {
  GOVERNANCE_TOOLS,
  GovernanceToolDeniedError,
  assertGovernanceToolAllowed,
  loadPersonTokenGovernance,
} from "../src/principal-policy.js";

describe("MCP person-token governance policy", () => {
  it("denies governance tools to a person's token by default", () => {
    for (const tool of GOVERNANCE_TOOLS) {
      expect(() => assertGovernanceToolAllowed(tool, "HUMAN", "deny")).toThrow(
        GovernanceToolDeniedError,
      );
    }
  });

  it("denies when the principal kind cannot be determined", () => {
    expect(() =>
      assertGovernanceToolAllowed("akp_approve_review", null, "deny"),
    ).toThrow("MCP_PERSON_TOKEN_GOVERNANCE_DENIED");
  });

  it("leaves agent principals to the API's route allowlist", () => {
    expect(() =>
      assertGovernanceToolAllowed(
        "akp_approve_review",
        "AGENT_PROCESS",
        "deny",
      ),
    ).not.toThrow();
  });

  it("never restricts read or workspace tools", () => {
    for (const tool of [
      "akp_search",
      "akp_build_context",
      "akp_claim_workspace_work",
    ]) {
      expect(() =>
        assertGovernanceToolAllowed(tool, "HUMAN", "deny"),
      ).not.toThrow();
    }
  });

  it("allows a person's token only when the operator says so", () => {
    expect(() =>
      assertGovernanceToolAllowed("akp_reindex", "HUMAN", "allow"),
    ).not.toThrow();
    expect(loadPersonTokenGovernance({})).toBe("deny");
    expect(
      loadPersonTokenGovernance({ AKP_MCP_PERSON_TOKEN_GOVERNANCE: "allow" }),
    ).toBe("allow");
    expect(() =>
      loadPersonTokenGovernance({ AKP_MCP_PERSON_TOKEN_GOVERNANCE: "yes" }),
    ).toThrow("AKP_MCP_PERSON_TOKEN_GOVERNANCE");
  });
});
