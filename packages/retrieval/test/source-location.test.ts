import { describe, expect, it } from "vitest";
import { SourceLocation } from "@akp/contracts";
import {
  parseAkpLocatorComment,
  sourceLocationAt,
  sourcePageAt,
  sourceLocationOfSpan,
  sourcePlaceBoundaries,
  sourceLocationFromUnitLocator,
} from "../src/source-location.js";

const rendered = [
  "# Returns",
  "<!-- akp-locator: page=1; heading=Returns -->",
  "Products can be returned.",
  "<!-- akp-locator: page=3; heading=B2B -->",
  "Business orders have 14 days.",
  "<!-- akp-locator: heading=Appendix -->",
  "No coordinates here.",
].join("\n");

describe("source location", () => {
  it("parses coordinates and ignores malformed fields", () => {
    expect(
      parseAkpLocatorComment(
        "<!-- akp-locator: page=2; slide=x; sheet=Prices; row=0; column=4 -->",
      ),
    ).toEqual({ page: 2, sheet: "Prices", column: 4 });
    expect(parseAkpLocatorComment("<!-- unrelated -->")).toBeNull();
  });

  it("takes the location in effect at a passage offset", () => {
    const at = (text: string) =>
      sourceLocationAt(rendered, rendered.indexOf(text));
    expect(at("# Returns")).toBeUndefined();
    expect(at("Products")).toEqual({ page: 1 });
    expect(at("days.")).toEqual({ page: 3 });
    // A locator without coordinates does not erase the previous location.
    expect(at("No coordinates")).toEqual({ page: 3 });
  });

  it("gives a span only the coordinates all of its text shares", () => {
    const span = (from: string, to: string) =>
      sourceLocationOfSpan(
        rendered,
        rendered.indexOf(from),
        rendered.indexOf(to) + to.length,
      );
    expect(span("Products", "returned.")).toEqual({ page: 1 });
    // From the title to page 1 only: the title itself has no coordinates.
    expect(span("# Returns", "returned.")).toEqual({ page: 1 });
    // A span opening with page 3's locator is on page 3 only.
    expect(
      sourceLocationOfSpan(
        rendered,
        rendered.indexOf("<!-- akp-locator: page=3"),
        rendered.indexOf("days.") + 5,
      ),
    ).toEqual({ page: 3 });
    // Pages 1 and 3: no single page is claimed.
    expect(span("# Returns", "days.")).toBeUndefined();
    const sheet = [
      "<!-- akp-locator: sheet=Prices; row=2 -->",
      "A | 10",
      "<!-- akp-locator: sheet=Prices; row=3 -->",
      "B | 12",
    ].join("\n");
    expect(sourceLocationOfSpan(sheet, 0, sheet.length)).toEqual({
      sheet: "Prices",
    });
  });

  it("finds where a rendered document moves to another page, slide or sheet", () => {
    const body = [
      "<!-- akp-locator: page=1; line=1 -->",
      "a",
      "<!-- akp-locator: page=1; line=9 -->",
      "b",
      "<!-- akp-locator: heading=Note -->",
      "c",
      "<!-- akp-locator: page=2; line=1 -->",
      "d",
    ].join("\n");
    expect(sourcePlaceBoundaries(body)).toEqual([
      body.indexOf("<!-- akp-locator: page=2"),
    ]);
  });

  it("exposes only public coordinates of a stored unit locator", () => {
    const location = sourceLocationFromUnitLocator({
      kind: "markdown",
      startChar: 10,
      endChar: 40,
      slide: 2,
      table: 1,
      row: -1,
      sheet: "",
    });
    expect(location).toEqual({ slide: 2, table: 1 });
    expect(SourceLocation.parse(location)).toEqual(location);
    expect(sourceLocationFromUnitLocator({ kind: "markdown" })).toBeUndefined();
    expect(sourceLocationFromUnitLocator(null)).toBeUndefined();
  });

  describe("page of an offset", () => {
    const pages = [
      "<!-- akp-locator: page=1; line=1 -->",
      "First page text.",
      "<!-- akp-locator: table=1 -->",
      "A table without a page field.",
      "<!-- akp-locator: page=2; line=1 -->",
      "Second page text.",
      "<!-- akp-locator: page=4; heading=Annex -->",
      "Last page text.",
    ].join("\n");
    const at = (offset: number) => sourcePageAt(pages, offset);
    const of = (text: string) => at(pages.indexOf(text));

    it("starts on the page of a marker that opens the document", () => {
      expect(at(0)).toBeUndefined();
      expect(at(pages.indexOf("\n"))).toBe(1);
      expect(of("First page")).toBe(1);
    });

    it("takes the nearest preceding page marker between markers", () => {
      expect(of("text.\n<!-- akp-locator: table")).toBe(1);
      // A locator without a page keeps the page in effect.
      expect(of("A table")).toBe(1);
      expect(of("Second page")).toBe(2);
    });

    it("keeps the last page after the last marker", () => {
      expect(of("Last page")).toBe(4);
      expect(at(pages.length)).toBe(4);
    });

    it("has no page without page markers", () => {
      expect(sourcePageAt("Plain text with no locators.", 5)).toBeUndefined();
      expect(
        sourcePageAt(rendered, rendered.indexOf("# Returns")),
      ).toBeUndefined();
    });

    it("gives an offset inside a marker the page before it", () => {
      const marker = "<!-- akp-locator: page=2; line=1 -->";
      const start = pages.indexOf(marker);
      expect(at(start)).toBe(1);
      expect(at(start + 10)).toBe(1);
      expect(at(start + marker.length - 1)).toBe(1);
      expect(at(start + marker.length)).toBe(2);
    });
  });
});
