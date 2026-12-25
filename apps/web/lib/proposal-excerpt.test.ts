import { describe, expect, it } from "vitest";
import { proposalExcerpt } from "./proposal-excerpt";

const added = (text: string) =>
  [
    "diff --git a/n.md b/n.md",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/n.md",
    "@@ -0,0 +1 @@",
    ...text.split("\n").map((line) => `+${line}`),
  ].join("\n");

describe("proposalExcerpt", () => {
  it("shows only the document's own words of an ingested file", () => {
    const excerpt = proposalExcerpt(
      added(
        "---\ntitle: a\n---\n# a.pdf\n\n## Provenance\n\n- SHA\n\n## Machine extract\n\nReal text.\n\n## Uncertainty\n\nStanding note.",
      ),
    );
    expect(excerpt).toEqual({
      blocks: [{ kind: "paragraph", text: "Real text." }],
      more: false,
    });
  });

  it("keeps a document's own section with the same closing name", () => {
    const excerpt = proposalExcerpt(
      added("# Rule\n\nBody.\n\n## Uncertainty\n\nWritten by a person."),
    );
    expect(excerpt?.blocks).toHaveLength(3);
  });

  it("says when there is more and leaves edits to the diff", () => {
    expect(proposalExcerpt(added("One.\n\nTwo."), 1)?.more).toBe(true);
    expect(
      proposalExcerpt(
        "diff --git a/n.md b/n.md\n--- a/n.md\n+++ b/n.md\n@@ -1 +1 @@\n-a\n+b",
      ),
    ).toBeNull();
  });
});
