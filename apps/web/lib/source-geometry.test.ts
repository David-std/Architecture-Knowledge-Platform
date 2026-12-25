import { describe, expect, it } from "vitest";
import { artifactFragments } from "./ingest";
import { boxStyle, locatorHighlight, pageBoxes } from "./source-geometry";

const box = { x: 0.1, y: 0.2, width: 0.5, height: 0.03 };

describe("page geometry in the viewer", () => {
  it("keeps valid page boxes and drops malformed or off-page ones", () => {
    expect(
      pageBoxes([
        box,
        { x: 0.8, y: 0.2, width: 0.5, height: 0.03 },
        { x: 0.1, y: 0.2, width: 0, height: 0.03 },
        { x: "0.1", y: 0.2, width: 0.5, height: 0.03 },
        null,
      ]),
    ).toEqual([box]);
    expect(pageBoxes(undefined)).toEqual([]);
  });

  it("places a box in percentages of the page", () => {
    expect(boxStyle(box)).toEqual({
      left: "10%",
      top: "20%",
      width: "50%",
      height: "3%",
    });
  });

  it("highlights a locator only with a page and geometry", () => {
    expect(
      locatorHighlight("e1", "Evidencia citada", "text", {
        page: 3,
        page_boxes: [box],
      }),
    ).toEqual({
      key: "e1",
      label: "Evidencia citada",
      text: "text",
      page: 3,
      boxes: [box],
    });
    expect(locatorHighlight("e1", "x", "t", { page: 3 })).toBeNull();
    expect(locatorHighlight("e1", "x", "t", { page_boxes: [box] })).toBeNull();
  });

  it("carries a fragment's boxes only when it has a page", () => {
    const [located, unpaged] = artifactFragments({
      paragraphs: [
        {
          id: "a",
          text: "On page one",
          locator: { page: 1, page_boxes: [box] },
        },
        { id: "b", text: "Somewhere", locator: { page_boxes: [box] } },
      ],
    });
    expect(located?.boxes).toEqual([box]);
    expect(unpaged?.boxes).toEqual([]);
  });
});
