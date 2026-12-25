import { describe, expect, it } from "vitest";
import { markdownDocumentTitle } from "../src/chunking.js";

describe("markdownDocumentTitle", () => {
  it("prefers the frontmatter title, then the first heading, then the file name", () => {
    expect(
      markdownDocumentTitle(" Declared ", "# Heading\n\nText.", "notes/a.md"),
    ).toBe("Declared");
    expect(
      markdownDocumentTitle(undefined, "Intro.\n\n## Retry budget\n", "x.md"),
    ).toBe("Retry budget");
    expect(
      markdownDocumentTitle(42, "No heading.", "notes/retry-budget.md"),
    ).toBe("Retry Budget");
  });
});
