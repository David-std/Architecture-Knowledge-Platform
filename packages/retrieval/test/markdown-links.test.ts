import { describe, expect, it } from "vitest";
import { parseMarkdownDocumentLinks, parseWikiLinks } from "../src/index.js";

describe("parseWikiLinks", () => {
  it("normalizes aliases, headings and extensions", () => {
    expect(
      parseWikiLinks(
        "See [[20-claims/claim-one.md|claim]], [[note#section]], and ![[image]].",
      ),
    ).toEqual(["20-claims/claim-one", "note", "image"]);
  });

  it("deduplicates targets", () => {
    expect(parseWikiLinks("[[same]] then [[same|again]]")).toEqual(["same"]);
  });
});

describe("parseMarkdownDocumentLinks", () => {
  it("keeps local document targets and skips web links, anchors and images", () => {
    expect(
      parseMarkdownDocumentLinks(
        [
          "See [the decision](../adr/0007-storage.md#context) and",
          '[guide](<guides/set up.md> "Setup"), [plan](plan.pdf?page=2),',
          "[web](https://example.com/a.md), [mail](mailto:a@b.c), [top](#intro),",
          "![diagram](images/flow.png) and [encoded](notes/caf%C3%A9.md).",
        ].join("\n"),
      ),
    ).toEqual([
      "../adr/0007-storage",
      "guides/set up",
      "plan.pdf",
      "notes/café",
    ]);
  });
});
