import { describe, expect, it } from "vitest";
import {
  composeDocument,
  documentParts,
  documentPath,
  slug,
  templateDocument,
} from "./document-template";

const parts = {
  title: 'Avisar a "Soporte": cuándo',
  kind: "decision",
  body: "Primer párrafo.\n\n## Detalle\n\nMás texto.\n",
  basis: "Incidente de abril",
} as const;

describe("a document written with the form", () => {
  it("carries the fields the server requires, with the title quoted", () => {
    const front = composeDocument(parts).split("---")[1]!;
    for (const field of ["id", "type", "title", "status", "knowledge_layer"])
      expect(front).toMatch(new RegExp(`^${field}: .+$`, "mu"));
    expect(front).toContain('title: "Avisar a \\"Soporte\\": cuándo"');
    expect(documentPath(parts)).toBe(
      "20-knowledge/decisions/avisar-a-soporte-cuando.md",
    );
  });

  it("reads back exactly what it wrote, blank spaces included", () => {
    for (const each of [
      parts,
      { ...parts, basis: "" },
      { ...parts, title: "", body: " " },
    ])
      expect(documentParts(composeDocument(each))).toEqual(each);
    expect(documentParts(templateDocument())?.kind).toBe("rule");
  });

  it("leaves any other Markdown to the Markdown editor", () => {
    expect(documentParts("# Solo texto")).toBeNull();
    expect(
      documentParts(composeDocument(parts).replace("status: ACTIVE", "x: 1")),
    ).toBeNull();
    // A line break in the title would open the way to more fields.
    expect(
      documentParts(composeDocument({ ...parts, title: "a\nb" })),
    ).toBeNull();
  });

  it("makes short, plain names", () => {
    expect(slug("  ¡Año nuevo, cola nueva!  ")).toBe("ano-nuevo-cola-nueva");
    expect(slug("x".repeat(90))).toHaveLength(60);
  });
});
