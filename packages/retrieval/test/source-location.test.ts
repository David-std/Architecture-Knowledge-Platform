import { describe, expect, it } from "vitest";
import { SourceLocation } from "@akp/contracts";
import {
  parseAkpLocatorComment,
  sourceLocationAt,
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
});
