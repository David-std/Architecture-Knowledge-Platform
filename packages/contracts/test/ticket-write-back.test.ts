import { describe, expect, it } from "vitest";
import {
  TICKET_COMMENT_LIMITS,
  TicketWritePolicyError,
  assertTicketWritePolicyRule,
  buildTicketHandoffComment,
  evaluateTicketWriteConflict,
  initialTicketWriteIntentStatus,
  resolveTicketWriteDecision,
  sanitizeTicketCommentText,
  ticketCommentMarkdown,
  ticketWriteIdempotencyKey,
  ticketWriteMarker,
  type TicketSnapshot,
  type TicketWritePolicyRule,
} from "../src/ticket-write-back.js";

const agent = "11111111-1111-4111-8111-111111111111";
const otherAgent = "22222222-2222-4222-8222-222222222222";

describe("ticket write-back policy", () => {
  it("requires approval for every action by default", () => {
    for (const action of ["COMMENT", "TRANSITION", "CLOSE"] as const) {
      expect(resolveTicketWriteDecision([], action, agent)).toBe(
        "REQUIRE_APPROVAL",
      );
    }
  });

  it("prefers a principal rule over the vault rule", () => {
    const rules: TicketWritePolicyRule[] = [
      { actionType: "TRANSITION", decision: "ALLOW", agentPrincipalId: null },
      { actionType: "TRANSITION", decision: "DENY", agentPrincipalId: agent },
      {
        actionType: "COMMENT",
        decision: "ALLOW",
        agentPrincipalId: otherAgent,
      },
    ];
    expect(resolveTicketWriteDecision(rules, "TRANSITION", agent)).toBe("DENY");
    expect(resolveTicketWriteDecision(rules, "TRANSITION", otherAgent)).toBe(
      "ALLOW",
    );
    expect(resolveTicketWriteDecision(rules, "COMMENT", agent)).toBe(
      "REQUIRE_APPROVAL",
    );
    expect(resolveTicketWriteDecision(rules, "COMMENT", otherAgent)).toBe(
      "ALLOW",
    );
    expect(resolveTicketWriteDecision(rules, "TRANSITION", null)).toBe("ALLOW");
  });

  it("never lets CLOSE run without approval", () => {
    expect(() =>
      assertTicketWritePolicyRule({
        actionType: "CLOSE",
        decision: "ALLOW",
        agentPrincipalId: null,
      }),
    ).toThrow(TicketWritePolicyError);
    // A stored row written around the API is clamped as well.
    expect(
      resolveTicketWriteDecision(
        [{ actionType: "CLOSE", decision: "ALLOW", agentPrincipalId: agent }],
        "CLOSE",
        agent,
      ),
    ).toBe("REQUIRE_APPROVAL");
    expect(
      resolveTicketWriteDecision(
        [{ actionType: "CLOSE", decision: "DENY", agentPrincipalId: null }],
        "CLOSE",
        agent,
      ),
    ).toBe("DENY");
  });

  it("maps decisions to initial intent states", () => {
    expect(initialTicketWriteIntentStatus("ALLOW")).toBe("READY");
    expect(initialTicketWriteIntentStatus("REQUIRE_APPROVAL")).toBe(
      "PENDING_APPROVAL",
    );
    expect(initialTicketWriteIntentStatus("DENY")).toBe("DENIED");
  });

  it("derives one idempotency key per action, event and ticket", () => {
    const base = {
      action: "COMMENT" as const,
      workspaceEventId: "42",
      connectorId: "c-1",
      objectId: "10001",
    };
    expect(ticketWriteIdempotencyKey(base)).toBe(
      ticketWriteIdempotencyKey({ ...base }),
    );
    expect(ticketWriteIdempotencyKey(base)).not.toBe(
      ticketWriteIdempotencyKey({ ...base, action: "TRANSITION" }),
    );
    expect(ticketWriteIdempotencyKey(base)).not.toBe(
      ticketWriteIdempotencyKey({ ...base, workspaceEventId: "43" }),
    );
    expect(ticketWriteIdempotencyKey(base)).not.toBe(
      ticketWriteIdempotencyKey({ ...base, objectId: "10002" }),
    );
  });
});

describe("ticket comment sanitization", () => {
  it("flattens markup, links, HTML and local paths", () => {
    expect(
      sanitizeTicketCommentText(
        "## Fixed <script>x</script> see [docs](https://evil.example) in C:\\Users\\me\\repo\\file.ts\nand /home/me/project",
      ),
    ).toBe("Fixed x see docs in [local path removed] and [local path removed]");
  });

  it("replaces a credential-shaped value", () => {
    expect(
      sanitizeTicketCommentText(
        "token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      ),
    ).toBe("[removed: possible credential]");
    expect(sanitizeTicketCommentText("the PIN is 583011")).toBe(
      "[removed: possible credential]",
    );
  });

  it("strips control and invisible characters and bounds length", () => {
    const long = `a\u0007b\u200Bc ${"x".repeat(1000)}`;
    const cleaned = sanitizeTicketCommentText(long);
    expect(cleaned.startsWith("a bc ")).toBe(true);
    expect(cleaned.length).toBe(TICKET_COMMENT_LIMITS.itemCharacters);
    expect(cleaned.endsWith("…")).toBe(true);
  });

  it("builds an attributed, bounded comment from the handoff record only", () => {
    const body = buildTicketHandoffComment({
      handoff: {
        summary: "Webhook retries implemented",
        completed: Array.from({ length: 12 }, (_, i) => `step ${i + 1}`),
        remaining: ["- add metrics"],
        blockers: [],
        testOutcomes: ["unit: 14 passed"],
      },
      agentPrincipalLabel: "agent-a (agent_process 1234abcd)",
      intentId: "00000000-0000-4000-8000-000000000001",
    });
    const lines = body.split("\n");
    expect(lines[0]).toBe("AKP handoff update");
    expect(lines[1]).toBe(
      "Posted by AKP for agent principal: agent-a (agent_process 1234abcd)",
    );
    expect(body).toContain("Summary: Webhook retries implemented");
    expect(body).toContain("- step 8");
    expect(body).not.toContain("- step 9");
    expect(body).toContain("- (4 more in AKP)");
    expect(body).toContain("Remaining:\n- add metrics");
    expect(body).not.toContain("Blockers:");
    expect(lines.at(-1)).toBe(
      `Ref: ${ticketWriteMarker("00000000-0000-4000-8000-000000000001")}`,
    );
    expect(body.length).toBeLessThanOrEqual(
      TICKET_COMMENT_LIMITS.totalCharacters,
    );
  });

  it("keeps the total body within the limit and the marker last", () => {
    const body = buildTicketHandoffComment({
      handoff: {
        summary: "s".repeat(5000),
        completed: Array.from({ length: 8 }, () => "c".repeat(500)),
        remaining: Array.from({ length: 8 }, () => "r".repeat(500)),
        blockers: Array.from({ length: 8 }, () => "b".repeat(500)),
        testOutcomes: Array.from({ length: 8 }, () => "t".repeat(500)),
      },
      agentPrincipalLabel: "agent",
      intentId: "id-1",
    });
    expect(body.length).toBeLessThanOrEqual(
      TICKET_COMMENT_LIMITS.totalCharacters,
    );
    expect(body.endsWith("Ref: akp-intent:id-1")).toBe(true);
    expect(body).toContain("\n…\n");
  });

  it("escapes Markdown for providers that render it", () => {
    expect(ticketCommentMarkdown("Summary: use *bold* [x](y)\n- item_1")).toBe(
      "Summary: use \\*bold\\* \\[x\\]\\(y\\)\n- item\\_1",
    );
  });
});

describe("ticket write conflict detection", () => {
  const observed = {
    sourceVersion: "2026-12-14T10:00:00.000Z",
    status: "To Do",
    assigneeId: "user-1",
  };
  const unchanged: TicketSnapshot = {
    visible: true,
    updatedAt: "2026-12-14T10:00:00.000Z",
    status: "To Do",
    statusCategory: "NOT_STARTED",
    assigneeId: "user-1",
    markerPresent: false,
  };

  it("proceeds when the ticket is unchanged", () => {
    expect(
      evaluateTicketWriteConflict({
        action: "TRANSITION",
        observed,
        current: unchanged,
      }),
    ).toEqual({ kind: "PROCEED" });
  });

  it("is a conflict when the ticket is no longer visible", () => {
    for (const action of ["COMMENT", "TRANSITION", "CLOSE"] as const) {
      expect(
        evaluateTicketWriteConflict({
          action,
          observed,
          current: { ...unchanged, visible: false },
        }),
      ).toEqual({ kind: "CONFLICT", code: "TICKET_NOT_VISIBLE" });
    }
  });

  it("does not transition a ticket that is already done", () => {
    expect(
      evaluateTicketWriteConflict({
        action: "TRANSITION",
        observed,
        current: {
          ...unchanged,
          status: "Done",
          statusCategory: "DONE",
          updatedAt: "2026-12-14T11:00:00.000Z",
        },
      }),
    ).toEqual({ kind: "CONFLICT", code: "ALREADY_DONE" });
  });

  it("does not comment on a ticket someone else closed, but may annotate AKP's own close", () => {
    const closed = {
      ...unchanged,
      status: "Done",
      statusCategory: "DONE" as const,
      updatedAt: "2026-12-14T11:00:00.000Z",
    };
    expect(
      evaluateTicketWriteConflict({
        action: "COMMENT",
        observed,
        current: closed,
      }),
    ).toEqual({ kind: "CONFLICT", code: "ALREADY_DONE" });
    expect(
      evaluateTicketWriteConflict({
        action: "COMMENT",
        observed,
        current: closed,
        akpResultingStatuses: ["Done"],
      }),
    ).toEqual({ kind: "PROCEED" });
    expect(
      evaluateTicketWriteConflict({
        action: "COMMENT",
        observed,
        current: {
          ...unchanged,
          status: "In Review",
          statusCategory: "IN_PROGRESS",
        },
      }),
    ).toEqual({ kind: "PROCEED" });
  });

  it("skips a state change the ticket already has", () => {
    expect(
      evaluateTicketWriteConflict({
        action: "TRANSITION",
        observed,
        current: { ...unchanged, statusCategory: "IN_PROGRESS" },
      }),
    ).toEqual({ kind: "SKIP", code: "ALREADY_IN_TARGET_STATE" });
    expect(
      evaluateTicketWriteConflict({
        action: "CLOSE",
        observed,
        current: { ...unchanged, statusCategory: "DONE" },
      }),
    ).toEqual({ kind: "SKIP", code: "ALREADY_IN_TARGET_STATE" });
  });

  it("is a conflict when the ticket was reassigned or moved since observation", () => {
    expect(
      evaluateTicketWriteConflict({
        action: "TRANSITION",
        observed,
        current: {
          ...unchanged,
          assigneeId: "user-2",
          updatedAt: "2026-12-14T11:00:00.000Z",
        },
      }),
    ).toEqual({ kind: "CONFLICT", code: "REASSIGNED" });
    expect(
      evaluateTicketWriteConflict({
        action: "CLOSE",
        observed,
        current: {
          ...unchanged,
          status: "Blocked",
          statusCategory: "IN_PROGRESS",
          updatedAt: "2026-12-14T11:00:00.000Z",
        },
      }),
    ).toEqual({ kind: "CONFLICT", code: "STATUS_MOVED" });
  });

  it("accepts a status AKP itself set through an earlier write", () => {
    expect(
      evaluateTicketWriteConflict({
        action: "CLOSE",
        observed,
        current: {
          ...unchanged,
          status: "In Progress",
          statusCategory: "IN_PROGRESS",
          updatedAt: "2026-12-14T11:00:00.000Z",
        },
        akpResultingStatuses: ["In Progress"],
      }),
    ).toEqual({ kind: "PROCEED" });
  });

  it("lets an unrelated edit through", () => {
    expect(
      evaluateTicketWriteConflict({
        action: "TRANSITION",
        observed,
        current: { ...unchanged, updatedAt: "2026-12-14T12:00:00.000Z" },
      }),
    ).toEqual({ kind: "PROCEED" });
  });

  it("comments on a reassigned or moved open ticket, once", () => {
    expect(
      evaluateTicketWriteConflict({
        action: "COMMENT",
        observed,
        current: {
          ...unchanged,
          status: "In Review",
          statusCategory: "IN_PROGRESS",
          assigneeId: "user-9",
          updatedAt: "2026-12-15T00:00:00.000Z",
        },
      }),
    ).toEqual({ kind: "PROCEED" });
    expect(
      evaluateTicketWriteConflict({
        action: "COMMENT",
        observed,
        current: { ...unchanged, markerPresent: true },
      }),
    ).toEqual({ kind: "SKIP", code: "ALREADY_APPLIED" });
  });
});
