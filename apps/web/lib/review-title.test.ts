import { describe, expect, it } from "vitest";
import { describeReview } from "./review-title";

const uploaded = (content: string) => ({
  impact_manifest: {
    sourceId: "s",
    summary: "Create a provenance-preserving machine draft; nothing else.",
    proposedChanges: [{ path: "10/a.md", operation: "CREATE", content }],
  },
});

describe("describeReview", () => {
  it("names an uploaded document by its own title", () => {
    expect(
      describeReview(uploaded("---\nid: X\ntitle: 'it''s here.pdf'\n---\nbody"))
        .title,
    ).toBe("Incorporar «it's here.pdf»");
  });

  it("does not invent a title that the document lacks", () => {
    expect(describeReview(uploaded("title: outside")).title).toBe(
      "Incorporar un documento subido",
    );
    expect(describeReview({}).title).toBe("Propuesta sin título");
  });

  it("keeps the author's summary and reason", () => {
    expect(
      describeReview({
        impact_manifest: {
          summary: "Spread retries",
          proposedChanges: [
            { path: "r.md", operation: "UPDATE", reasons: ["They collide."] },
          ],
        },
      }),
    ).toEqual({
      title: "Spread retries",
      kind: "Cambio en conocimiento",
      reason: "They collide.",
      paths: ["r.md"],
    });
  });
});
