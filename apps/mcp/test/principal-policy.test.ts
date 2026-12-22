import { describe, expect, it } from "vitest";
import { PERSON_TOKEN_GOVERNANCE_DENIED } from "@akp/contracts";
import {
  GOVERNANCE_TOOLS,
  GovernanceToolDeniedError,
  assertGovernanceToolAllowed,
  assertNoPersonTokenGovernanceOverride,
} from "../src/principal-policy.js";

const personToken = { principalKind: "HUMAN", authenticationKind: "API_TOKEN" };

describe("MCP person-token governance policy", () => {
  it("denies governance tools to a person's API token", () => {
    for (const tool of GOVERNANCE_TOOLS) {
      expect(() => assertGovernanceToolAllowed(tool, personToken)).toThrow(
        GovernanceToolDeniedError,
      );
    }
  });

  it("allows them when the API reports the team policy allows the token", () => {
    for (const tool of GOVERNANCE_TOOLS)
      expect(() =>
        assertGovernanceToolAllowed(tool, {
          ...personToken,
          personTokenGovernanceAllowed: true,
        }),
      ).not.toThrow();
  });

  it("returns the same error code as the API", () => {
    try {
      assertGovernanceToolAllowed("akp_reindex", personToken);
      expect.unreachable();
    } catch (error) {
      expect((error as GovernanceToolDeniedError).code).toBe(
        PERSON_TOKEN_GOVERNANCE_DENIED,
      );
    }
  });

  it("denies when the credential cannot be determined", () => {
    expect(() =>
      assertGovernanceToolAllowed("akp_approve_review", null),
    ).toThrow(PERSON_TOKEN_GOVERNANCE_DENIED);
    expect(() =>
      assertGovernanceToolAllowed("akp_approve_review", {
        principalKind: null,
        authenticationKind: null,
      }),
    ).toThrow(PERSON_TOKEN_GOVERNANCE_DENIED);
  });

  it("leaves agent principals to the API's route allowlist", () => {
    expect(() =>
      assertGovernanceToolAllowed("akp_approve_review", {
        principalKind: "AGENT_PROCESS",
        authenticationKind: "PRINCIPAL_TOKEN",
      }),
    ).not.toThrow();
  });

  it("never restricts read or workspace tools", () => {
    for (const tool of [
      "akp_search",
      "akp_build_context",
      "akp_claim_workspace_work",
    ]) {
      expect(() =>
        assertGovernanceToolAllowed(tool, personToken),
      ).not.toThrow();
    }
  });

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
