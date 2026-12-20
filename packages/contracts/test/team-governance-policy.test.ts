import { describe, expect, it } from "vitest";
import {
  FIXED_GOVERNANCE_RULES,
  GOVERNANCE_DECISIONS,
  GOVERNED_ACTIONS,
  GOVERNED_ACTION_CATALOG,
  assertGovernancePolicyRule,
  isAgentSelfApproval,
  personTokenGovernanceAllowed,
  resolveGovernedActionDecision,
  type GovernancePolicyRule,
} from "../src/team-governance-policy.js";

const vault = "33333333-3333-4333-8333-333333333333";
const agent = "11111111-1111-4111-8111-111111111111";
const otherAgent = "22222222-2222-4222-8222-222222222222";

describe("team governance policy", () => {
  it("ships secure defaults", () => {
    expect(
      Object.fromEntries(
        GOVERNED_ACTIONS.map((action) => [
          action,
          resolveGovernedActionDecision([], action, agent),
        ]),
      ),
    ).toEqual({
      COMMENT: "REQUIRE_APPROVAL",
      TRANSITION: "REQUIRE_APPROVAL",
      CLOSE: "REQUIRE_APPROVAL",
      CREATE_ISSUE: "REQUIRE_APPROVAL",
      REQUEST_REVIEWERS: "REQUIRE_APPROVAL",
      MERGE_PULL_REQUEST: "DENY",
      CLOSE_PULL_REQUEST: "REQUIRE_APPROVAL",
      REVIEW_DECISION: "DENY",
      REVIEW_SELF_APPROVAL: "DENY",
      PERSON_TOKEN_GOVERNANCE: "DENY",
    });
    expect(FIXED_GOVERNANCE_RULES).toHaveLength(4);
  });

  for (const action of GOVERNED_ACTIONS) {
    const descriptor = GOVERNED_ACTION_CATALOG[action];
    const scope = descriptor.scope === "SPACE" ? null : vault;
    it(`applies every decision ${action} supports and refuses the others`, () => {
      for (const decision of GOVERNANCE_DECISIONS) {
        const rule: GovernancePolicyRule = {
          action,
          decision,
          agentPrincipalId: null,
          vaultId: scope,
        };
        if (descriptor.decisions.includes(decision)) {
          expect(() => assertGovernancePolicyRule(rule)).not.toThrow();
          expect(resolveGovernedActionDecision([rule], action, agent)).toBe(
            decision,
          );
        } else {
          expect(() => assertGovernancePolicyRule(rule)).toThrow(
            "GOVERNANCE_DECISION_NOT_SUPPORTED",
          );
          // A row written around the API falls back to the default.
          expect(resolveGovernedActionDecision([rule], action, agent)).toBe(
            descriptor.defaultDecision,
          );
        }
      }
    });
    if (!descriptor.perAgent) continue;
    it(`lets an agent rule win over the vault rule for ${action}`, () => {
      const rules: GovernancePolicyRule[] = [
        { action, decision: "DENY", agentPrincipalId: null, vaultId: vault },
        { action, decision: "ALLOW", agentPrincipalId: agent, vaultId: vault },
      ];
      expect(resolveGovernedActionDecision(rules, action, agent)).toBe("ALLOW");
      expect(resolveGovernedActionDecision(rules, action, otherAgent)).toBe(
        "DENY",
      );
      expect(resolveGovernedActionDecision(rules, action, null)).toBe("DENY");
    });
  }

  it("keeps rules in the scope their action has", () => {
    expect(() =>
      assertGovernancePolicyRule({
        action: "CLOSE",
        decision: "ALLOW",
        agentPrincipalId: null,
        vaultId: null,
      }),
    ).toThrow("GOVERNANCE_VAULT_REQUIRED");
    expect(() =>
      assertGovernancePolicyRule({
        action: "PERSON_TOKEN_GOVERNANCE",
        decision: "ALLOW",
        agentPrincipalId: null,
        vaultId: vault,
      }),
    ).toThrow("GOVERNANCE_SPACE_SCOPE_REQUIRED");
  });

  it("treats the author's agents as one side, and people not at all", () => {
    const approval = {
      approverIsAgent: true,
      approverOwnerId: "owner-a",
      approverPrincipalId: agent,
      authorId: "owner-a",
      authorPrincipalId: agent,
    };
    expect(isAgentSelfApproval(approval)).toBe(true);
    // Another agent of the owner, or the owner, wrote it.
    expect(
      isAgentSelfApproval({ ...approval, authorPrincipalId: otherAgent }),
    ).toBe(true);
    expect(isAgentSelfApproval({ ...approval, authorPrincipalId: null })).toBe(
      true,
    );
    expect(
      isAgentSelfApproval({
        ...approval,
        authorId: "owner-b",
        authorPrincipalId: otherAgent,
      }),
    ).toBe(false);
    expect(
      isAgentSelfApproval({
        ...approval,
        authorId: null,
        authorPrincipalId: null,
      }),
    ).toBe(false);
    expect(isAgentSelfApproval({ ...approval, approverIsAgent: false })).toBe(
      false,
    );
  });

  it("allows a person token only when every space it reaches does", () => {
    const decisions = new Map([
      ["s-1", "ALLOW" as const],
      ["s-2", "DENY" as const],
    ]);
    expect(personTokenGovernanceAllowed(decisions, ["s-1"])).toBe(true);
    expect(personTokenGovernanceAllowed(decisions, ["s-1", "s-2"])).toBe(false);
    expect(personTokenGovernanceAllowed(decisions, ["s-1", "s-3"])).toBe(false);
    expect(personTokenGovernanceAllowed(decisions, [])).toBe(false);
  });
});
