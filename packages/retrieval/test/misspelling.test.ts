import { describe, expect, it } from "vitest";
import { mistakesBetween, mostMistakes, oneMistakeAway } from "../src/index.js";

describe("what mistakes cost", () => {
  it("costs less what people do more", () => {
    const cost = (typed: string, meant: string) =>
      mistakesBetween(typed, meant, 4);
    expect(cost("politica", "politica")).toBe(0);
    // Letters swapped, doubled, silent, of the same sound and of the key beside.
    for (const [typed, meant] of [
      ["poltiica", "politica"],
      ["dommain", "domain"],
      ["ora", "hora"],
      ["servisio", "servicio"],
      ["debolucion", "devolucion"],
      ["pilitica", "politica"],
    ] as const)
      expect(cost(typed, meant), typed).toBeLessThan(1.2);
    expect(cost("poxitica", "politica")).toBeLessThanOrEqual(1);
    expect(cost("aolitica", "politica")).toBeGreaterThan(
      cost("polituca", "politica"),
    );
  });

  it("does not take two letters swapped for a wrong first letter", () => {
    expect(mistakesBetween("amny", "many", 2)).toBeLessThan(
      mistakesBetween("amny", "any", 2) + 1e-9,
    );
  });

  it("follows a word with several mistakes, and leaves one that is another", () => {
    const within = (typed: string, meant: string) =>
      mistakesBetween(typed, meant, mostMistakes(typed.length));
    expect(within("doamien", "domain")).toBeLessThan(2.8);
    expect(within("arkitektura", "arquitectura")).toBeLessThan(3);
    expect(within("month", "message")).toBe(Infinity);
    expect(within("contrato", "servicio")).toBe(Infinity);
  });

  it("gives the words one mistake away with what each costs", () => {
    const near = new Map(oneMistakeAway("politcia"));
    expect(near.get("politica")).toBeCloseTo(0.7);
    expect(near.has("politcia")).toBe(false);
  });
});
