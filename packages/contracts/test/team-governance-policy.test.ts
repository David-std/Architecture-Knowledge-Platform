import { describe, expect, it } from "vitest";
import {
  FIXED_GOVERNANCE_RULES,
  GOVERNANCE_DECISIONS,
  GOVERNED_ACTIONS,
  GOVERNED_ACTION_CATALOG,
  assertGovernancePolicyRule,
  isSelfApproval,
  personTokenGovernanceAllowed,
  resolveGovernedActionDecision,
  selfApprovalRefusal,
  type GovernancePolicyRule,
} from "../src/team-governance-policy.js";

const vault = "33333333-3333-4333-8333-333333333333";
const agent = "11111111-1111-4111-8111-111111111111";
const otherAgent = "22222222-2222-4222-8222-222222222222";

describe("team governance policy", () => {
  it("ships the documented defaults", () => {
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
      REVIEW_PERSON_SELF_APPROVAL: "ALLOW",
      PERSON_TOKEN_GOVERNANCE: "DENY",
      AGENT_SOURCE_SUBMISSION: "ALLOW",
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

  it("keeps the rule about people free of per-agent rules", () => {
    const rule: GovernancePolicyRule = {
      action: "REVIEW_PERSON_SELF_APPROVAL",
      decision: "ALLOW",
      agentPrincipalId: agent,
      vaultId: vault,
    };
    expect(() => assertGovernancePolicyRule(rule)).toThrow(
      "GOVERNANCE_AGENT_RULE_NOT_SUPPORTED",
    );
    // A row written around the API does not exempt the agent.
    expect(
      resolveGovernedActionDecision(
        [rule, { ...rule, decision: "DENY", agentPrincipalId: null }],
        "REVIEW_PERSON_SELF_APPROVAL",
        agent,
      ),
    ).toBe("DENY");
  });

  it("treats a person and their agents as one side", () => {
    const approval = {
      approverOwnerId: "owner-a",
      approverPrincipalId: agent,
      authorId: "owner-a",
      authorPrincipalId: agent,
    };
    expect(isSelfApproval(approval)).toBe(true);
    // Another agent of the owner, or the owner, wrote it.
    expect(isSelfApproval({ ...approval, authorPrincipalId: otherAgent })).toBe(
      true,
    );
    expect(isSelfApproval({ ...approval, authorPrincipalId: null })).toBe(true);
    expect(
      isSelfApproval({
        ...approval,
        authorId: "owner-b",
        authorPrincipalId: otherAgent,
      }),
    ).toBe(false);
    expect(
      isSelfApproval({ ...approval, authorId: null, authorPrincipalId: null }),
    ).toBe(false);
  });

  it("lets the stricter self-approval rule win", () => {
    const refusal = (
      isAgent: boolean,
      person?: "ALLOW" | "DENY",
      agents?: "ALLOW" | "DENY",
    ) => {
      const rules: GovernancePolicyRule[] = [];
      if (person)
        rules.push({
          action: "REVIEW_PERSON_SELF_APPROVAL",
          decision: person,
          agentPrincipalId: null,
          vaultId: vault,
        });
      if (agents)
        rules.push({
          action: "REVIEW_SELF_APPROVAL",
          decision: agents,
          agentPrincipalId: agent,
          vaultId: vault,
        });
      return selfApprovalRefusal(rules, { isAgent, principalId: agent });
    };
    expect(refusal(false)).toBeNull();
    expect(refusal(true)).toBe("REVIEW_SELF_APPROVAL_DENIED");
    expect(refusal(true, "ALLOW", "ALLOW")).toBeNull();
    expect(refusal(true, undefined, "ALLOW")).toBeNull();
    expect(refusal(false, "DENY")).toBe("REVIEW_PERSON_SELF_APPROVAL_DENIED");
    expect(refusal(false, "DENY", "ALLOW")).toBe(
      "REVIEW_PERSON_SELF_APPROVAL_DENIED",
    );
    expect(refusal(true, "DENY", "ALLOW")).toBe(
      "REVIEW_PERSON_SELF_APPROVAL_DENIED",
    );
    expect(refusal(true, "DENY", "DENY")).toBe("REVIEW_SELF_APPROVAL_DENIED");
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
