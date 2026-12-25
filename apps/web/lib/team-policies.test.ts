import { describe, expect, it } from "vitest";
import { ACTION_INFO, APPROVAL_REFUSALS } from "./team-policies";

describe("team policy wording", () => {
  it("tells the person rule from the agent rule and warns before denying it", () => {
    const person = ACTION_INFO.REVIEW_PERSON_SELF_APPROVAL!;
    const agent = ACTION_INFO.REVIEW_SELF_APPROVAL!;
    expect(person.label).toMatch(/^Una persona /u);
    expect(agent.label).toMatch(/^Un agente /u);
    expect(person.denyWarning).toContain("nadie podrá aprobar");
  });

  it("explains a refused approval and names the policy to change", () => {
    const refusal = APPROVAL_REFUSALS.REVIEW_PERSON_SELF_APPROVAL_DENIED!;
    expect(refusal.why).toContain("tú o uno de tus agentes");
    expect(refusal.next).toContain(
      ACTION_INFO.REVIEW_PERSON_SELF_APPROVAL!.label,
    );
  });
});
