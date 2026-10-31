import { describe, expect, it } from "vitest";
import { locateOriginalSourceSpan } from "../src/original-source-span.js";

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
});
