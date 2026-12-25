import { describe, expect, it } from "vitest";
import { fieldProblem } from "./field-problem";

const field = (over: object) =>
  fieldProblem({
    tagName: "INPUT",
    type: "text",
    min: "5",
    max: "720",
    minLength: 12,
    maxLength: 200,
    validationMessage: "original",
    validity: {},
    ...over,
  });

describe("fieldProblem", () => {
  it("says what each kind of field needs", () => {
    const valueMissing = { valueMissing: true };
    expect(field({ validity: valueMissing })).toBe("Rellena este campo.");
    expect(field({ tagName: "SELECT", validity: valueMissing })).toBe(
      "Elige una opción.",
    );
    expect(field({ validity: { rangeOverflow: true } })).toBe(
      "El máximo es 720.",
    );
    expect(field({ validity: { customError: true } })).toBe("original");
  });
});
