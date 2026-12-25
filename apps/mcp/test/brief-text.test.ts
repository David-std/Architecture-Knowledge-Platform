import { describe, expect, it } from "vitest";
import { briefSearchText, isBriefSearchResponse } from "../src/brief-text.js";

const hit = (overrides: Record<string, unknown> = {}) => ({
  documentId: "d1",
  unitId: "u1",
  title: "Federation Guide",
  path: "managed/federation.md",
  section: "Federation Guide > Limits",
  trust: "HUMAN_REVIEWED",
  lifecycle: "ACTIVE",
  screening: "CLEAR",
  excerpt: "Fanout runs at most\n four peers.",
  ...overrides,
});

describe("BRIEF search text", () => {
  it("states identity, section and excerpt once and leaves defaults out", () => {
    const text = briefSearchText({
      view: "BRIEF",
      retrievalOutcome: "SUPPORTED",
      hits: [hit()],
    });
    expect(text).toBe(
      "outcome SUPPORTED\n" +
        "[hit 1] Federation Guide > Limits | managed/federation.md | doc d1 unit u1 | HUMAN_REVIEWED\n" +
        "  Fanout runs at most four peers.",
    );
  });

  it("says when to look at the original, why and how", () => {
    const text = briefSearchText({
      view: "BRIEF",
      retrievalOutcome: "SUPPORTED",
      hits: [hit({ lookAtOriginal: "PICTURE" })],
    });
    expect(text).toContain(
      "it is a picture: look at it with akp_view_source_page",
    );
  });

  it("lists the best placed first and says what was not confirmed", () => {
    const text = briefSearchText({
      view: "BRIEF",
      retrievalOutcome: "SUPPORTED",
      hits: [hit({ title: "Second", rank: 2 })],
      exploratoryHits: [hit({ title: "First", rank: 1 })],
    });
    expect(text.match(/^\[[^\]]+\] \w+/gmu)).toEqual([
      "[exploratory 1] First",
      "[hit 1] Second",
    ]);
  });

  it("states every non-default fact a hit carries", () => {
    const text = briefSearchText({
      view: "BRIEF",
      retrievalOutcome: "PARTIAL",
      degraded: true,
      warnings: ["VECTOR_UNAVAILABLE"],
      hits: [],
      exploratoryHits: [
        hit({
          lifecycle: "SUPERSEDED",
          screening: "FLAGGED",
          screeningReason: "AGENT_DIRECTIVE",
          warnings: ["STALE"],
        }),
      ],
    });
    expect(text).toContain(
      "outcome PARTIAL | degraded | warnings VECTOR_UNAVAILABLE",
    );
    expect(text).toContain(
      "| HUMAN_REVIEWED | SUPERSEDED | screening FLAGGED (AGENT_DIRECTIVE) | warnings STALE",
    );
    expect(text).toContain("[exploratory 1]");
  });

  it("recognizes only BRIEF responses", () => {
    expect(isBriefSearchResponse({ view: "BRIEF", hits: [] })).toBe(true);
    expect(isBriefSearchResponse({ hits: [] })).toBe(false);
  });

  it("states a warning every hit carries once", () => {
    const text = briefSearchText({
      view: "BRIEF",
      retrievalOutcome: "SUPPORTED",
      hits: [
        hit({ warnings: ["UNTRUSTED_RETRIEVED_CONTENT"] }),
        hit({
          unitId: "u2",
          warnings: ["UNTRUSTED_RETRIEVED_CONTENT", "STALE"],
        }),
      ],
    });
    expect(text.split("\n")[0]).toBe(
      "outcome SUPPORTED | every hit UNTRUSTED_RETRIEVED_CONTENT",
    );
    expect(text.match(/UNTRUSTED_RETRIEVED_CONTENT/g)).toHaveLength(1);
    expect(text).toContain("unit u2 | HUMAN_REVIEWED | warnings STALE");
  });

  it("states the revision an as-of search read", () => {
    const text = briefSearchText({
      view: "BRIEF",
      retrievalOutcome: "SUPPORTED",
      asOf: {
        revision: "a".repeat(40),
        committedAt: "2026-03-01T00:00:00.000Z",
      },
      hits: [hit()],
    });
    expect(text.split("\n")[0]).toBe(
      "outcome SUPPORTED | as of 2026-03-01T00:00:00.000Z (revision aaaaaaaaaaaa)",
    );
  });
});
