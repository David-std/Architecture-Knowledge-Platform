import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  baseEmbeddingInputStrategy,
  DOCUMENT_CONTEXT_INPUT_SUFFIX,
  embeddingLocatorText,
  embeddingPassageContext,
  embeddingPassageInputHash,
  embeddingPassageText,
  TITLE_HEADING_INPUT_SUFFIX,
} from "../src/embedding-input.js";

const body =
  "| Condition | Choice |\n|---|---|\n| When power is absent | Manual inspection |";
const input = {
  title: "Sensor inspection",
  headingPath: ["Operation", "Power"],
  body,
};
const strategy = `e5-query-passage-prefix-v1${TITLE_HEADING_INPUT_SUFFIX}`;

describe("versioned embedding passage input", () => {
  it("preserves existing body-only strategies and hashes exact UTF-8 bytes", () => {
    expect(embeddingPassageText(input, "e5-query-passage-prefix-v1")).toBe(
      body,
    );
    expect(embeddingPassageInputHash(input, "e5-query-passage-prefix-v1")).toBe(
      createHash("sha256").update(body).digest("hex"),
    );
    expect(embeddingPassageText(input, "legacy-unit-v1")).toBe(body);
  });

  it("adds bounded structural scope while preserving the complete original body", () => {
    expect(embeddingPassageText(input, strategy)).toBe(
      `Document: Sensor inspection\nSection: Operation > Power\n\n${body}`,
    );
    expect(embeddingPassageText(input, strategy).endsWith(body)).toBe(true);
    expect(embeddingPassageInputHash(input, strategy)).not.toBe(
      embeddingPassageInputHash(input, "e5-query-passage-prefix-v1"),
    );
    expect(
      embeddingPassageInputHash(
        { ...input, title: "Other inspection" },
        strategy,
      ),
    ).not.toBe(embeddingPassageInputHash(input, strategy));
    expect(
      embeddingPassageInputHash(
        { ...input, headingPath: ["Calibration"] },
        strategy,
      ),
    ).not.toBe(embeddingPassageInputHash(input, strategy));
    expect(
      embeddingPassageInputHash(
        { ...input, title: "Other inspection" },
        "e5-query-passage-prefix-v1",
      ),
    ).toBe(embeddingPassageInputHash(input, "e5-query-passage-prefix-v1"));
  });

  it("caps Unicode code points without splitting surrogates and retains nearest headings", () => {
    const value = embeddingPassageText(
      {
        ...input,
        title: "🚀".repeat(200),
        headingPath: ["root", "é".repeat(400)],
      },
      strategy,
    );
    expect(value).toBe(
      `Document: ${"🚀".repeat(160)}\nSection: ${"é".repeat(320)}\n\n${body}`,
    );
  });

  describe("document-context-v1", () => {
    const documentStrategy = `e5-query-passage-prefix-v1${DOCUMENT_CONTEXT_INPUT_SUFFIX}`;
    const extracted = {
      title: "Supply agreement",
      headingPath: ["Supply agreement", "Machine extract"],
      locator: { page: 7, startUtf16: 10 },
      documentLead:
        "Supply agreement between Northwind Clinic and Example Supplies Ltd.",
      body: "The cancellation penalty is 20% of the remaining value.",
    };

    it("is a distinct versioned strategy that keeps the base model strategy", () => {
      expect(embeddingPassageContext(documentStrategy)).toBe(
        "document-context-v1",
      );
      expect(embeddingPassageContext(strategy)).toBe("title-heading-v1");
      expect(baseEmbeddingInputStrategy(documentStrategy)).toBe(
        "e5-query-passage-prefix-v1",
      );
    });

    it("carries the document lead and source place to a passage that names neither", () => {
      expect(embeddingPassageText(extracted, documentStrategy)).toBe(
        [
          "Document: Supply agreement",
          "About: Supply agreement between Northwind Clinic and Example Supplies Ltd.",
          "Location: page 7",
          "Section: Machine extract",
          "",
          extracted.body,
        ].join("\n"),
      );
    });

    it("leaves the other recipes byte-identical when lead and locator are present", () => {
      expect(
        embeddingPassageText(extracted, "e5-query-passage-prefix-v1"),
      ).toBe(extracted.body);
      expect(embeddingPassageText(extracted, strategy)).toBe(
        `Document: Supply agreement\nSection: Supply agreement > Machine extract\n\n${extracted.body}`,
      );
    });

    it("omits empty lines and fingerprints every context field", () => {
      expect(
        embeddingPassageText(
          { title: "Notes", headingPath: ["Notes"], body: "Body." },
          documentStrategy,
        ),
      ).toBe("Document: Notes\n\nBody.");
      const base = embeddingPassageInputHash(extracted, documentStrategy);
      for (const changed of [
        { ...extracted, documentLead: "Other parties." },
        { ...extracted, locator: { page: 8 } },
        { ...extracted, headingPath: ["Supply agreement", "Clause 7"] },
        { ...extracted, title: "Other agreement" },
      ])
        expect(embeddingPassageInputHash(changed, documentStrategy)).not.toBe(
          base,
        );
    });

    it("formats slide and sheet coordinates and ignores malformed locator values", () => {
      expect(embeddingLocatorText({ slide: 2 })).toBe("slide 2");
      expect(
        embeddingLocatorText({ sheet: "Rates", table: 1, row: 4, column: 2 }),
      ).toBe("sheet Rates, table 1, row 4");
      expect(
        embeddingLocatorText({
          page: 0,
          slide: 1.5,
          table: "3",
          row: -1,
          sheet: "",
        }),
      ).toBe("");
      expect(embeddingLocatorText(null)).toBe("");
      expect(embeddingLocatorText([1])).toBe("");
      expect(embeddingLocatorText({ sheet: "😀".repeat(80) })).toBe(
        `sheet ${"😀".repeat(64)}`,
      );
    });
  });
});
