import { describe, expect, it } from "vitest";
import { briefSearchResponse } from "../src/search-brief.js";

const hit = (overrides: Record<string, unknown> = {}) => ({
  documentId: "d1",
  unitId: "u1",
  headingPath: ["Guide", "", "Limits"],
  document: { path: "guides/limits.md", title: "Limits guide" },
  trust: "HUMAN_REVIEWED",
  lifecycle: "ACTIVE",
  excerpt: "At most 8 peers.",
  screening: { outcome: "CLEAR" },
  fusionContributions: [{ channel: "vector", rank: 1 }],
  retrievalTrace: { stages: ["a", "b"] },
  ...overrides,
});

describe("BRIEF search view", () => {
  it("keeps identity, section, trust, screening and excerpt only", () => {
    const brief = briefSearchResponse({
      retrievalOutcome: "SUPPORTED",
      degraded: false,
      warnings: ["W"],
      hits: [hit()],
      exploratoryHits: [],
    });
    expect(brief).toEqual({
      view: "BRIEF",
      retrievalOutcome: "SUPPORTED",
      degraded: false,
      warnings: ["W"],
      hits: [
        {
          documentId: "d1",
          unitId: "u1",
          title: "Limits guide",
          path: "guides/limits.md",
          section: "Guide > Limits",
          trust: "HUMAN_REVIEWED",
          lifecycle: "ACTIVE",
          screening: "CLEAR",
          excerpt: "At most 8 peers.",
        },
      ],
      exploratoryHits: [],
    });
  });

  it("gives the first results with what goes around them, and says nothing twice", () => {
    const beside = (unitId: string, text: string) => ({ unitId, text });
    const { hits } = briefSearchResponse({
      retrievalOutcome: "SUPPORTED",
      degraded: false,
      warnings: [],
      hits: [
        hit({
          around: {
            before: beside("u0", "<!-- akp-locator: page=2 -->\nPeers are."),
            after: beside("u2", "Beyond that, a relay."),
          },
        }),
        hit({
          unitId: "u2",
          excerpt: "Beyond that, a relay.",
          around: { before: beside("u1", "At most 8 peers.") },
        }),
      ],
      exploratoryHits: [],
    });
    expect(hits[0]!.before).toBe("Peers are.");
    // The one after is a result by itself, and so is the one before that.
    expect(hits[0]!.after).toBeUndefined();
    expect(hits[1]!.before).toBeUndefined();
  });

  it("keeps a flagged screening reason, hit warnings and the no-answer report", () => {
    const brief = briefSearchResponse({
      retrievalOutcome: "EXPLORATORY_ONLY",
      degraded: true,
      warnings: [],
      hits: [],
      exploratoryHits: [
        hit({
          screening: { outcome: "FLAGGED", reason: "INSTRUCTION_OVERRIDE" },
          warnings: ["STALE"],
        }),
      ],
      noAnswer: { status: "INSUFFICIENT_KNOWLEDGE" },
    });
    expect(brief.exploratoryHits[0]).toMatchObject({
      screening: "FLAGGED",
      screeningReason: "INSTRUCTION_OVERRIDE",
      warnings: ["STALE"],
    });
    expect(brief.noAnswer).toEqual({ status: "INSUFFICIENT_KNOWLEDGE" });
  });

  it("leaves ingestion locator comments out of excerpts", () => {
    const brief = briefSearchResponse({
      retrievalOutcome: "SUPPORTED",
      degraded: false,
      warnings: [],
      hits: [
        hit({
          excerpt:
            "…reuses search. <!-- akp-locator: line=52; heading=Flow --> Fanout runs at most four peers. <!-- note -->",
        }),
      ],
      exploratoryHits: [],
    });
    expect(brief.hits[0]!.excerpt).toBe(
      "…reuses search. Fanout runs at most four peers. <!-- note -->",
    );
  });

  it("fills only the requested number of results with exploratory hits", () => {
    const run = (hits: number, limit: number) =>
      briefSearchResponse(
        {
          retrievalOutcome: "SUPPORTED",
          degraded: false,
          warnings: [],
          hits: Array.from({ length: hits }, (_, i) =>
            hit({ excerpt: `Supported fact ${i}.` }),
          ),
          exploratoryHits: Array.from({ length: 3 }, (_, i) =>
            hit({ excerpt: `Exploratory fact ${i}.` }),
          ),
        },
        [],
        limit,
      );
    expect(run(3, 3).exploratoryHits).toHaveLength(0);
    expect(run(1, 3).exploratoryHits).toHaveLength(2);
    expect(run(0, 5).exploratoryHits).toHaveLength(3);
  });

  it("gives the best placed results, confirmed or not", () => {
    const ranked = (rank: number) =>
      hit({ unitId: `u${rank}`, excerpt: `Fact number ${rank}.`, rank });
    const result = briefSearchResponse(
      {
        retrievalOutcome: "SUPPORTED",
        degraded: false,
        warnings: [],
        hits: [ranked(2), ranked(4), ranked(5)],
        exploratoryHits: [ranked(1), ranked(3)],
      },
      [],
      3,
    );
    expect(result.hits.map((entry) => entry.rank)).toEqual([2]);
    expect(result.exploratoryHits.map((entry) => entry.rank)).toEqual([1, 3]);
  });

  it("gives the first twelve passages whole, five with what goes around, and cuts the rest", () => {
    const filler = "It is a long story that says little of what is asked. ";
    const passage = (rank: number) =>
      `Retries of case ${rank} are discussed. ${filler.repeat(12)}In the end the answer is ${rank}.`;
    const result = briefSearchResponse(
      {
        retrievalOutcome: "SUPPORTED",
        degraded: false,
        warnings: [],
        hits: [14, 6, 2].map((rank) =>
          hit({
            unitId: `u${rank}`,
            excerpt: passage(rank),
            rank,
            around: { before: { unitId: `b${rank}`, text: "Before it." } },
          }),
        ),
        exploratoryHits: [1, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13].map((rank) =>
          hit({ unitId: `u${rank}`, excerpt: passage(rank), rank }),
        ),
      },
      ["how many retries"],
    );
    const whole = [...result.hits, ...result.exploratoryHits]
      .filter(({ excerpt }) => excerpt.includes("In the end the answer"))
      .map(({ rank }) => rank);
    expect(whole.toSorted((one, two) => one! - two!)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    expect(
      result.hits.filter(({ before }) => before).map(({ rank }) => rank),
    ).toEqual([2]);
  });

  it("shows a passage once when a document, section and paragraph repeat it", () => {
    const text = "Deliveries are retried at most five times.";
    const result = briefSearchResponse(
      {
        retrievalOutcome: "SUPPORTED",
        degraded: false,
        warnings: [],
        hits: [
          hit({ unitId: "section", excerpt: text }),
          hit({
            unitId: "document",
            excerpt: `# Retry budget\n\n${text} Parked after.`,
          }),
          hit({ unitId: "other-doc", documentId: "d2", excerpt: text }),
        ],
        exploratoryHits: [hit({ unitId: "paragraph", excerpt: text })],
      },
      [],
    );
    expect(result.hits.map((entry) => entry.unitId)).toEqual([
      "section",
      "other-doc",
    ]);
    expect(result.exploratoryHits).toHaveLength(0);
  });
});
