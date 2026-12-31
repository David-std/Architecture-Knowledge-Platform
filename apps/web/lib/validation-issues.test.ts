import { describe, expect, it } from "vitest";
import {
  issueWarnings,
  modelWorkWarnings,
  reasonWarnings,
  shortWarnings,
} from "./validation-issues";

const CODES = [
  "CONTENT_TOO_THIN",
  "FRONTMATTER_PARSE",
  "FRONTMATTER_SCHEMA",
  "TRUST_ESCALATION_FORBIDDEN",
  "UNSAFE_ACTIVE_MARKUP",
  "ACTIVE_MARKUP_MADE_INERT",
  "SOURCE_WITHOUT_TEXT",
  "SOURCE_READ_WITH_DOUBTS",
  "SOURCE_PAGES_UNREADABLE",
  "SOURCE_PAGES_READ_WITH_DOUBTS",
  "SOURCE_PAGES_WITH_MORE_THAN_TEXT",
];

describe("issueWarnings", () => {
  it("says of every known problem what happened, why it matters and what to do", () => {
    for (const warning of issueWarnings({
      issues: CODES.map((code) => ({ code, message: "In English" })),
    })) {
      expect(warning.what).not.toBe("In English");
      expect(warning.short.split(" ").length).toBeLessThanOrEqual(5);
      expect(warning.why).toBeTruthy();
      expect(warning.next).toBeTruthy();
    }
  });

  it("names the pages a warning is about", () => {
    expect(
      issueWarnings({
        issues: [{ code: "SOURCE_PAGES_UNREADABLE", pages: "37, 120-122" }],
      })[0]?.what,
    ).toContain("37, 120-122");
  });

  it("keeps the exact piece of text and its place", () => {
    expect(
      issueWarnings({
        issues: [
          {
            code: "ACTIVE_MARKUP_MADE_INERT",
            severity: "WARNING",
            path: "a.md",
            excerpt: "<script>x</script>",
          },
        ],
      })[0],
    ).toMatchObject({
      excerpt: "<script>x</script>",
      path: "a.md",
      severity: "WARNING",
    });
  });

  it("keeps the text of a problem it does not know", () => {
    const [known, bare] = issueWarnings({
      issues: [
        { code: "NEW_RULE", message: "Too new" },
        { code: "constructor" },
      ],
    });
    expect(known?.what).toBe("Too new");
    expect(bare?.what).toBe("constructor");
    expect(issueWarnings(null)).toEqual([]);
  });

  it("names each reason once where there is little room", () => {
    expect(
      shortWarnings(
        issueWarnings({
          issues: [
            { code: "UNSAFE_ACTIVE_MARKUP" },
            { code: "ACTIVE_MARKUP_MADE_INERT" },
          ],
        }),
      ),
    ).toEqual(["Código en el texto"]);
  });
});

describe("reasonWarnings", () => {
  it("puts in words what was added to the draft, and leaves the rest out", () => {
    const warnings = reasonWarnings([
      "Generative compilation did not run",
      "Proposed 7 entity relations (machine extraction); remove any that are wrong before approving.",
      "A model that saw the picture described it; compare the description with the original before approving.",
      "A model that saw the pages wrote again what pages 12, 3 say, after what was recognised; compare them with the original before approving.",
      "A model that saw the pages says what is drawn on pages 9, 2, after their words; compare it with the original before approving.",
      'Newer edition of "Guía" (guia-1), 91% shared text; approving marks that document superseded.',
    ]);
    expect(warnings.map(({ what }) => what)).toEqual([
      "Un modelo añadió 7 relaciones entre conceptos.",
      "Un modelo miró la imagen y escribió su descripción.",
      "Un modelo miró las páginas 3, 12 y escribió lo que dicen, a continuación de lo que se había leído.",
      "Un modelo miró los dibujos de las páginas 2, 9 y escribió lo que muestran, a continuación de su texto.",
      "Parece una edición más nueva de «Guía»: comparten el 91% del texto.",
    ]);
  });
});

describe("modelWorkWarnings", () => {
  const short = (compilation: object) =>
    modelWorkWarnings(compilation).map(({ short, excerpt }) => [
      short,
      excerpt,
    ]);

  it("says what nobody looked at, and what is still coming", () => {
    const pages = [
      { page: 7, found: "DOUBTFUL" },
      { page: 3, found: "UNREADABLE" },
    ];
    expect(short({ pageReading: { status: "NOT_CONFIGURED", pages } })).toEqual(
      [["Páginas sin comprobar", "Páginas: 3, 7"]],
    );
    expect(
      short({
        pageReading: {
          status: "WAITING",
          model: "assistant",
          pages: [{ ...pages[0], outcome: "RIGHT" }, pages[1]],
        },
        relationExtraction: { status: "FAILED" },
      }),
    ).toEqual([
      ["Páginas en revisión", "Páginas: 3"],
      ["Sin relaciones", null],
    ]);
    // Drawings nobody describes leave nothing in doubt.
    expect(
      short({ pageReading: { status: "NOT_CONFIGURED", pages: [] } }),
    ).toEqual([]);
    expect(
      short({
        pageReading: {
          status: "WAITING",
          pages: [{ page: 5, found: "DRAWING" }],
        },
      }),
    ).toEqual([["Dibujos por describir", "Páginas: 5"]]);
    expect(
      short({
        imageReading: { status: "WAITING" },
        pageReading: {
          status: "NONE",
          left: 40,
          pages: [{ ...pages[0], outcome: "FAILED" }],
        },
      }),
    ).toEqual([
      ["Imagen sin describir", null],
      ["Páginas sin comprobar", "Páginas: 7"],
      ["Páginas sin comprobar", null],
    ]);
  });

  it("says nothing of what was done or was not needed", () => {
    expect(short({})).toEqual([]);
    expect(
      short({
        imageReading: { status: "PROPOSED" },
        pageReading: { status: "NONE", pages: [] },
        relationExtraction: { status: "NONE" },
      }),
    ).toEqual([]);
  });
});
