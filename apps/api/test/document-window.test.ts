import { describe, expect, it } from "vitest";
import {
  DOCUMENT_WINDOW_MAX,
  documentUnitWindow,
  lineAt,
  lineSpan,
  withoutLocatorComments,
} from "../src/document-window.js";

const body = Array.from(
  { length: 200 },
  (_, index) => `line ${index + 1} ${"x".repeat(40)}`,
).join("\n");

describe("document unit window", () => {
  it("maps 1-based inclusive lines to offsets", () => {
    const span = lineSpan("a\nbb\nccc", 2, 3)!;
    expect("a\nbb\nccc".slice(span.start, span.end)).toBe("bb\nccc");
    expect(lineSpan("a\nb", 3, 3)).toBeUndefined();
    expect(lineSpan("a\nb", 2, 1)).toBeUndefined();
    expect(lineAt("a\nbb\nccc", 5)).toBe(3);
  });

  it("contains the unit, stays within the size and ends on whole lines", () => {
    const span = lineSpan(body, 100, 101)!;
    const window = documentUnitWindow(body, span.start, span.end, 1_000);
    expect(window.text).toContain("line 100 ");
    expect(window.text).toContain("line 101 ");
    expect(window.text.length).toBeLessThanOrEqual(1_000);
    expect(window.text.startsWith("line ")).toBe(true);
    expect(window.text.endsWith("x")).toBe(true);
    expect(window.truncatedBefore && window.truncatedAfter).toBe(true);
  });

  it("gives the unused margin at the document start to the end", () => {
    const span = lineSpan(body, 1, 1)!;
    const window = documentUnitWindow(body, span.start, span.end, 1_000);
    expect(window.startUtf16).toBe(0);
    expect(window.truncatedBefore).toBe(false);
    expect(window.text.length).toBeGreaterThan(900);
  });

  it("caps a unit longer than the window and the window size", () => {
    const window = documentUnitWindow(body, 0, body.length, 50_000);
    expect(window.text.length).toBe(DOCUMENT_WINDOW_MAX);
    expect(window.truncatedAfter).toBe(true);
  });

  it("never splits a surrogate pair", () => {
    const text = "ab😀cd";
    const window = documentUnitWindow(text, 3, 4, 200);
    expect(window.text).toBe(text);
    expect(documentUnitWindow("😀".repeat(300), 1, 2, 200).startUtf16 % 2).toBe(
      0,
    );
  });

  it("drops ingestion locator comment lines only", () => {
    expect(
      withoutLocatorComments(
        "<!-- akp-locator: line=3; heading=A -->\n## A\n\ntext <!-- kept -->\n<!-- akp-locator: line=9 -->",
      ),
    ).toBe("## A\n\ntext <!-- kept -->\n");
  });
});
