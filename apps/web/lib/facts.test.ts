import { describe, expect, it } from "vitest";
import { fieldLabel, isReference, textSize } from "./facts";

describe("facts", () => {
  it("offers to copy only what someone would paste elsewhere", () => {
    for (const value of [
      "1dcd47c8-f4b6-4dee-993a-e053f5cc78d9",
      "b76579f958c79c332b34c3b64ed7ac5907d81a3c",
      "10-sources/ingested/a.md",
      "source:85d1fe14",
      "PROVIDER_TIMEOUT",
    ])
      expect(isReference(value)).toBe(true);
    for (const value of ["1", "draft", "Sin revisión", "0.3.2", "application"])
      expect(isReference(value)).toBe(false);
  });

  it("names known fields and keeps the others as written", () => {
    expect(fieldLabel("trust_tier")).toBe("Confianza");
    expect(fieldLabel("team_field")).toBe("team_field");
    expect(fieldLabel("constructor")).toBe("constructor");
  });

  it("measures text in bytes", () => {
    expect(textSize("ñ")).toBe("2 B");
    expect(textSize("a".repeat(3000))).toBe("3 KB");
  });
});
