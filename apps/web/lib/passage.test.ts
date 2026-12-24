import { describe, expect, it } from "vitest";
import { lit, readPassage, searchTerms } from "./passage";

const read = (excerpt: string, query = "", headingPath: string[] = []) =>
  readPassage(excerpt, { title: "guia.pdf", headingPath, query });

describe("a passage found", () => {
  it("keeps the lists of a slide, with the lines the page broke rejoined", () => {
    expect(
      read(
        "Handling failure\n•A client must protect\nitself from:\n–Network timeouts\n–Too many requests\n•Use a proxy",
      ).parts,
    ).toEqual([
      { kind: "text", text: "Handling failure" },
      {
        kind: "item",
        text: "A client must protect itself from:",
        depth: 0,
        mark: "",
      },
      { kind: "item", text: "Network timeouts", depth: 1, mark: "" },
      { kind: "item", text: "Too many requests", depth: 1, mark: "" },
      { kind: "item", text: "Use a proxy", depth: 0, mark: "" },
    ]);
  });

  it("puts back together a sentence that a scan gave line by line", () => {
    expect(
      read(
        "If each service runs in its own\n\nmachine, it costs more.\n\nNext.",
      ).parts,
    ).toEqual([
      {
        kind: "text",
        text: "If each service runs in its own machine, it costs more.",
      },
      { kind: "text", text: "Next." },
    ]);
  });

  it("names the cells of a row by the columns of its table", () => {
    const view = read("| R-01 | Sin respaldo | Alta |", "respaldo", [
      "guia.pdf",
      "4.4 Riesgos",
      "Table columns: ID | Riesgo | Probabilidad",
    ]);
    expect(view.columns).toEqual(["ID", "Riesgo", "Probabilidad"]);
    expect(view.parts).toEqual([
      { kind: "row", cells: ["R-01", "Sin respaldo", "Alta"] },
    ]);
    expect(view.section).toEqual(["4.4 Riesgos"]);
    // Names made up by the reader of the file are not shown.
    expect(
      read("| a | b |", "", ["Table columns: Column 1 | Column 2"]).columns,
    ).toEqual([]);
  });

  it("keeps the first row when its columns have no names of their own", () => {
    expect(
      read(
        "| Column 1 | Disponibilidad | 100 |\n| --- | --- | --- |\n|  | Seguridad | 78 |",
      ).parts,
    ).toHaveLength(1);
    expect(
      read("| Column 1 | Column 2 |\n| --- | --- |\n| a | b |").parts,
    ).toEqual([
      { kind: "row", cells: ["Column 1", "Column 2"] },
      { kind: "row", cells: ["a", "b"] },
    ]);
  });

  it("shows what matched and what is around it, and says there is more", () => {
    const lines = Array.from({ length: 20 }, (_, index) => `- punto ${index}`);
    lines[15] = "- el cortacircuitos se abre";
    const view = read(lines.join("\n"), "cuándo se abre el cortacircuitos");
    expect(view.parts.length).toBeLessThanOrEqual(7);
    expect(
      view.parts.some(
        (part) => part.kind === "item" && part.text.includes("cortacircuitos"),
      ),
    ).toBe(true);
    expect(view.before).toBe(true);
  });

  it("leaves out what ingestion writes around the text", () => {
    const view = read(
      "…- Immutable raw object SHA-256: `a`\n- Extraction status: machine-generated\n\n## Machine extract\n\nEl texto.",
      "texto",
      ["guia.pdf", "Machine extract"],
    );
    expect(view.parts).toEqual([{ kind: "text", text: "El texto." }]);
    expect(view.section).toEqual([]);
  });

  it("numbers a list as its document does", () => {
    expect(read("3. tercero\n4. cuarto").parts).toMatchObject([
      { mark: "3." },
      { mark: "4." },
    ]);
  });

  it("marks what was searched the way the engine compares it", () => {
    const terms = searchTerms("¿Cuántos despliegues usan el SDP en 2024?");
    expect(
      lit("El despliegue de 2024 usa un plan", terms)
        .filter((piece) => piece.lit)
        .map(({ text }) => text),
    ).toEqual(["despliegue", "2024"]);
  });
});
