import { describe, expect, it } from "vitest";
import { answerMargin, readablePart } from "../src/index.js";

describe("readablePart", () => {
  it("gives a short passage whole, with the name of its document", () => {
    expect(readablePart("Rules.pdf", "Pay in  30 days.", ["when"])).toBe(
      "Rules. Pay in 30 days.",
    );
  });

  it("gives the stretch of a long passage that has the question's words", () => {
    const filler = "Nothing of interest here. ".repeat(40);
    const part = readablePart(
      "Rules",
      `${filler}The deposit is returned within 14 days. ${filler}`,
      ["deposit returned"],
    );
    expect(part).toContain("The deposit is returned within 14 days.");
    expect(part.length).toBeLessThan(480);
  });

  it("looks for the words of every phrasing", () => {
    const filler = "Nada de interés por aquí. ".repeat(40);
    expect(
      readablePart("Reglas", `${filler}La fianza se devuelve en 14 días.`, [
        "deposit returned",
        "devolver la fianza",
      ]),
    ).toContain("La fianza se devuelve en 14 días.");
  });

  it("looks for them with and without accents", () => {
    const filler = "Nada de interés por aquí. ".repeat(40);
    for (const place of ["devolución", "devolucio\u0301n"])
      expect(
        readablePart("Reglas", `${filler}La ${place} tarda 14 días.`, [
          "devolucion",
        ]),
      ).toContain("tarda 14 días.");
  });
});

describe("answerMargin", () => {
  // <s> question </s> </s> passage passage </s> <pad>
  const inputIds = [0, 9, 2, 2, 7, 8, 2, 1];
  const margin = (startLogits: number[], endLogits: number[]) =>
    answerMargin({ inputIds, startLogits, endLogits, separatorTokenId: 2 });

  it("compares the best span of the passage with giving no answer", () => {
    expect(margin([1, 0, 0, 0, 5, 0, 0, 0], [2, 0, 0, 0, 0, 4, 0, 0])).toBe(6);
  });

  it("reads the models that put one separator between them", () => {
    // [CLS] question [SEP] passage passage [SEP] [PAD]
    expect(
      answerMargin({
        inputIds: [1, 9, 2, 7, 8, 2, 0],
        startLogits: [1, 99, 0, 5, 0, 0, 99],
        endLogits: [2, 99, 0, 0, 4, 0, 99],
        separatorTokenId: 2,
      }),
    ).toBe(6);
  });

  it("looks neither at the question nor at the padding", () => {
    expect(
      margin([1, 99, 0, 0, 0, 0, 99, 99], [1, 99, 0, 0, 0, 0, 99, 99]),
    ).toBe(-2);
  });
});
