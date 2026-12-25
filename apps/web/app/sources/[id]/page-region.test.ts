import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HighlightPassage } from "../../../lib/source-geometry";
import { HighlightList, PageRegion } from "./page-region";
import { SourceViewer } from "./source-viewer";

const passage: HighlightPassage = {
  key: "clasificacion-decision",
  label: "Evidencia del tipo decision",
  text: "Teams must record every architecture decision.",
  page: 2,
  boxes: [
    { x: 0.1, y: 0.2, width: 0.5, height: 0.03 },
    { x: 0.1, y: 0.235, width: 0.25, height: 0.03 },
  ],
};

describe("PageRegion", () => {
  it("draws each box over the page at its fraction of the page", () => {
    const html = renderToStaticMarkup(
      h(PageRegion, { imageUrl: "/api/sources/s/pages/2/image", passage }),
    );
    expect(html).toContain('src="/api/sources/s/pages/2/image"');
    expect(html).toContain('style="left:10%;top:20%;width:50%;height:3%"');
    expect(html).toContain('style="left:10%;top:23.5%;width:25%;height:3%"');
    expect(html.match(/class="source-region-box"/g)).toHaveLength(2);
  });

  it("gives the highlight a text alternative: the page and the quoted passage", () => {
    const html = renderToStaticMarkup(
      h(PageRegion, { imageUrl: "/page.png", passage }),
    );
    // The boxes are hidden from assistive technology; the caption names them.
    expect(html).toMatch(
      /<span class="source-region-box"[^>]*aria-hidden="true"/,
    );
    expect(html).toContain('alt="Página 2 del original"');
    expect(html).toContain('aria-labelledby="region-clasificacion-decision"');
    expect(html).toContain(
      '<figcaption id="region-clasificacion-decision">Resaltado en la página 2. Evidencia del tipo decision: <q>Teams must record every architecture decision.</q></figcaption>',
    );
  });
});

describe("a page that is still loading", () => {
  it("names the page and keeps its space, with the boxes marked as not ready", () => {
    const html = renderToStaticMarkup(
      h(PageRegion, { imageUrl: "/page.png", passage }),
    );
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("aspect-ratio:612 / 792");
    expect(html).toContain("Cargando la página 2…");
  });
});

describe("HighlightList", () => {
  it("lists every highlighted passage as a focusable button", () => {
    const html = renderToStaticMarkup(
      h(HighlightList, {
        passages: [passage],
        selected: "clasificacion-decision",
        onSelect: () => undefined,
      }),
    );
    expect(html).toContain(
      '<h2 id="pasajes-resaltados">Pasajes resaltados</h2>',
    );
    expect(html).toMatch(/<button type="button" aria-pressed="true">/);
    expect(html).toContain("Evidencia del tipo decision, página 2");
  });

  it("renders nothing without passages", () => {
    expect(
      renderToStaticMarkup(
        h(HighlightList, {
          passages: [],
          selected: null,
          onSelect: () => undefined,
        }),
      ),
    ).toBe("");
  });
});

describe("SourceViewer", () => {
  const fragments = [
    {
      key: "p1",
      kind: "paragraph" as const,
      text: "Page one introduces the fixture.",
      page: 1,
      label: "",
      boxes: [],
    },
  ];

  it("opens on a highlighted passage drawn over its PDF page", () => {
    const html = renderToStaticMarkup(
      h(SourceViewer, {
        sourceId: "00000000-0000-0000-0000-000000000001",
        mediaType: "application/pdf",
        title: "Contract",
        fragments,
        parts: [],
        passages: [passage],
        initialHighlight: "clasificacion-decision",
      }),
    );
    expect(html).toContain(
      'src="/api/sources/00000000-0000-0000-0000-000000000001/pages/2/image"',
    );
    expect(html).toContain("Ver el documento completo en la página 2");
    expect(html).not.toContain("<iframe");
  });

  it("keeps page navigation for a unit without geometry", () => {
    const html = renderToStaticMarkup(
      h(SourceViewer, {
        sourceId: "00000000-0000-0000-0000-000000000001",
        mediaType: "application/pdf",
        title: "Contract",
        fragments,
        parts: [],
        initialHighlight: "p1",
      }),
    );
    expect(html).toContain("<iframe");
    expect(html).not.toContain("source-region-box");
    expect(html).not.toContain("Pasajes resaltados");
  });

  it("shows what was read of a file that browsers do not draw", () => {
    const html = renderToStaticMarkup(
      h(SourceViewer, {
        sourceId: "00000000-0000-0000-0000-000000000001",
        mediaType: "application/vnd.ms-powerpoint",
        title: "Slides",
        fragments,
        parts: [
          {
            key: "slide-1",
            kind: "slide",
            name: "1",
            blocks: [
              { id: "a", kind: "paragraph", text: "Services\nWhat they are" },
              {
                id: "b",
                kind: "table",
                headers: ["Port"],
                rows: [["8080"], ["<b>9090</b>"]],
              },
            ],
          },
        ],
      }),
    );
    expect(html).toContain("Diapositiva 1");
    expect(html).toContain("<h3>Services</h3><p>What they are</p>");
    expect(html).toContain("<td>8080</td>");
    // What a file says is text, never markup of the console.
    expect(html).toContain("&lt;b&gt;9090&lt;/b&gt;");
  });
});
