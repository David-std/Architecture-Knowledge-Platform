import { describe, expect, it } from "vitest";
import { compareEditions, documentEdition } from "../src/version-family.js";

const order = (left: string, right: string) =>
  compareEditions(documentEdition(left), documentEdition(right));

describe("version families", () => {
  it("reads one family from titles and file names in several languages", () => {
    const family = documentEdition("Política de viajes (versión 2)").family;
    expect(family).toBe("politica de viajes");
    expect(documentEdition("politica-de-viajes-v1.docx").family).toBe(family);
    expect(documentEdition("Travel Policy v2.1").version).toEqual([2, 1]);
    expect(documentEdition("Política de viagens versão 3").version).toEqual([
      3,
    ]);
    expect(documentEdition("Security standard rev. 4").version).toEqual([4]);
  });

  it("orders editions by version, else by date", () => {
    expect(
      order("Política de viajes (versión 2)", "politica-de-viajes-v1.docx"),
    ).toBe(1);
    expect(order("Travel policy v2", "Travel policy v10")).toBe(-1);
    expect(order("Travel policy v2.0", "Travel policy v2")).toBe(0);
    expect(order("Price list 2025-03", "Price list 2024-11")).toBe(1);
    expect(order("Price list 2024", "Price list 2025")).toBe(-1);
  });

  it("refuses to order what it cannot compare", () => {
    // Different families.
    expect(order("Travel policy v2", "Returns policy v1")).toBeNull();
    // No shared ordering key.
    expect(order("Travel policy v2", "Travel policy 2024")).toBeNull();
    expect(order("Travel policy", "Travel policy")).toBeNull();
    // A year against a date within it.
    expect(order("Price list 2025", "Price list 2025-03")).toBeNull();
    // Families too short to be distinctive.
    expect(order("Doc v2", "Doc v1")).toBeNull();
    // Words that merely contain the letters of a marker.
    expect(documentEdition("Review 2 of the revenue plan").version).toBeNull();
  });
});
