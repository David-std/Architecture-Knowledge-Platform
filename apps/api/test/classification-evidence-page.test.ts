import { describe, expect, it } from "vitest";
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
      markdown,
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
      markdown,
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
      withEvidencePages(
        [{ kind: "decision", score: 0.9, evidence: unpaged }],
        plain,
      )[0]!.evidence,
    ).toEqual(unpaged);
  });
});
