import { describe, expect, it } from "vitest";
import {
  EntityMentionMatcher,
  entityKey,
  entityMatchKeys,
  linkQueryEntities,
  mentionableEntityKey,
  parseEntityDefinitionLine,
  parseEntityRelationLine,
  passageContainsQuote,
  passageEntitySeeds,
  projectEntityGraph,
  rankEntityGraphPassages,
} from "../src/entity-graph.js";

describe("entity names", () => {
  it("normalizes by NFC, case folding and Unicode letter/number tokens", () => {
    expect(entityKey("Café  Ñandú, Ltd.")).toBe(entityKey("café ñandú ltd"));
    expect(entityKey("Ωmega-7 Plan")).toBe("ωmega 7 plan");
    expect(entityMatchKeys(["Distributed Ledger"])).toEqual([
      "distr",
      "distributed",
      "ledge",
      "ledger",
    ]);
  });

  it("never matches bare numbers or very long names in text", () => {
    expect(mentionableEntityKey(entityKey("20%"))).toBe(false);
    expect(mentionableEntityKey(entityKey("x"))).toBe(false);
    expect(mentionableEntityKey(entityKey("a b c d e f g h i"))).toBe(false);
    expect(mentionableEntityKey(entityKey("Q3 plan"))).toBe(true);
  });

  it("parses relation and definition lines and rejects malformed ones", () => {
    expect(parseEntityRelationLine("Alpha | Is_A | Beta")).toEqual({
      subject: "Alpha",
      relation: "is_a",
      object: "Beta",
    });
    expect(parseEntityRelationLine("Alpha | uses")).toBeNull();
    expect(parseEntityRelationLine("Alpha | uses | alpha")).toBeNull();
    expect(parseEntityRelationLine("A | b | c | d")).toBeNull();
    expect(parseEntityDefinitionLine("Beta | Beta is a | quoted line")).toEqual(
      { term: "Beta", quote: "Beta is a | quoted line" },
    );
    expect(parseEntityDefinitionLine("no separator")).toBeNull();
  });
});

describe("entity graph projection", () => {
  const graph = projectEntityGraph([
    {
      id: "doc-b",
      revision: "r1",
      title: "Gamma Method",
      externalId: "CON-GM",
      aliases: ["GM approach"],
      relations: [
        "Gamma Method | depends_on | Delta Store",
        "gamma method | depends_on | delta store",
      ],
      concepts: ["Gamma Method", "Unrelated Idea"],
      definitions: [
        "Gamma Method | The Gamma Method orders work by cost.",
        "Nobody | ignored because no relation names it",
      ],
    },
    {
      id: "doc-a",
      revision: "r1",
      title: "Store notes",
      relations: ["Delta Store | part_of | Epsilon Platform", "bad line"],
    },
  ]);

  it("merges surface forms, marks concepts and keeps grounded definitions", () => {
    const byKey = new Map(graph.entities.map((e) => [e.key, e]));
    expect([...byKey.keys()]).toEqual([
      "delta store",
      "epsilon platform",
      "gamma method",
    ]);
    const gamma = byKey.get("gamma method")!;
    expect(gamma.kind).toBe("CONCEPT");
    expect(byKey.get("delta store")!.kind).toBe("ENTITY");
    expect(gamma.aliases).toEqual(["gamma method", "CON-GM", "GM approach"]);
    expect(gamma.definitions).toEqual([
      {
        quote: "The Gamma Method orders work by cost.",
        documentId: "doc-b",
      },
    ]);
    expect(graph.facts).toHaveLength(2);
    expect(byKey.get("delta store")!.factCount).toBe(2);
  });

  it("matches whole token sequences, aliases included", () => {
    const matcher = new EntityMentionMatcher(graph.entities);
    expect(
      [
        ...matcher.match("The GM approach relies on a delta-store cache."),
      ].sort(),
    ).toEqual(["delta store", "gamma method"]);
    expect([...matcher.match("Deltas stored elsewhere")]).toEqual([]);
  });

  it("locates a definition quote up to case and whitespace only", () => {
    expect(
      passageContainsQuote(
        "Intro. The  gamma method orders work\nby cost. More.",
        "The Gamma Method orders work by cost.",
      ),
    ).toBe(true);
    expect(
      passageContainsQuote(
        "The Gamma Method orders tasks by cost.",
        "The Gamma Method orders work by cost.",
      ),
    ).toBe(false);
  });
});

describe("query entity linking", () => {
  const candidates = [
    { entityId: "e1", scopeId: "v", names: ["Delta Store"], mentionCount: 2 },
    { entityId: "e2", scopeId: "v", names: ["Store"], mentionCount: 400 },
    {
      entityId: "e3",
      scopeId: "v",
      names: ["Epsilon Platform Team"],
      mentionCount: 1,
    },
    { entityId: "e4", scopeId: "v", names: ["Distributed"], mentionCount: 3 },
  ];

  it("links by name coverage and prefers specific entities", () => {
    const linked = linkQueryEntities(
      "Where does the delta store keep the distribution data?",
      candidates,
    );
    expect(linked.map((entity) => entity.entityId)).toEqual(["e1", "e4", "e2"]);
    expect(linked[1]!.coverage).toBe(0.75);
    expect(linked[0]!.weight).toBeGreaterThan(linked[2]!.weight);
  });

  it("does not link a partially named multi-token entity", () => {
    expect(
      linkQueryEntities("epsilon releases", candidates).map((e) => e.entityId),
    ).toEqual([]);
  });

  it("validates its policy", () => {
    expect(() =>
      linkQueryEntities("q", candidates, { minimumCoverage: 0 }),
    ).toThrow();
    expect(() =>
      linkQueryEntities("q", candidates, { maxSeedEntities: 0 }),
    ).toThrow();
  });
});

describe("entity graph passage ranking", () => {
  const facts = [
    { subjectEntityId: "a", objectEntityId: "b", scopeId: "v1" },
    { subjectEntityId: "b", objectEntityId: "c", scopeId: "v1" },
  ];
  const mentions = [
    { entityId: "a", unitId: "u-a", documentId: "d1", scopeId: "v1" },
    { entityId: "b", unitId: "u-b", documentId: "d2", scopeId: "v1" },
    { entityId: "c", unitId: "u-c", documentId: "d3", scopeId: "v1" },
  ];
  const seed = { entityId: "a", scopeId: "v1", coverage: 1, weight: 1 };

  it("ranks passages by proximity to the linked entity, multi-hop included", () => {
    const result = rankEntityGraphPassages({ seeds: [seed], facts, mentions });
    expect(result.candidates.map((c) => c.unitId)).toEqual([
      "u-a",
      "u-b",
      "u-c",
    ]);
    expect(result.candidates[0]).toMatchObject({
      documentId: "d1",
      scopeId: "v1",
      rank: 1,
    });
    expect(result.converged).toBe(true);
  });

  it("returns nothing without seeds and only passage nodes otherwise", () => {
    expect(
      rankEntityGraphPassages({ seeds: [], facts, mentions }).candidates,
    ).toEqual([]);
    const result = rankEntityGraphPassages({ seeds: [seed], facts, mentions });
    expect(result.candidates.every((c) => c.unitId.startsWith("u-"))).toBe(
      true,
    );
  });

  it("weakly seeds direct passages only when configured", () => {
    const passageSeeds = [
      { unitId: "u-c", documentId: "d3", scopeId: "v1", weight: 1 },
    ];
    const off = rankEntityGraphPassages({
      seeds: [seed],
      facts,
      mentions,
      passageSeeds,
    });
    const on = rankEntityGraphPassages({
      seeds: [seed],
      facts,
      mentions,
      passageSeeds,
      policy: { passageSeedWeight: 1 },
    });
    const score = (r: typeof on, id: string) =>
      r.candidates.find((c) => c.unitId === id)!.score;
    expect(score(on, "u-c")).toBeGreaterThan(score(off, "u-c"));
  });

  it("fails closed on an edge between vaults", () => {
    expect(() =>
      rankEntityGraphPassages({
        seeds: [seed],
        facts: [{ subjectEntityId: "a", objectEntityId: "x", scopeId: "v1" }],
        mentions: [
          { entityId: "x", unitId: "u-x", documentId: "d9", scopeId: "v2" },
        ],
      }),
    ).toThrow("PPR_SCOPE_VIOLATION");
  });
});

describe("passageEntitySeeds", () => {
  const mention = (
    entityId: string,
    mentionCount: number,
    passageRank: number,
  ) => ({ entityId, scopeId: "vault", mentionCount, passageRank });

  it("prefers rare entities of the best passages and keeps each one's best passage", () => {
    const seeds = passageEntitySeeds(
      [
        mention("common", 5000, 1),
        mention("rare", 2, 1),
        mention("late", 2, 8),
        mention("rare", 2, 5),
      ],
      { share: 0.5, referenceWeight: 2, maxEntities: 10 },
    );
    expect(seeds.map((seed) => seed.entityId)).toEqual([
      "rare",
      "common",
      "late",
    ]);
    expect(seeds[0]?.entityId).toBe("rare");
    expect(seeds.reduce((sum, seed) => sum + seed.weight, 0)).toBeCloseTo(1);
  });

  it("works without question entities, skips linked ones and honours the cap", () => {
    const seeds = passageEntitySeeds(
      [mention("a", 1, 1), mention("b", 1, 2), mention("c", 1, 3)],
      {
        share: 0.5,
        referenceWeight: 0,
        maxEntities: 1,
        excludeEntityIds: new Set(["a"]),
      },
    );
    expect(seeds.map((seed) => seed.entityId)).toEqual(["b"]);
    expect(seeds[0]?.weight).toBeCloseTo(0.5);
  });

  it("returns nothing when passage seeding is off", () => {
    expect(
      passageEntitySeeds([mention("a", 1, 1)], {
        share: 0,
        referenceWeight: 1,
        maxEntities: 5,
      }),
    ).toEqual([]);
  });
});
