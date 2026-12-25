import { describe, expect, it } from "vitest";
import { renderSourceArtifactMarkdown, DocumentArtifact } from "@akp/contracts";
import { withEvidencePages } from "../src/routes/source-classification.js";

const markdown = [
  "<!-- akp-locator: page=1; line=1 -->",
  "We adopt event sourcing for orders.",
  "<!-- akp-locator: page=2; line=1 -->",
  "Rollback requires the on-call engineer.",
].join("\n");

const passage = (quote: string) => {
  const start = markdown.indexOf(quote);
  return { quote, start, end: start + quote.length };
};

describe("classification evidence pages", () => {
  it("adds the page each passage falls on", () => {
    const labels = withEvidencePages(
      [
        { kind: "decision", score: 0.9, evidence: passage("event sourcing") },
        { kind: "runbook", score: 0.8, evidence: passage("Rollback requires") },
        { kind: "rule", score: 0.4, evidence: null },
      ],
      { markdown },
    );
    expect(labels.map((label) => label.evidence?.page ?? null)).toEqual([
      1,
      2,
      null,
    ]);
  });

  it("gives no page when the offsets no longer select the quote", () => {
    const moved = { quote: "event sourcing", start: 0, end: 14 };
    const [label] = withEvidencePages(
      [{ kind: "decision", score: 0.9, evidence: moved }],
      { markdown },
    );
    expect(label!.evidence).toEqual(moved);
  });

  it("gives no page without the text or without page markers", () => {
    const evidence = passage("event sourcing");
    expect(
      withEvidencePages([{ kind: "decision", score: 0.9, evidence }], null)[0]!
        .evidence,
    ).toEqual(evidence);
    const plain = "We adopt event sourcing for orders.";
    const start = plain.indexOf("event sourcing");
    const unpaged = { quote: "event sourcing", start, end: start + 14 };
    expect(
      withEvidencePages([{ kind: "decision", score: 0.9, evidence: unpaged }], {
        markdown: plain,
      })[0]!.evidence,
    ).toEqual(unpaged);
  });

  it("adds the boxes of the unit the passage lies in, when it has geometry", () => {
    const box = { x: 0.1, y: 0.2, width: 0.5, height: 0.03 };
    const artifact = DocumentArtifact.parse({
      source_id: "source-1",
      source_hash: "a".repeat(64),
      media_type: "application/pdf",
      extractor: "deterministic-pypdf",
      extractor_version: "0.3.2",
      paragraphs: [
        {
          id: "p1",
          kind: "paragraph",
          text: "We adopt event sourcing for orders.",
          locator: { kind: "paragraph", page: 1 },
        },
        {
          id: "p2",
          kind: "paragraph",
          text: "Rollback requires the on-call engineer.",
          locator: { kind: "paragraph", page: 2, page_boxes: [box] },
        },
      ],
    });
    const rendered = renderSourceArtifactMarkdown(artifact);
    const at = (quote: string) => {
      const start = rendered.indexOf(quote);
      return { quote, start, end: start + quote.length };
    };
    const [unboxed, boxed] = withEvidencePages(
      [
        { kind: "decision", score: 0.9, evidence: at("event sourcing") },
        { kind: "runbook", score: 0.8, evidence: at("Rollback requires") },
      ],
      { markdown: rendered, documentArtifact: artifact },
    );
    expect(unboxed!.evidence).toMatchObject({ page: 1 });
    expect(unboxed!.evidence?.boxes).toBeUndefined();
    expect(boxed!.evidence).toMatchObject({ page: 2, boxes: [box] });

    // Markdown that is not the rendering of this artifact gets no boxes.
    const [stale] = withEvidencePages(
      [{ kind: "runbook", score: 0.8, evidence: at("Rollback requires") }],
      {
        markdown: rendered + "\n\nAppended later.",
        documentArtifact: artifact,
      },
    );
    expect(stale!.evidence?.page).toBe(2);
    expect(stale!.evidence?.boxes).toBeUndefined();
  });
});
