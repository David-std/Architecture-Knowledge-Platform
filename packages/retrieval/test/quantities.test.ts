import { describe, expect, it } from "vitest";
import {
  comparedAs,
  hasAskedDate,
  hasAskedQuantity,
  hasFiguresOf,
  sameRoot,
  slipsBetween,
} from "../src/index.js";

describe("what a figure has to measure", () => {
  it.each([
    ["¿Cuánto cuesta el plan?", "El plan cuesta 45 € al mes.", true],
    ["¿Cuánto cuesta el plan?", "El plan dura 45 días.", false],
    ["What is the price of the seat?", "The seat costs $1,200.", true],
    ["What is the price of the seat?", "The seat weighs 12 kg.", false],
    ["¿Cuánto dura la garantía?", "La garantía dura tres años.", true],
    ["¿Cuánto dura la garantía?", "La garantía cubre 300 euros.", false],
    ["How long is the bridge?", "The bridge is 320 metres long.", true],
    ["How many students enrolled?", "In total 240 students enrolled.", true],
    ["¿Cuántos usuarios caben?", "Admite hasta 50 usuarios.", true],
    ["¿Cuánto pesa la caja?", "La caja mide 40 cm.", false],
  ])("%s | %s", (question, passage, answers) => {
    expect(hasAskedQuantity(question, passage)).toBe(answers);
  });
});

describe("dates and figures of the question", () => {
  it.each([
    ["¿Cuándo se firmó?", "Se firmó el 3 de marzo de 2021.", true],
    ["¿Cuándo se firmó?", "Lo firmó la directora.", false],
    ["In what year did it open?", "It opened in 1987.", true],
    ["In what year did it open?", "It opened in March.", false],
  ])("%s | %s", (question, passage, answers) => {
    expect(hasAskedDate(question, passage)).toBe(answers);
  });

  it("does not take the figure of another case for the one asked", () => {
    const question = "¿Qué pasa tras 5 intentos?";
    expect(hasFiguresOf(question, "Tras 5 intentos se bloquea.")).toBe(true);
    expect(hasFiguresOf(question, "Tras 3 intentos se avisa.")).toBe(false);
  });
});

describe("whether two words are the same", () => {
  it.each([
    ["mensajes", "mensaje", true],
    ["message", "messages", true],
    ["devolucion", "devoluciones", true],
    ["message", "month", false],
    ["mes", "mesa", false],
    ["mes", "meses", true],
    ["ano", "anos", true],
    ["red", "redes", true],
    ["car", "cars", true],
    ["use", "uses", true],
    ["precio", "precision", false],
    ["contrato", "contraste", false],
  ])("%s and %s", (one, two, same) => {
    expect(sameRoot(one, two)).toBe(same);
    expect(comparedAs(one) === comparedAs(two)).toBe(same);
  });

  it("counts a swap of two letters as one slip", () => {
    expect(slipsBetween("politica", "poltiica", 2)).toBe(1);
    expect(slipsBetween("politica", "poltica", 2)).toBe(1);
    expect(slipsBetween("month", "message", 2)).toBeGreaterThan(2);
  });
});
