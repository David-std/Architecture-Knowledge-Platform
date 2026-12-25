import { describe, expect, it } from "vitest";
import {
  inertMarkdown,
  unsafeGeneratedMarkup,
  validateGovernedTrustBoundary,
  validateMarkdownDocument,
} from "../src/index.js";

const header = `---\ntype: note\nstatus: draft\nknowledge_layer: generated\n---\n\n# Generated\n\n`;

describe("generated Markdown safety", () => {
  it.each([
    "<script>alert(1)</script>",
    '<img src="x" onerror="alert(1)">',
    "[click](javascript:alert(1))",
    '<iframe src="https://example.test"></iframe>',
  ])("rejects active markup: %s", (payload) => {
    const issues = validateMarkdownDocument(
      header + payload + " safe filler ".repeat(12),
    );
    expect(issues).toContainEqual(
      expect.objectContaining({
        code: "UNSAFE_ACTIVE_MARKUP",
        severity: "ERROR",
      }),
    );
  });

  it("allows inert Markdown", () => {
    const issues = validateMarkdownDocument(
      header +
        "Use **bounded review** with [portable evidence](https://example.test/docs). " +
        "Safe explanatory text. ".repeat(8),
    );
    expect(issues).not.toContainEqual(
      expect.objectContaining({ code: "UNSAFE_ACTIVE_MARKUP" }),
    );
  });

  it.each([
    ["trust_tier", "attested"],
    ["verification_status", "ATTESTED"],
    ["status", "attested"],
  ])("rejects governed self-attestation through %s", (field, value) => {
    const candidate =
      "---\n" +
      "type: note\n" +
      (field === "status" ? "" : "status: proposed\n") +
      "knowledge_layer: generated\n" +
      `${field}: ${value}\n` +
      "---\n\n# Generated\n\n" +
      "Substantive governed proposal content. ".repeat(8);
    const issues = validateGovernedTrustBoundary(candidate);
    expect(issues).toContainEqual(
      expect.objectContaining({
        code: "TRUST_ESCALATION_FORBIDDEN",
        severity: "ERROR",
      }),
    );
  });

  it.each([
    ["trust_tier", "machine-supported"],
    ["trust_tier", "human-reviewed"],
    ["verification_status", "reviewed"],
    ["status", "proposed"],
  ])(
    "does not reject non-attested governed trust metadata %s=%s",
    (field, value) => {
      const candidate =
        "---\n" +
        "type: note\n" +
        (field === "status" ? "" : "status: proposed\n") +
        "knowledge_layer: generated\n" +
        `${field}: ${value}\n` +
        "---\n\n# Generated\n\n" +
        "Substantive governed proposal content. ".repeat(8);
      expect(validateGovernedTrustBoundary(candidate)).toEqual([]);
    },
  );
});

describe("a document that teaches code", () => {
  it.each([
    '```html\n<script src="x"></script>\n<body onload="go()">\n```',
    "Use `<iframe>` or `javascript:go()` with care.",
    '    <form action="x">\n    </form>',
    "The only = 5 case and one=1 are plain words.",
  ])("may show it: %s", (text) => {
    expect(unsafeGeneratedMarkup(`# Lesson\n\n${text}\n`)).toBeNull();
  });

  it.each([
    "```html\nsafe\n```\n<script>alert(1)</script>",
    "`code` <img src=x onerror=alert(1)>",
    "``` not closed on the line ``` <iframe src=x>",
    "> <svg onload=alert(1)>",
  ])("may not run it: %s", (text) => {
    expect(unsafeGeneratedMarkup(`# Lesson\n\n${text}\n`)).not.toBeNull();
  });
});

describe("a document with something that could act", () => {
  it.each([
    '<html>\n<meta charset="UTF-8" />\n<body onload="go()">',
    "< script >alert(1)</script><svg/onload=alert(1)>",
    "[a](javascript:go()) and <a href='vbscript:x'>",
    "```html\n<script>shown</script>\n```\n\n<iframe src=x>",
  ])("reads the same and does nothing: %s", (text) => {
    const inert = inertMarkdown(text);
    expect(unsafeGeneratedMarkup(inert)).toBeNull();
    const shown = inert
      .replaceAll("&lt;", "<")
      .replaceAll("&#61;", "=")
      .replaceAll("&#58;", ":");
    expect(shown).toBe(text);
  });

  it("keeps its code as it was written", () => {
    expect(
      inertMarkdown("```html\n<script>shown</script>\n```\n\n<iframe>"),
    ).toContain("<script>shown</script>");
  });

  it("is not touched when there is nothing to fear", () => {
    const text = "a < b, only = 5, <https://example.test>, <div>, x: 1";
    expect(inertMarkdown(text)).toBe(text);
  });
});
