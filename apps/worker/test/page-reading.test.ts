import { parseKnowledgeUnits } from "@akp/retrieval";
import { describe, expect, it } from "vitest";
import {
  mostPagesRead,
  pagesToRead,
  withPageRead,
  withPagesToLookAt,
} from "../src/page-reading.js";

const draft = `---
id: SRC-1
title: Manual
---

# Manual

## Machine extract

<!-- akp-locator: page=1 -->
First page.

<!-- akp-locator: page=2; line=4 -->
Sec0nd p4ge.

<!-- akp-locator: page=3 -->
Third page.

## Extraction uncertainty

Machine draft.
`;
const right = { textIsRight: true, text: "", lookAtPage: false };

const page = (number: number, status: string) =>
  ({ page: number, metadata: { status } }) as never;
const block = (number: number, text: string) =>
  ({ locator: { page: number }, text }) as never;

describe("the pages that are looked at again", () => {
  it("take in those with something drawn, after the ones not read well", () => {
    const pages = pagesToRead(
      {
        pages: [page(1, "READ"), page(2, "DOUBTFUL"), page(3, "READ")],
        blocks: [block(3, "The flow of an order.")],
      },
      [2, 3],
    );
    expect(pages).toEqual([
      { page: 2, found: "DOUBTFUL", text: "" },
      { page: 3, found: "DRAWING", text: "The flow of an order." },
    ]);
    // Its words are right: nobody has to look at the page for them.
    expect(withPagesToLookAt(draft, pages)).toContain(
      'look_at_pages: {"READ_WITH_DOUBTS":[2]}',
    );
  });

  it("are those that were not read well, the worst first", () => {
    const pages = pagesToRead({
      pages: [
        page(1, "READ"),
        page(2, "DOUBTFUL"),
        page(3, "PICTURE"),
        page(4, "UNREADABLE"),
        page(5, "BLANK"),
        page(6, "PARTIAL"),
      ],
      blocks: [
        block(1, "Right."),
        block(2, "Sec0nd"),
        block(2, "p4ge."),
        block(4, "Writing that could not be read."),
      ],
    });
    expect(pages).toEqual([
      { page: 4, found: "UNREADABLE", text: "" },
      { page: 2, found: "DOUBTFUL", text: "Sec0nd\n\np4ge." },
      { page: 6, found: "PARTIAL", text: "" },
      { page: 3, found: "PICTURE", text: "" },
    ]);
  });

  it("are none when a model described them while they were read", () => {
    expect(
      pagesToRead({
        pages: [page(1, "PICTURE")],
        blocks: [],
        configuration: { visual_captioning: true },
      }),
    ).toEqual([]);
  });

  it("have a limit that can be changed and turned off", () => {
    expect(mostPagesRead({})).toBe(60);
    expect(mostPagesRead({ AKP_PAGE_READINGS_MAX: "0" })).toBe(0);
    expect(mostPagesRead({ AKP_PAGE_READINGS_MAX: "many" })).toBe(60);
  });
});

describe("what a model reads of a page", () => {
  it("goes after what was recognised of it, and before the next page", () => {
    const content = withPageRead(draft, 2, {
      textIsRight: false,
      text: "# Second page.\n<!-- akp-locator: page=99 -->\n<script>x</script>",
      lookAtPage: true,
      why: "The arrows\ncross.",
    });
    const at = (text: string) => content.indexOf(text);
    expect(at("Sec0nd p4ge.")).toBeGreaterThan(0);
    expect(at("as a model that saw it reads it")).toBeGreaterThan(
      at("Sec0nd p4ge."),
    );
    expect(at("Second page.")).toBeLessThan(at("Third page."));
    expect(content).toContain(
      "<!-- akp-locator: page=2 -->\n**Page 2, as a model that saw it reads it:**",
    );
    expect(content).toContain("**Look at page 2 itself:** The arrows cross.");
    // What it writes is neither a place in the original, a section nor code.
    expect(content).not.toContain("page=99");
    expect(content).not.toMatch(/^# Second/mu);
    expect(content).not.toContain("<script>");
    // The recognised text stays letter by letter, and once is enough.
    expect(withPageRead(content, 2, { text: "Again." })).toBe(content);
  });

  it("says of every part of it which page it is", () => {
    const content = withPageRead(draft, 2, {
      text: "One.\n\n```\na\n\nb\n```\n\n| x |\n| --- |\n| 1 |",
      lookAtPage: true,
    });
    const units = parseKnowledgeUnits("Manual", content);
    for (const part of ["One.", "a\n\nb", "| 1 |", "Look at page 2 itself"]) {
      const of = units.filter(
        ({ body, unitType }) =>
          body.includes(part) && !["DOCUMENT", "SECTION"].includes(unitType),
      );
      expect(of.length, part).toBeGreaterThan(0);
      for (const { locator } of of) expect(locator.page, part).toBe(2);
    }
  });

  it("goes at the end of the extract for the last page", () => {
    const content = withPageRead(draft, 3, { text: "Third, corrected." });
    expect(content.indexOf("Third, corrected.")).toBeLessThan(
      content.indexOf("## Extraction uncertainty"),
    );
    expect(content.indexOf("Third, corrected.")).toBeGreaterThan(
      content.indexOf("Third page."),
    );
  });

  it("adds nothing when the text is right", () => {
    expect(withPageRead(draft, 2, right)).toBe(draft);
  });
});

describe("the pages to look at, in the record of the draft", () => {
  const pages = [
    { page: 9, found: "PICTURE" },
    { page: 2, found: "DOUBTFUL" },
    { page: 4, found: "UNREADABLE" },
  ] as const;

  it("say why until somebody saw them", () => {
    const content = withPagesToLookAt(draft, pages);
    expect(content).toContain(
      'title: Manual\nlook_at_pages: {"PICTURE":[9],"READ_WITH_DOUBTS":[2],"NO_TEXT":[4]}\n---\n',
    );
    const seen = withPagesToLookAt(content, [
      { ...pages[0], outcome: "RIGHT", look: true },
      { ...pages[1], outcome: "CORRECTED" },
      { ...pages[2], outcome: "FAILED" },
    ]);
    expect(seen).toContain(
      'look_at_pages: {"PICTURE":[9],"NO_TEXT":[4]}\n---\n',
    );
    expect(
      withPagesToLookAt(
        seen,
        pages.map((each) => ({ ...each, outcome: "RIGHT" as const })),
      ),
    ).toBe(draft);
  });
});
