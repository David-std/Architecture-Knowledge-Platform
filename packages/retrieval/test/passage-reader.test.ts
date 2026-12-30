import { describe, expect, it, vi } from "vitest";
import { answerMargin, PassageReadings, readablePart } from "../src/index.js";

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
    for (const place of ["póliza", "po\u0301liza"])
      expect(
        readablePart("Reglas", `${filler}La ${place} tarda 14 días.`, [
          "poliza",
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

describe("PassageReadings", () => {
  it("reads each passage once for a question, also when two ask at a time", async () => {
    const readNew = vi.fn(async (_question: string, given: readonly string[]) =>
      given.map((passage) => passage.length),
    );
    const readings = new PassageReadings(readNew);
    const [one, two] = await Promise.all([
      readings.read("who", ["a", "bb", "a"]),
      readings.read("who", ["bb", "ccc"]),
    ]);
    expect(one).toEqual([1, 2, 1]);
    expect(two).toEqual([2, 3]);
    expect(await readings.read("who", ["ccc", "a"])).toEqual([3, 1]);
    expect(readNew.mock.calls).toEqual([
      ["who", ["a", "bb"]],
      ["who", ["ccc"]],
    ]);
    // Another question is another reading.
    await readings.read("when", ["a"]);
    expect(readNew).toHaveBeenCalledTimes(3);
  });

  it("asks again for what could not be read", async () => {
    const readNew = vi
      .fn<(question: string, given: readonly string[]) => Promise<number[]>>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValueOnce([7]);
    const readings = new PassageReadings(readNew);
    await expect(readings.read("who", ["a"])).rejects.toThrow("busy");
    expect(await readings.read("who", ["a"])).toEqual([7]);
  });
});
