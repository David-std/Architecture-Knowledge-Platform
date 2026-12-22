import { describe, expect, it } from "vitest";
import {
  TEMPLATE_ID,
  TEMPLATE_TEXT,
  TEMPLATE_TITLE,
  templateDocument,
  unfilledParts,
} from "./document-template";

describe("the starting document", () => {
  it("carries the fields the server requires", () => {
    const front = templateDocument().split("---")[1]!;
    for (const field of ["id", "type", "title", "status", "knowledge_layer"])
      expect(front).toMatch(new RegExp(`^${field}: .+$`, "mu"));
  });

  it("lists what is left to fill in, and nothing once it is replaced", () => {
    const start = templateDocument();
    expect(unfilledParts(start)).toEqual([
      "el código (id)",
      "el título",
      "el contenido",
    ]);
    const filled = start
      .replaceAll(TEMPLATE_ID, "RULE-PAGOS-001")
      .replaceAll(TEMPLATE_TITLE, "Reintentos repartidos")
      .replace(TEMPLATE_TEXT, "Cada reintento espera un poco más.");
    expect(unfilledParts(filled)).toEqual([]);
  });
});
