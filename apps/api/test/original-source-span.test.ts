import { describe, expect, it } from "vitest";
import {
  locateOriginalSourceSpan,
  expandOriginalSourceWindow,
  locateOriginalSourceSpanFromAnchors,
  proposeQuestionFocusedOriginalWindow,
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
    const expanded = expandOriginalSourceWindow(original, located!, 70);
    expect(expanded?.text).toContain(alpha);
    expect(expanded?.text).toContain(beta);
    expect(expanded?.text).not.toContain("A transformed rendering annotation.");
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

describe("experimental original-byte query-window proposal", () => {
  const prefix =
    "😀 Initial text: the immutable audit ledger describes document retention.\n" +
    "Routine status and lifecycle entries. ".repeat(45);
  const middle =
    "Fact: the reconciliation worker handles invoices and reconciliation reports.\n" +
    "Detailed proof for the reconciliation worker. ".repeat(8);
  const suffix =
    "Other chapters discuss immutable source storage and revisions. ".repeat(
      35,
    );
  const raw = prefix + middle + suffix;
  const anchor = locateOriginalSourceSpan(
    raw,
    "the immutable audit ledger describes document retention.",
  )!;

  it("proposes an exact original window using question words, not answer or reviewer quote", () => {
    const proposal = proposeQuestionFocusedOriginalWindow(
      raw,
      "Which worker handles invoice reconciliation?",
      [anchor],
      600,
    );
    expect(proposal?.matchingMode).toBe("ORIGINAL_QUERY_WINDOW");
    expect(proposal?.text).toContain("reconciliation worker");
    expect(proposal?.text).toContain("invoices");
    expect(raw.slice(proposal!.startUtf16, proposal!.endUtf16)).toBe(
      proposal!.text,
    );
    expect(proposal?.startUtf16).toBeGreaterThan(anchor.endUtf16);
  });

  it("is deterministic across repeated input and cannot forge original offsets", () => {
    const selected = proposeQuestionFocusedOriginalWindow(
      raw,
      "Which worker handles invoice reconciliation?",
      [anchor],
      600,
    );
    expect(
      proposeQuestionFocusedOriginalWindow(
        raw,
        "Which worker handles invoice reconciliation?",
        [anchor],
        600,
      ),
    ).toEqual(selected);
    expect(
      proposeQuestionFocusedOriginalWindow(
        raw,
        "Which worker handles invoice reconciliation?",
        [{ ...anchor, text: "forged" }],
        600,
      ),
    ).toBeNull();
  });

  it("rejects absent query evidence and uninformative stopwords", () => {
    expect(
      proposeQuestionFocusedOriginalWindow(
        raw,
        "Which hologram teleports zebras?",
        [anchor],
      ),
    ).toBeNull();
    expect(
      proposeQuestionFocusedOriginalWindow(raw, "What does this mean?", [
        anchor,
      ]),
    ).toBeNull();
  });

  it("does not select a nearly duplicate anchor as a second window", () => {
    const only =
      "The reconciliation worker handles invoices and reconciliations.";
    const full: OriginalSourceSpan = {
      text: only,
      startUtf16: 0,
      endUtf16: only.length,
      matchingMode: "EXACT",
    };
    expect(
      proposeQuestionFocusedOriginalWindow(
        only,
        "Which worker handles invoice reconciliation?",
        [full],
        600,
      ),
    ).toBeNull();
  });

  it("preserves surrogate boundaries and literal Unicode on a synthetic source", () => {
    const original =
      "😀".repeat(400) +
      " The servicio handles conciliación bancaria en registros. " +
      "🏦".repeat(400);
    const selected = proposeQuestionFocusedOriginalWindow(
      original,
      "¿Cómo maneja el servicio la conciliación bancaria?",
      [],
      512,
    );
    expect(selected).not.toBeNull();
    expect(original.slice(selected!.startUtf16, selected!.endUtf16)).toBe(
      selected!.text,
    );
    expect(selected!.text.includes("�")).toBe(false);
  });

  it("rejects an oversized input, budget and malformed original boundaries", () => {
    expect(
      proposeQuestionFocusedOriginalWindow(
        "a".repeat(2_000_001),
        "invoice reconciliation",
        [],
      ),
    ).toBeNull();
    expect(
      proposeQuestionFocusedOriginalWindow(
        raw,
        "invoice reconciliation",
        [],
        200,
      ),
    ).toBeNull();
    expect(
      proposeQuestionFocusedOriginalWindow(
        raw,
        "invoice reconciliation",
        [],
        1601,
      ),
    ).toBeNull();
    const emoji = "😀a repeated literal test";
    expect(
      proposeQuestionFocusedOriginalWindow(emoji, "repeated literal", [
        { text: "\uDE00a", startUtf16: 1, endUtf16: 3, matchingMode: "EXACT" },
      ]),
    ).toBeNull();
  });
});

describe("query-window end-of-original coverage", () => {
  it("does not skip a short exact answer that occurs only in the final stride", () => {
    const raw = "x".repeat(2048) + " invoices reconciliation";
    const selected = proposeQuestionFocusedOriginalWindow(
      raw,
      "Which invoices use reconciliation?",
      [],
      512,
    );
    expect(selected).not.toBeNull();
    expect(selected?.endUtf16).toBe(raw.length);
    expect(selected?.text).toContain("invoices reconciliation");
    expect(raw.slice(selected!.startUtf16, selected!.endUtf16)).toBe(
      selected!.text,
    );
  });
});
