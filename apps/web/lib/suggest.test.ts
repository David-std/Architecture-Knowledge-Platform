import { describe, expect, it } from "vitest";
import { suggest } from "./suggest";

const known = [
  { value: "a/guia.md", label: "Guía de colas", kind: "Regla" },
  { value: "source:1", label: "Acta escaneada", kind: "Fuente" },
];

describe("suggest", () => {
  it("finds by title, place or kind, without minding accents", () => {
    expect(suggest(known, "guia COLAS", []).map((k) => k.value)).toEqual([
      "a/guia.md",
    ]);
    expect(suggest(known, "fuente", [])).toHaveLength(1);
    expect(suggest(known, "nada", [])).toEqual([]);
  });

  it("offers everything at first, minus what is already chosen", () => {
    expect(suggest(known, "", ["source:1"]).map((k) => k.value)).toEqual([
      "a/guia.md",
    ]);
  });
});
