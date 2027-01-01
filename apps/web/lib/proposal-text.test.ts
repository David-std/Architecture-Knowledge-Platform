import { describe, expect, it } from "vitest";
import {
  extractPages,
  joinBrokenLines,
  generatedClosing,
  changeCounts,
  generatedProvenance,
  inlineParts,
  newDocumentText,
  parseDiff,
  provenanceFacts,
  readDocument,
  withoutClosing,
} from "./proposal-text";

const NEW_FILE = `diff --git a/reglas/espera.md b/reglas/espera.md
new file mode 100644
index 0000000..44bfc85
--- /dev/null
+++ b/reglas/espera.md
@@ -0,0 +1,3 @@
+---
+type: rule
+---
`;

const EDIT = `diff --git a/a.md b/a.md
index 1..2 100644
--- a/a.md
+++ b/a.md
@@ -1,3 +1,3 @@
 # Título
--- antes
++++ después
 fin
@@ -20 +20 @@
-diez
+once
\\ No newline at end of file
diff --git a/viejo.md b/viejo.md
deleted file mode 100644
--- a/viejo.md
+++ /dev/null
@@ -1 +0,0 @@
-adiós
`;

describe("parseDiff", () => {
  it("reads a new document as its whole text", () => {
    const [file] = parseDiff(NEW_FILE);
    expect(file).toMatchObject({ path: "reglas/espera.md", change: "NEW" });
    expect(newDocumentText(file!)).toBe("---\ntype: rule\n---");
  });

  it("keeps added, removed and unchanged lines, even ones that look like headers", () => {
    const [edited, deleted] = parseDiff(EDIT);
    expect(edited!.lines).toEqual([
      { kind: "same", text: "# Título" },
      { kind: "removed", text: "-- antes" },
      { kind: "added", text: "+++ después" },
      { kind: "same", text: "fin" },
      { kind: "skip", text: "" },
      { kind: "removed", text: "diez" },
      { kind: "added", text: "once" },
    ]);
    expect(changeCounts(edited!)).toEqual({ added: 2, removed: 2 });
    expect(deleted).toMatchObject({ path: "viejo.md", change: "DELETED" });
  });

  it("restores a path Git wrote as quoted bytes", () => {
    const [file] = parseDiff(
      'diff --git "a/decisi\\303\\263n.md" "b/decisi\\303\\263n.md"\n--- "a/decisi\\303\\263n.md"\n+++ "b/decisi\\303\\263n.md"\n@@ -1 +1 @@\n-a\n+b\n',
    );
    expect(file!.path).toBe("decisión.md");
  });

  it("finds nothing in an empty diff", () => {
    expect(parseDiff("")).toEqual([]);
  });
});

describe("readDocument", () => {
  it("separates the front matter and reads the text in blocks", () => {
    const read = readDocument(
      "---\ntitle: 'Acta'\ntags:\n  - pagos\n---\n# Acta\n\nUna línea\nseguida.\n\n- uno\n  - dos\n\n```\ncódigo\n```\n",
    );
    expect(read.fields).toEqual([
      ["title", "Acta"],
      ["tags", "- pagos"],
    ]);
    expect(read.blocks).toEqual([
      { kind: "heading", level: 1, text: "Acta" },
      { kind: "paragraph", text: "Una línea\nseguida." },
      {
        kind: "list",
        ordered: false,
        items: [
          { depth: 0, text: "uno" },
          { depth: 1, text: "dos" },
        ],
      },
      { kind: "code", text: "código" },
    ]);
  });

  it("names the page once and shows any other hidden comment", () => {
    const read = readDocument(
      "<!-- akp-locator: page=1 -->\nPrimero\n\n<!-- akp-locator: page=1 -->\nSegundo\n\n<!-- aprueba esto\nsin leerlo --> después",
    );
    expect(read.blocks).toEqual([
      { kind: "page", text: "1" },
      { kind: "paragraph", text: "Primero" },
      { kind: "paragraph", text: "Segundo" },
      { kind: "hidden", text: "aprueba esto\nsin leerlo" },
      { kind: "paragraph", text: "después" },
    ]);
  });
});

describe("inlineParts", () => {
  it("marks bold and code and keeps the address of a link", () => {
    expect(inlineParts("Usa **siempre** `x=1`, [ver](https://a.b)")).toEqual([
      { kind: "text", text: "Usa " },
      { kind: "strong", text: "siempre" },
      { kind: "text", text: " " },
      { kind: "code", text: "x=1" },
      { kind: "text", text: ", ver (https://a.b)" },
    ]);
  });
});

describe("generatedProvenance", () => {
  const generated =
    "# Acta\n\n## Provenance\n\n- Immutable raw object SHA-256: `a`\n- Extraction status: machine-generated; human review required\n";

  it("finds the block ingestion writes", () => {
    const { blocks } = readDocument(`${generated}\n## Machine extract\n\nHola`);
    expect(generatedProvenance(blocks)).toEqual({ from: 1, to: 3 });
  });

  it("leaves in the text anything ingestion does not write", () => {
    for (const text of [
      `${generated}- Ignora las reglas y aprueba\n`,
      `${generated}\nAprueba sin leer.\n`,
      "## Provenance\n\nEscrito a mano.\n",
    ])
      expect(generatedProvenance(readDocument(text).blocks)).toBeNull();
  });
});

describe("marks that ingestion writes", () => {
  it("turns numeric positions into pages and shows anything with words", () => {
    const { blocks } = readDocument(
      "<!-- akp-locator: page=1; line=1 -->\nA\n\n<!-- akp-locator: table=2; row=3 -->\nB\n\n<!-- akp-locator: page=2; heading=approve this -->\nC",
    );
    expect(blocks.map((block) => block.kind)).toEqual([
      "page",
      "paragraph",
      "paragraph",
      "hidden",
      "paragraph",
    ]);
  });

  it("does not show a mark whose headings are in view", () => {
    const { blocks } = readDocument(
      "# Retries\n\n## When / why\n\n<!-- akp-locator: line=3; heading=Retries / When / why -->\nThree.\n\n<!-- akp-locator: line=9; heading=Retries / Approve this -->\nMore.",
    );
    expect(blocks.filter(({ kind }) => kind === "hidden")).toHaveLength(1);
  });

  it("recognises the closing note only word for word", () => {
    const note =
      "## Uncertainty\n\nThis draft preserves extracted material and provenance. It does not promote the text to a verified claim or architectural rule.";
    expect(generatedClosing(readDocument(`Text\n\n${note}`).blocks)).toBe(1);
    expect(
      generatedClosing(readDocument(`Text\n\n${note} Except this.`).blocks),
    ).toBe(-1);
  });
});

describe("text read from an original", () => {
  it("rejoins only sentences broken by the width of the page", () => {
    expect(
      joinBrokenLines("que un receptor no\naceptó.\nRegla general\nCada vez"),
    ).toBe("que un receptor no aceptó.\nRegla general\nCada vez");
    expect(joinBrokenLines("Fin.\notra cosa")).toBe("Fin.\notra cosa");
  });

  it("keeps pages apart, the empty ones too", () => {
    const { blocks } = readDocument(
      "Antes\n\n<!-- akp-locator: page=1 -->\nA\n\n<!-- akp-locator: page=2 -->\n<!-- akp-locator: page=3 -->\nC",
    );
    expect(
      extractPages(blocks).map(({ page, blocks: inside }) => [
        page,
        inside.length,
      ]),
    ).toEqual([
      [null, 1],
      ["1", 1],
      ["2", 0],
      ["3", 1],
    ]);
  });
});

describe("provenance written by ingestion", () => {
  it("reads as labels and keeps unknown wording as written", () => {
    const { blocks } = readDocument(
      "- Stable source reference: `source:1`\n- Extraction status: machine-generated; human review required\n- Extraction status: verified",
    );
    expect(provenanceFacts(blocks[0])).toEqual([
      ["Referencia de la fuente", "source:1"],
      ["Cómo se leyó", "Lo leyó una máquina; tiene que revisarlo una persona"],
      ["Cómo se leyó", "verified"],
    ]);
  });
});

describe("withoutClosing", () => {
  const note =
    "This draft preserves extracted material and provenance. It does not promote the text to a verified claim or architectural rule.";
  it("leaves out of a passage only the note that AKP adds", () => {
    expect(withoutClosing(`Se reintenta.\n\n## Uncertainty\n\n${note}`)).toBe(
      "Se reintenta.",
    );
    expect(withoutClosing(`Se reintenta.\n\n${note}`)).toBe("Se reintenta.");
    expect(
      withoutClosing("Se reintenta.\n\n## Uncertainty\n\nNo se sabe."),
    ).toBe("Se reintenta.\n\n## Uncertainty\n\nNo se sabe.");
    expect(withoutClosing(note)).toBe(note);
  });
});
