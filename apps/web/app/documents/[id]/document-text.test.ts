import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { readDocument } from "../../../lib/proposal-text";
import { DocumentText } from "./document-text";

const render = (body: string, title = "guia.pdf") =>
  renderToStaticMarkup(
    h(DocumentText, { document: readDocument(body), title }),
  );

const ingested = [
  "---",
  "type: source-summary",
  "---",
  "",
  "# guia.pdf",
  "",
  "## Provenance",
  "",
  "- Immutable raw object SHA-256: `abc`",
  "- Stable source reference: `source:1`",
  "- Canonical source artifact ID: `2`",
  "- Extraction status: machine-generated; human review required",
  "",
  "## Machine extract",
  "",
  "<!-- akp-locator: page=1; line=1 -->",
  "Cada entrega se reintenta con una espera que se duplica en",
  "cada intento.",
  "",
  "<!-- akp-locator: page=2; line=1 -->",
  "Contacto",
  "",
  "## Uncertainty",
  "",
  "This draft preserves extracted material and provenance. It does not promote the text to a verified claim or architectural rule.",
  "",
].join("\n");

describe("DocumentText", () => {
  it("sets the text read from an original apart, page by page", () => {
    const html = render(ingested);
    expect(html.match(/class="extract-page"/g)).toHaveLength(2);
    expect(html).toContain("<p>Página 2</p>");
    expect(html).toContain("se duplica en cada intento.");
    expect(html).toMatch(
      /<details><summary>Procedencia que añadió AKP[^]*source:1[^]*<\/details>/u,
    );
    expect(html).not.toContain("Machine extract");
    expect(html).not.toContain("This draft preserves");
  });

  it("leaves a written document as it is, without repeating its title", () => {
    const html = render("# Regla\n\nEspera diez segundos.", "Regla");
    expect(html).toBe(
      '<div class="document"><p>Espera diez segundos.</p></div>',
    );
  });
});
