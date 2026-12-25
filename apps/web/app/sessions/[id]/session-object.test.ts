import { describe, expect, it } from "vitest";
import {
  handoffOpenText,
  openHandoffText,
  sessionObjectGroups,
  sessionPending,
  type SessionEvent,
} from "./session-object";

describe("sessionObjectGroups", () => {
  it("separates durable captures and handoffs without inferring relationships", () => {
    const grouped = sessionObjectGroups([
      { id: 1, event_type: "DECISION_CANDIDATE" },
      { id: 2, event_type: "ARTIFACT" },
      { id: 3, event_type: "CLAIM_HANDOFF" },
      { id: 4, event_type: "NOTE" },
      { id: 5, event_type: "QUESTION" },
    ]);

    expect(grouped.captures.map((event) => event.id)).toEqual([1, 2]);
    expect(grouped.handoffs.map((event) => event.id)).toEqual([3]);
    expect(grouped.blockers.map((event) => event.id)).toEqual([5]);
  });
});

const handoff = (
  version: number,
  payload?: Record<string, unknown>,
): SessionEvent => ({
  id: 100 + version,
  event_type: "CLAIM_HANDOFF",
  session_version: version,
  created_at: `2026-12-22T16:0${version}:00.000Z`,
  actor_principal_id: "giver",
  ...(payload ? { payload } : {}),
});

describe("sessionPending", () => {
  it("is empty in every scope when nothing was written", () => {
    const pending = sessionPending([], []);
    expect(pending).toEqual({
      handoffs: [],
      recorded: [],
      followUps: [],
      openHandoff: null,
    });
    expect(openHandoffText(pending)).toBeNull();
  });

  it("points from the empty scopes to the one item a handoff left", () => {
    const pending = sessionPending(
      [
        handoff(4, {
          workKey: "pagos/cola",
          toPrincipalId: "receiver",
          summary: "Cola desbloqueada",
          completed: ["Certificado renovado"],
          remaining: ["Avisar a los receptores"],
          questions: ["¿También a los de prueba?"],
        }),
      ],
      [],
    );
    expect(pending.handoffs[0]).toMatchObject({
      id: "104",
      fromPrincipalId: "giver",
      toPrincipalId: "receiver",
      completed: ["Certificado renovado"],
      remaining: ["Avisar a los receptores"],
      blockers: [],
      questions: ["¿También a los de prueba?"],
    });
    // The handoff's items stay in the handoff.
    expect(pending.recorded).toEqual([]);
    expect(pending.followUps).toEqual([]);
    expect(openHandoffText(pending)).toBe(
      "El último traspaso deja 1 pregunta y 1 pendiente, y AKP no registra si se resolvió.",
    );
  });

  it("keeps several items of each scope apart and never merges equal ones", () => {
    const pending = sessionPending(
      [
        handoff(2, { questions: ["¿Quién avisa?", "¿Cuándo?"] }),
        { id: 3, event_type: "QUESTION", session_version: 3 },
        { id: 4, event_type: "BLOCKER", session_version: 4 },
      ],
      ["¿Quién avisa?", "Revisar la cola"],
    );
    expect(pending.handoffs[0]!.questions).toEqual([
      "¿Quién avisa?",
      "¿Cuándo?",
    ]);
    expect(pending.recorded.map((event) => event.id)).toEqual([4, 3]);
    expect(pending.followUps).toEqual(["¿Quién avisa?", "Revisar la cola"]);
  });

  it("puts the latest handoff first and keeps the items of earlier ones", () => {
    const pending = sessionPending(
      [
        handoff(1, { remaining: ["a", "b"], blockers: ["c"] }),
        handoff(5, { summary: "Todo entregado", completed: ["d"] }),
      ],
      [],
    );
    expect(pending.handoffs.map((item) => item.id)).toEqual(["105", "101"]);
    expect(pending.handoffs[1]).toMatchObject({
      remaining: ["a", "b"],
      createdAt: "2026-12-22T16:01:00.000Z",
    });
    expect(handoffOpenText(pending.handoffs[1]!)).toBe(
      "2 pendientes y 1 bloqueo",
    );
    expect(openHandoffText(pending)).toMatch(/^Un traspaso anterior deja /u);
  });

  it("counts what is not text instead of showing it or failing", () => {
    const [read] = sessionPending(
      [
        handoff(1, {
          remaining: ["a", 7, null, { b: 1 }, " "],
          questions: "x",
        }),
      ],
      ["uno", 2],
    ).handoffs;
    expect(read).toMatchObject({
      remaining: ["a"],
      questions: ["x"],
      unreadable: 3,
    });
    expect(sessionPending([], ["uno", 2]).followUps).toEqual(["uno"]);
    expect(sessionPending([], undefined).followUps).toEqual([]);
  });

  it("accepts a handoff without a payload", () => {
    const pending = sessionPending([handoff(1)], []);
    expect(pending.handoffs[0]).toMatchObject({
      summary: null,
      workKey: null,
      toPrincipalId: null,
      remaining: [],
      unreadable: 0,
    });
    expect(pending.openHandoff).toBeNull();
  });
});
