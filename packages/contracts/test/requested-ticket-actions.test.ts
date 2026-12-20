import { describe, expect, it } from "vitest";
import {
  allowedCreateIssueTargets,
  buildRequestedIssue,
  evaluateTicketWriteConflict,
  parseTicketActionParameters,
  resolveTicketActionSettings,
  ticketActionSupported,
  type TicketSnapshot,
} from "../src/ticket-write-back.js";

describe("requested ticket actions", () => {
  const observed = { sourceVersion: null, status: "open", assigneeId: null };
  const sha = "a".repeat(40);
  const pull: TicketSnapshot = {
    visible: true,
    updatedAt: "2026-12-20T10:00:00Z",
    status: "open",
    statusCategory: "NOT_STARTED",
    assigneeId: null,
    markerPresent: false,
    isPullRequest: true,
    pullRequest: {
      draft: false,
      merged: false,
      mergeable: true,
      mergeableState: "clean",
      headSha: sha,
      requestedReviewers: ["octocat"],
    },
  };
  const merge = (
    over: Partial<NonNullable<TicketSnapshot["pullRequest"]>>,
    expectedHeadSha: string | null = null,
  ) =>
    evaluateTicketWriteConflict({
      action: "MERGE_PULL_REQUEST",
      observed,
      current: { ...pull, pullRequest: { ...pull.pullRequest!, ...over } },
      parameters: { expectedHeadSha },
    });

  it("merges only what GitHub reports mergeable, at the expected head", () => {
    expect(merge({})).toEqual({ kind: "PROCEED" });
    expect(merge({ mergeableState: "has_hooks" })).toEqual({ kind: "PROCEED" });
    for (const mergeableState of [
      "blocked",
      "behind",
      "dirty",
      "unstable",
      "draft",
      "something_new",
    ])
      expect(merge({ mergeableState }), mergeableState).toEqual({
        kind: "CONFLICT",
        code: "PULL_REQUEST_NOT_MERGEABLE",
      });
    expect(merge({ draft: true })).toMatchObject({ kind: "CONFLICT" });
    expect(merge({ mergeable: false })).toMatchObject({ kind: "CONFLICT" });
    expect(merge({ mergeable: null, mergeableState: "unknown" })).toEqual({
      kind: "WAIT",
      code: "MERGEABILITY_PENDING",
    });
    expect(merge({}, sha)).toEqual({ kind: "PROCEED" });
    expect(merge({}, "b".repeat(40))).toEqual({
      kind: "CONFLICT",
      code: "HEAD_MOVED",
    });
  });

  it("checks closed, merged and non-pull-request objects for every action", () => {
    const check = (
      action: "REQUEST_REVIEWERS" | "MERGE_PULL_REQUEST" | "CLOSE_PULL_REQUEST",
      current: TicketSnapshot,
      reviewers = ["hubot"],
    ) =>
      evaluateTicketWriteConflict({
        action,
        observed,
        current,
        parameters: { reviewers },
      });
    const done = { ...pull, statusCategory: "DONE" as const };
    const merged = { ...done, status: "merged" };
    const closed = { ...done, status: "closed" };
    expect(check("MERGE_PULL_REQUEST", merged).kind).toBe("SKIP");
    expect(check("MERGE_PULL_REQUEST", closed).kind).toBe("CONFLICT");
    expect(check("CLOSE_PULL_REQUEST", merged).kind).toBe("SKIP");
    expect(check("CLOSE_PULL_REQUEST", closed).kind).toBe("SKIP");
    expect(check("CLOSE_PULL_REQUEST", pull).kind).toBe("PROCEED");
    // AKP's completed label on an open pull request does not close it.
    expect(
      check("CLOSE_PULL_REQUEST", { ...done, doneByWorkStateLabel: true }).kind,
    ).toBe("PROCEED");
    expect(check("REQUEST_REVIEWERS", closed).kind).toBe("CONFLICT");
    expect(check("REQUEST_REVIEWERS", pull).kind).toBe("PROCEED");
    expect(check("REQUEST_REVIEWERS", pull, ["OctoCat"])).toEqual({
      kind: "SKIP",
      code: "ALREADY_APPLIED",
    });
    for (const action of [
      "REQUEST_REVIEWERS",
      "MERGE_PULL_REQUEST",
      "CLOSE_PULL_REQUEST",
    ] as const)
      expect(check(action, { ...pull, isPullRequest: false })).toEqual({
        kind: "CONFLICT",
        code: "NOT_A_PULL_REQUEST",
      });
  });

  it("still comments on a pull request AKP labelled completed", () => {
    expect(
      evaluateTicketWriteConflict({
        action: "COMMENT",
        observed,
        current: {
          ...pull,
          statusCategory: "DONE",
          doneByWorkStateLabel: true,
        },
      }),
    ).toEqual({ kind: "PROCEED" });
  });

  it("validates typed parameters", () => {
    expect(
      parseTicketActionParameters("REQUEST_REVIEWERS", {
        reviewers: ["Octo-Cat", "octo-cat", "hubot"],
      }),
    ).toEqual({
      action: "REQUEST_REVIEWERS",
      reviewers: ["octo-cat", "hubot"],
    });
    for (const reviewers of [[], ["a b"], ["-x"], ["org/team"], undefined])
      expect(() =>
        parseTicketActionParameters("REQUEST_REVIEWERS", { reviewers }),
      ).toThrow("TICKET_REVIEWERS_INVALID");
    expect(() =>
      parseTicketActionParameters("MERGE_PULL_REQUEST", {
        expectedHeadSha: "main",
      }),
    ).toThrow("TICKET_EXPECTED_HEAD_SHA_INVALID");
    expect(() => parseTicketActionParameters("CREATE_ISSUE", {})).toThrow(
      "TICKET_ISSUE_TITLE_INVALID",
    );
  });

  it("builds a sanitized, attributed, bounded issue with the marker last", () => {
    const issue = buildRequestedIssue({
      title: "# Fix <b>retry</b>",
      body: `See [x](https://evil.example)\ntoken ghp_abcdefghijklmnopqrstuvwxyz0123456789\n${"y".repeat(400)}\n`.repeat(
        40,
      ),
      requesterLabel: "agent-a",
      intentId: "i-9",
    });
    expect(issue.title).toBe("Fix retry");
    expect(issue.body).not.toMatch(/ghp_|evil/u);
    expect(issue.body).toContain("Opened by AKP for: agent-a");
    expect(issue.body.endsWith("Ref: akp-intent:i-9")).toBe(true);
    expect(issue.body.length).toBeLessThanOrEqual(6000);
  });

  it("limits where issues may be created and what each provider supports", () => {
    expect(() =>
      resolveTicketActionSettings("jira", {
        createIssueTargets: ['K" OR 1=1'],
      }),
    ).toThrow("TICKET_CREATE_TARGET_INVALID");
    const settings = resolveTicketActionSettings("github", {
      createIssueTargets: ["Acme/App", "other/repo"],
    });
    expect(settings.mergeMethod).toBe("merge");
    const repositories = ["acme/app", "acme/web"];
    expect(
      allowedCreateIssueTargets({ provider: "github", settings, repositories }),
    ).toEqual(["acme/app"]);
    expect(
      allowedCreateIssueTargets({
        provider: "github",
        settings: { ...settings, createIssueTargets: [] },
        repositories,
      }),
    ).toEqual(repositories);
    expect(
      allowedCreateIssueTargets({
        provider: "jira",
        settings: resolveTicketActionSettings("jira", null),
        repositories: [],
      }),
    ).toEqual([]);
    expect(ticketActionSupported("CREATE_ISSUE", "jira")).toBe(true);
    expect(ticketActionSupported("MERGE_PULL_REQUEST", "jira")).toBe(false);
    expect(ticketActionSupported("MERGE_PULL_REQUEST", "github")).toBe(true);
  });
});
