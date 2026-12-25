import { describe, expect, it } from "vitest";
import {
  locateOriginalSourceSpan,
  locateOriginalSourceSpanFromAnchors,
  type OriginalSourceSpan,
} from "../src/original-source-span.js";

describe("literal original custody", () => {
  it("retains exact unique UTF-16 offsets", () => {
    const raw = "Intro\nRust versions are managed by rustup.\nEnd";
    const span = locateOriginalSourceSpan(
      raw,
      "Rust versions are managed by rustup.",
    );
    expect(span?.matchingMode).toBe("EXACT");
    expect(raw.slice(span!.startUtf16, span!.endUtf16)).toBe(span!.text);
  });
  it("permits only source-identical nonwhitespace characters", () => {
    const raw = "Intro\nRust versions\n  are managed\tby rustup.\nEnd";
    const span = locateOriginalSourceSpan(
      raw,
      "Rust versions are managed by rustup.",
    );
    expect(span?.matchingMode).toBe("WHITESPACE_EQUIVALENT");
    expect(span?.text).toBe("Rust versions\n  are managed\tby rustup.");
    expect(
      locateOriginalSourceSpan(raw, "Rust versions are managed by cargo."),
    ).toBeNull();
  });
  it("rejects duplicate spans and false capitalization", () => {
    expect(
      locateOriginalSourceSpan(
        "Rust versions are managed. Rust versions are managed.",
        "Rust versions are managed.",
      ),
    ).toBeNull();
    expect(
      locateOriginalSourceSpan(
        "Rust versions are managed.",
        "rust versions are managed.",
      ),
    ).toBeNull();
  });
  it("does not split a Unicode surrogate pair", () => {
    const raw = "Testing 😀 with source assertions here.";
    expect(
      locateOriginalSourceSpan(raw, "😀 with source assertions"),
    ).toMatchObject({
      text: "😀 with source assertions",
    });
  });
  const alpha =
    "An original system stores immutable evidence for every approved revision of each source document and its provenance.";
  const beta =
    "The same original includes a second uniquely identifiable passage about citation freshness and safe answer generation.";

  it("bridges only two unique long literal anchors in their original order", () => {
    const original =
      "😀\n" +
      alpha +
      "\n\n.. note:: Important original annotation.\n\n" +
      beta +
      "\nEnd";
    const projected =
      alpha + "\n\n> A transformed rendering annotation.\n\n" + beta;
    expect(locateOriginalSourceSpan(original, projected)).toBeNull();
    const located = locateOriginalSourceSpanFromAnchors(original, projected);
    expect(located?.matchingMode).toBe("ORIGINAL_ANCHOR_BRIDGE");
    expect(located?.text).toContain(".. note:: Important original annotation.");
    expect(located?.text).not.toContain("A transformed rendering annotation.");
    expect(original.slice(located!.startUtf16, located!.endUtf16)).toBe(
      located!.text,
    );
  });

  it("rejects a single anchor, reordered anchors and repeated ambiguous anchor text", () => {
    const projected = alpha + "\n\n> Different transformed markup.\n\n" + beta;
    expect(
      locateOriginalSourceSpanFromAnchors(
        "Start " + alpha + " End.",
        projected,
      ),
    ).toBeNull();
    expect(
      locateOriginalSourceSpanFromAnchors(beta + "\n" + alpha, projected),
    ).toBeNull();
    expect(
      locateOriginalSourceSpanFromAnchors(
        alpha + "\n" + beta + "\n" + alpha,
        projected,
      ),
    ).toBeNull();
  });

  it("rejects source anchors whose original region is too distant or whose spacing is inconsistent", () => {
    const projected = alpha + "\n\n> Different transformed markup.\n\n" + beta;
    expect(
      locateOriginalSourceSpanFromAnchors(
        alpha + "Z".repeat(2400) + beta,
        projected,
      ),
    ).toBeNull();
    expect(
      locateOriginalSourceSpanFromAnchors(
        alpha + "Unexpected gap".repeat(20) + beta,
        projected,
      ),
    ).toBeNull();
  });
});
