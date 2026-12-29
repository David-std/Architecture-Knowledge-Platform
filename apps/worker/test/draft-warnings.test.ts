import type { CompilationPlan } from "@akp/compiler";
import { validateMarkdownDocument } from "@akp/validation";
import { describe, expect, it } from "vitest";
import {
  lookAtOriginal,
  readsTheSame,
  sourceWarnings,
  withInertDrafts,
  withLookAtOriginal,
} from "../src/draft-warnings.js";

const plan = (body: string): CompilationPlan => ({
  sourceId: "00000000-0000-0000-0000-000000000077",
  corpusRevision: "r1",
  disposition: "NEW",
  summary: "draft",
  proposedChanges: [
    {
      path: "10-sources/lab.md",
      operation: "CREATE",
      content: `---\ntype: source-summary\ntitle: "<script>"\nstatus: draft\nknowledge_layer: source\n---\n\n# Lab\n\n${body}\n`,
      reasons: [],
      evidenceIds: [],
    },
  ],
  impactedDocumentIds: [],
  conflicts: [],
  probes: [],
});

describe("a source with something to look at", () => {
  it("goes on with its code unable to act, and says which", () => {
    const { plan: ready, madeInert } = withInertDrafts(
      plan('Write this page: <meta charset="UTF-8" /> <body onload="go()">'),
    );
    const [change] = ready.proposedChanges;
    expect(change!.content).toContain("&lt;meta charset");
    expect(
      validateMarkdownDocument(change!.content).filter(
        ({ severity }) => severity === "ERROR",
      ),
    ).toEqual([]);
    const [warning] = sourceWarnings({
      plan: ready,
      madeInert,
      extractionWarnings: [],
    });
    expect(warning).toMatchObject({
      code: "ACTIVE_MARKUP_MADE_INERT",
      severity: "WARNING",
      path: "10-sources/lab.md",
    });
    expect(warning!.excerpt).toContain("<meta charset");
  });

  it("is left alone when it has none", () => {
    const same = plan("Online = yes. ```<script>``` is shown.");
    expect(withInertDrafts(same)).toEqual({ plan: same, madeInert: [] });
  });

  it("says when there was nothing to read, or it was read with doubts", () => {
    const codes = (extractionWarnings: string[]) =>
      sourceWarnings({
        plan: plan("x"),
        madeInert: [],
        extractionWarnings,
      }).map(({ code }) => code);
    expect(codes(["OCR_NO_TEXT_DETECTED"])).toEqual(["SOURCE_WITHOUT_TEXT"]);
    expect(codes(["OCR_LOW_CONFIDENCE_WORDS_PRESENT"])).toEqual([
      "SOURCE_READ_WITH_DOUBTS",
    ]);
    expect(codes([])).toEqual([]);
  });

  it("names the pages that could not be read, or were read with doubts", () => {
    const found = sourceWarnings({
      plan: plan("x"),
      madeInert: [],
      extractionWarnings: [
        "PAGES_UNREADABLE:37,120-122",
        "PAGES_READ_WITH_DOUBTS:4",
        "PAGES_WITH_MORE_THAN_TEXT:7-9",
        "PAGES_WITHOUT_WORDS:1",
        "OCR_LOW_CONFIDENCE_WORDS_PRESENT",
      ],
    });
    expect(found.map(({ code, pages }) => [code, pages])).toEqual([
      ["SOURCE_PAGES_UNREADABLE", "37, 120-122"],
      ["SOURCE_PAGES_READ_WITH_DOUBTS", "4"],
      ["SOURCE_PAGES_WITH_MORE_THAN_TEXT", "7-9"],
    ]);
    expect(found[0]!.message).toContain("Pages 37, 120-122 have writing");
    // Only page figures are ever passed on.
    expect(
      sourceWarnings({
        plan: plan("x"),
        madeInert: [],
        extractionWarnings: ["PAGES_UNREADABLE:1 <b>x</b>"],
      }),
    ).toEqual([]);
  });

  it("carries in its record why the original has to be looked at", () => {
    const why = (mediaType: string, extractionWarnings: string[] = []) =>
      lookAtOriginal({ mediaType, extractionWarnings });
    expect(why("image/png")).toBe("PICTURE");
    expect(why("application/pdf", ["OCR_NO_TEXT_DETECTED"])).toBe("NO_TEXT");
    expect(why("application/pdf", ["OCR_LOW_CONFIDENCE_WORDS_PRESENT"])).toBe(
      "READ_WITH_DOUBTS",
    );
    expect(why("application/pdf")).toBeNull();
    const source = plan("x");
    const { content } = withLookAtOriginal(source, source.sourceId, "PICTURE")
      .proposedChanges[0]!;
    expect(content).toMatch(
      /^---\n[\s\S]*knowledge_layer: source\nlook_at_original: PICTURE\n---\n/u,
    );
    expect(withLookAtOriginal(source, source.sourceId, null)).toBe(source);
  });

  it("knows when reading an original again gave the same text", () => {
    const read = (artifact: string, text: string) =>
      plan(
        `- Canonical source artifact ID: \`${artifact}\`\n\n## Machine extract\n\n${text}`,
      );
    const first = read("a", "Puerto 7421");
    const document = first.proposedChanges[0]!.content;
    expect(
      readsTheSame(read("b", "Puerto 7421"), first.sourceId, document),
    ).toBe(true);
    expect(
      readsTheSame(read("b", "Puerto 7422"), first.sourceId, document),
    ).toBe(false);
  });
});
