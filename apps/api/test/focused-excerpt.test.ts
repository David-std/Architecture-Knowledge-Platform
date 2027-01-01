import { describe, expect, it } from "vitest";
import { focusedExcerpt } from "../src/focused-excerpt.js";

const filler = (label: string) =>
  `${label} describes unrelated operational background in some detail.`;
const long = [
  filler("One"),
  filler("Two"),
  filler("Three"),
  "Fanout runs local search plus at most four explicit peer requests.",
  filler("Four"),
  filler("Five"),
  filler("Six"),
  filler("Seven"),
].join(" ");

describe("focused excerpt", () => {
  it("keeps short excerpts whole", () => {
    expect(focusedExcerpt("Short text.", ["anything"])).toBe("Short text.");
  });

  it("centres on the sentence sharing the most query terms", () => {
    const excerpt = focusedExcerpt(
      long,
      ["How many peers can fanout query?"],
      160,
    );
    expect(excerpt).toContain("at most four explicit peer requests");
    expect(excerpt.length).toBeLessThanOrEqual(164);
    expect(excerpt.startsWith("… ")).toBe(true);
    expect(excerpt.endsWith(" …")).toBe(true);
  });

  it("uses a translated variant when the question is in another language", () => {
    const excerpt = focusedExcerpt(
      long,
      ["¿Cuántos pares consulta como máximo?", "maximum peers fanout"],
      160,
    );
    expect(excerpt).toContain("four explicit peer requests");
  });

  it("keeps the start when no term is shared", () => {
    const excerpt = focusedExcerpt(long, ["zzzz qqqq"], 120);
    expect(excerpt.startsWith("One describes")).toBe(true);
    expect(excerpt.endsWith(" …")).toBe(true);
  });

  it("finds a word written without its accent or in another form", () => {
    const text = `${"Nothing to see in this one. ".repeat(8)}Las pólizas vencen en enero. ${"Nor in this other one. ".repeat(8)}`;
    expect(focusedExcerpt(text, ["cuando vence la poliza"], 120)).toContain(
      "Las pólizas vencen en enero.",
    );
  });
});
