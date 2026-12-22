import { describe, expect, it } from "vitest";
import {
  contextState,
  decisionState,
  durationLabel,
  eventLabel,
  quantity,
  reviewState,
  sentenceList,
} from "./work-labels";

describe("work labels", () => {
  it("says what a state implies, not only its name", () => {
    expect(decisionState("READY_FOR_REVIEW").meaning).toMatch(/evidencia/u);
    expect(contextState("CHANGED").meaning).toMatch(/rechaza los cambios/u);
    expect(reviewState("ROLLED_BACK").label).toBe("Publicación deshecha");
  });

  it("falls back to the shared labels and shows an unknown code as it is", () => {
    expect(eventLabel("CLAIM_HANDOFF")).toBe("Traspaso");
    expect(eventLabel("SOMETHING_NEW")).toBe("SOMETHING_NEW");
    expect(decisionState("SOMETHING_NEW").label).toBe("SOMETHING_NEW");
    expect(eventLabel(null)).toBe("Sin indicar");
  });

  it("writes counts, lists and lengths of time as a sentence does", () => {
    expect(quantity(1, "pregunta", "preguntas")).toBe("1 pregunta");
    expect(quantity(0, "pregunta", "preguntas")).toBe("0 preguntas");
    expect(sentenceList(["a", "b", "c"])).toBe("a, b y c");
    expect(sentenceList([])).toBe("");
    expect(durationLabel(30)).toBe("menos de un minuto");
    expect(durationLabel(3554)).toBe("59 minutos");
    expect(durationLabel(7200)).toBe("2 horas");
    expect(durationLabel(60 * 60 * 72)).toBe("3 días");
  });
});
