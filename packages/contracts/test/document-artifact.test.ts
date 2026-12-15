import { describe, expect, it } from "vitest";
import {
  DocumentArtifact,
  renderSourceArtifactMarkdown,
  renderSourceArtifactSegments,
} from "../src/index.js";

const hash = "a".repeat(64);

describe("DocumentArtifact wire compatibility", () => {
  it("accepts the snake_case payload emitted by FastAPI/Pydantic", () => {
    const parsed = DocumentArtifact.parse({
      source_id: "fixture:structured-document",
      source_hash: hash,
      media_type: "application/pdf",
      extractor: "deterministic",
      extractor_version: "1.0",
      configuration: { backend: "local" },
      pages: [],
      blocks: [
        {
          id: "block-1",
          kind: "paragraph",
          text: "Bounded structured content",
          locator: { kind: "pdf", source_hash: hash, page: 1 },
          metadata: {},
        },
        {
          id: "list-item-1",
          kind: "list-item",
          text: "A structural list item",
          locator: { kind: "text", source_hash: hash, page: 1 },
          metadata: {},
        },
      ],
      reading_order: ["block-1", "list-item-1"],
      quality: "MACHINE_EXTRACTED",
      quality_metrics: { text_recall: 1 },
    });

    expect(parsed.blocks[0]?.locator.page).toBe(1);
    expect(parsed.blocks[1]?.kind).toBe("list-item");
    expect(parsed.reading_order).toEqual(["block-1", "list-item-1"]);
  });

  it("rejects broken locator hashes and reading-order references", () => {
    const result = DocumentArtifact.safeParse({
      source_id: "fixture:broken",
      source_hash: hash,
      media_type: "text/plain",
      extractor: "deterministic",
      extractor_version: "1.0",
      blocks: [
        {
          id: "block-1",
          kind: "paragraph",
          locator: {
            kind: "text",
            path: "fixture",
            source_hash: "b".repeat(64),
          },
        },
      ],
      reading_order: ["missing"],
    });

    expect(result.success).toBe(false);
  });

  it("rejects a mismatched hash on an artifact-level locator", () => {
    const result = DocumentArtifact.safeParse({
      source_id: "fixture:broken-root-locator",
      source_hash: hash,
      media_type: "text/plain",
      extractor: "deterministic",
      extractor_version: "1.0",
      locators: [
        {
          kind: "source",
          path: "fixture",
          source_hash: "b".repeat(64),
        },
      ],
    });

    expect(result.success).toBe(false);
  });
});

describe("page geometry on locators", () => {
  const artifact = (pageBoxes?: unknown) =>
    DocumentArtifact.parse({
      source_id: "fixture:geometry",
      source_hash: hash,
      media_type: "application/pdf",
      extractor: "deterministic-pypdf",
      extractor_version: "0.3.2",
      blocks: [
        {
          id: "h1",
          kind: "heading",
          text: "Retry policy",
          locator: { kind: "heading", page: 1 },
          metadata: { level: 1 },
        },
        {
          id: "p1",
          kind: "paragraph",
          text: "Parked deliveries add random jitter.",
          locator: {
            kind: "paragraph",
            page: 1,
            ...(pageBoxes === undefined ? {} : { page_boxes: pageBoxes }),
          },
        },
      ],
      reading_order: ["h1", "p1"],
    });

  it("accepts normalized page boxes and rejects boxes outside the page", () => {
    const box = { x: 0.1, y: 0.2, width: 0.5, height: 0.03 };
    expect(artifact([box]).blocks[1]?.locator.page_boxes).toEqual([box]);
    expect(() =>
      artifact([{ x: 0.8, y: 0.2, width: 0.5, height: 0.03 }]),
    ).toThrow();
    expect(() =>
      artifact([{ x: 0.1, y: 0.2, width: 0.5, height: 0.03, unit: "pt" }]),
    ).toThrow();
  });

  it("leaves the source Markdown, and so every citation, unchanged", () => {
    const withGeometry = artifact([
      { x: 0.1, y: 0.2, width: 0.5, height: 0.03 },
    ]);
    const markdown = renderSourceArtifactMarkdown(withGeometry);
    expect(markdown).toBe(renderSourceArtifactMarkdown(artifact()));
    const segments = renderSourceArtifactSegments(withGeometry);
    expect(segments.map((segment) => segment.item.id)).toEqual(["h1", "p1"]);
    for (const segment of segments)
      expect(markdown.slice(segment.start, segment.end)).toBe(segment.text);
  });
});
