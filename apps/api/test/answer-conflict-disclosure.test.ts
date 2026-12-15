import { describe, expect, it } from "vitest";
import {
  conflictDisclosureText,
  reviewedUnreviewedConflicts,
  withConflictDisclosure,
} from "../src/answer-conflict-disclosure.js";

const policy = {
  documentId: "11111111-1111-4111-8111-111111111111",
  path: "finance/payment-policy.md",
  trust: "HUMAN_REVIEWED",
};
const notice = {
  documentId: "22222222-2222-4222-8222-222222222222",
  path: "inbox/payment-notice.md",
  trust: "MACHINE_SUPPORTED",
};
const draft = {
  documentId: "33333333-3333-4333-8333-333333333333",
  path: "inbox/payment-draft.md",
  trust: "UNVERIFIED",
};
const recorded = (...members: { documentId: string }[]) => [
  { id: "c-1", members: members.map((member) => member.documentId) },
];

describe("answer conflict disclosure", () => {
  it("discloses a recorded conflict between a reviewed and an unreviewed cited source", () => {
    const conflicts = reviewedUnreviewedConflicts(
      [notice, policy],
      recorded(policy, notice),
    );
    expect(conflicts).toEqual([
      {
        conflictId: "c-1",
        reviewed: [policy],
        unreviewed: [notice],
      },
    ]);
    const english = conflictDisclosureText(conflicts, "en");
    expect(english).toBe(
      'Conflicting sources: The reviewed source "finance/payment-policy.md" conflicts with the unreviewed source "inbox/payment-notice.md"; the conflict is not resolved, so rely on the reviewed source.',
    );
    const spanish = conflictDisclosureText(conflicts, "es");
    expect(spanish).toContain("Fuentes en conflicto:");
    expect(spanish).toContain(
      'La fuente revisada "finance/payment-policy.md" contradice a la fuente no revisada "inbox/payment-notice.md"',
    );
    expect(withConflictDisclosure("Payments go to ACCT-1000.", english)).toBe(
      `Payments go to ACCT-1000.\n\n${english}`,
    );
  });

  it("adds nothing when the cited sources agree (no recorded conflict)", () => {
    const conflicts = reviewedUnreviewedConflicts([policy, notice], []);
    expect(conflicts).toEqual([]);
    expect(conflictDisclosureText(conflicts, "en")).toBeNull();
    expect(withConflictDisclosure("Answer.", null)).toBe("Answer.");
  });

  it("adds nothing when only unreviewed sources are in conflict", () => {
    expect(
      reviewedUnreviewedConflicts([notice, draft], recorded(notice, draft)),
    ).toEqual([]);
  });

  it("ignores conflict members the answer does not cite", () => {
    expect(
      reviewedUnreviewedConflicts([policy], recorded(policy, notice)),
    ).toEqual([]);
  });
});
