import { describe, expect, it } from "vitest";
import {
  locateOriginalSourceSpan,
  expandOriginalSourceWindow,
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
  it("extends a verified span into adjacent ORIGINAL text without changing any byte", () => {
    const raw =
      "First section: rustup installs toolchains.\n\nRustup manages Rust versions.\n\nThe active default can be changed with rustup default.";
    const anchor = locateOriginalSourceSpan(
      raw,
      "Rustup manages Rust versions.",
    );
    expect(anchor).not.toBeNull();
    const window = expandOriginalSourceWindow(raw, anchor!, 120);
    expect(window?.matchingMode).toBe("ORIGINAL_WINDOW");
    expect(window?.text).toContain("rustup default");
    expect(window?.text).toContain("rustup installs toolchains");
    expect(raw.slice(window!.startUtf16, window!.endUtf16)).toBe(window!.text);
    expect(window!.startUtf16).toBeLessThanOrEqual(anchor!.startUtf16);
    expect(window!.endUtf16).toBeGreaterThanOrEqual(anchor!.endUtf16);
  });
  it("rejects fabricated anchors, impossible offsets, and oversized padding", () => {
    const raw = "Rustup manages Rust versions.";
    const anchor = locateOriginalSourceSpan(raw, raw)!;
    expect(
      expandOriginalSourceWindow(raw, { ...anchor, text: "fake" }),
    ).toBeNull();
    expect(expandOriginalSourceWindow(raw, anchor, 513)).toBeNull();
    expect(
      expandOriginalSourceWindow(raw, { ...anchor, startUtf16: -1 }),
    ).toBeNull();
  });
  it("does not split Unicode surrogate pairs at extension boundaries", () => {
    const raw =
      "\uD83D\uDE00" +
      "A".repeat(30) +
      "Rust versions are managed by rustup." +
      "\uD83D\uDE00";
    const anchor = locateOriginalSourceSpan(
      raw,
      "Rust versions are managed by rustup.",
    )!;
    const window = expandOriginalSourceWindow(raw, anchor, 31)!;
    expect(raw.slice(window.startUtf16, window.endUtf16)).toBe(window.text);
    expect(window.text.includes("\uFFFD")).toBe(false);
  });
});
