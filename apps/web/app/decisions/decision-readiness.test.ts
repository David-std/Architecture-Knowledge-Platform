import { describe, expect, it } from "vitest";
import { decisionReadiness } from "./decision-readiness";
import { nextStep, selectionRequirements } from "./decision-requirements";

describe("decisionReadiness", () => {
  it("does not count an unaccepted agent suggestion as considered", () => {
    const state = decisionReadiness({
      candidateStatus: "CONSULTATION",
      alternatives: [{ status: "CONSIDERED" }, { status: "SUGGESTED" }],
      objections: [],
      consultations: [{ status: "RESPONDED" }],
    });

    expect(state.consideredAlternatives).toBe(1);
    expect(state.selectionReady).toBe(false);
  });

  it("requires resolved objections before selection", () => {
    const blocked = decisionReadiness({
      candidateStatus: "CONSULTATION",
      alternatives: [{ status: "CONSIDERED" }, { status: "CONSIDERED" }],
      objections: [{ status: "OPEN" }],
      consultations: [{ status: "RESPONDED" }],
    });
    expect(blocked.selectionReady).toBe(false);

    const ready = decisionReadiness({
      candidateStatus: "CONSULTATION",
      alternatives: [{ status: "CONSIDERED" }, { status: "CONSIDERED" }],
      objections: [{ status: "RESOLVED" }],
      consultations: [{ status: "RESPONDED" }],
    });
    expect(ready.selectionReady).toBe(true);
  });

  it("separates capture readiness from promotion readiness", () => {
    expect(
      decisionReadiness({
        candidateStatus: "READY_FOR_REVIEW",
        alternatives: [],
        objections: [],
        consultations: [],
      }),
    ).toMatchObject({
      captureReady: true,
      promotionReady: false,
    });

    expect(
      decisionReadiness({
        candidateStatus: "READY_FOR_REVIEW",
        alternatives: [],
        objections: [],
        consultations: [],
        capturedEventId: "42",
      }),
    ).toMatchObject({
      captureReady: true,
      promotionReady: true,
    });
  });
});

describe("what a decision needs next", () => {
  const readiness = (
    considered: number,
    responded: number,
    open: number,
    candidateStatus = "CONSULTATION",
  ) =>
    decisionReadiness({
      candidateStatus,
      alternatives: Array.from({ length: considered }, () => ({
        status: "CONSIDERED",
      })),
      objections: Array.from({ length: open }, () => ({ status: "OPEN" })),
      consultations: Array.from({ length: responded }, () => ({
        status: "RESPONDED",
      })),
    });

  it("marks each requirement by the same rule that lets the person choose", () => {
    for (const [considered, responded, open] of [
      [2, 1, 0],
      [1, 1, 0],
      [2, 0, 0],
      [2, 1, 1],
    ] as const) {
      const state = readiness(considered, responded, open);
      expect(
        selectionRequirements(state).every((requirement) => requirement.met),
      ).toBe(state.selectionReady);
    }
  });

  it("names one next step", () => {
    const step = (state: ReturnType<typeof readiness>) =>
      nextStep("CONSULTATION", state, null);
    expect(step(readiness(0, 0, 0))).toMatch(/alternativas/u);
    expect(step(readiness(2, 0, 0))).toMatch(/opinión/u);
    expect(step(readiness(2, 1, 1))).toMatch(/objeciones/u);
    expect(step(readiness(2, 1, 0))).toMatch(/ya puede elegir/u);
    const chosen = readiness(2, 1, 0, "READY_FOR_REVIEW");
    expect(nextStep("READY_FOR_REVIEW", chosen, null)).toMatch(/evidencia/u);
    expect(nextStep("READY_FOR_REVIEW", chosen, "42")).toMatch(/revisión/u);
    expect(nextStep("APPROVED", readiness(2, 1, 0, "APPROVED"), "42")).toBe("");
  });
});
