import { describe, expect, it } from "vitest";
import type { CompilationPlan } from "@akp/compiler";
import type { Postgres } from "@akp/postgres";
import type { JsonModel } from "../src/model-json.js";
import {
  RELATION_PROMPT_VERSION,
  RELATION_SCHEMA,
  groundedGraph,
  groundedRelations,
  proposeEntityRelations,
  type RelationExtractionInput,
} from "../src/relation-extraction.js";

const sourceId = "00000000-0000-0000-0000-000000000077";
const sourceText =
  "Contract with Nordic Supplies.\nClause 7. Exit  fee: 20% of the amount due.";
const input: RelationExtractionInput = {
  spaceId: "00000000-0000-0000-0000-000000000001",
  sourceId,
  title: "Nordic contract",
  sourceText,
  residency: "LOCAL_ONLY",
};
const plan = (extra = ""): CompilationPlan => ({
  sourceId,
  corpusRevision: "r1",
  disposition: "NEW",
  summary: "draft",
  proposedChanges: [
    {
      path: "10-sources/new.md",
      operation: "CREATE",
      content: `---\nid: SRC-NEW\ntitle: Nordic\nsource_id: ${sourceId}\n${extra}---\n\n# Body\n`,
      reasons: ["machine draft"],
      evidenceIds: [],
    },
  ],
  impactedDocumentIds: [],
  conflicts: [],
  probes: [],
});
const role = (overrides = {}) => ({
  space_id: input.spaceId,
  role: "RELATION_EXTRACTOR",
  provider_kind: "OLLAMA_LOCAL",
  model: "local:1b",
  model_digest: "a".repeat(64),
  base_url: "http://127.0.0.1:11439",
  credential_env: null,
  options: {},
  updated_at: "2026-01-01T00:00:00.000Z",
  ...overrides,
});
const db = (rows: unknown[]) =>
  ({ pool: { query: async () => ({ rows }) } }) as unknown as Postgres;
const model = (complete: JsonModel["complete"]) => () => ({
  identity: { providerKind: "OLLAMA_LOCAL" as const, model: "local:1b" },
  complete,
});
const answer = {
  relations: [
    {
      subject: "Nordic Supplies",
      relation: "has_term",
      object: "Exit fee: 20%",
    },
    {
      subject: "Nordic Supplies",
      relation: "has_term",
      object: "Exit fee: 30%",
    },
  ],
};

describe("grounded relations", () => {
  it("drops ends the source does not contain, unknown types, separators and duplicates", () => {
    expect(
      groundedRelations(
        {
          relations: [
            ...answer.relations,
            ...answer.relations,
            {
              subject: "Nordic Supplies",
              relation: "owns",
              object: "Clause 7",
            },
            {
              subject: "Nordic | Supplies",
              relation: "uses",
              object: "Clause 7",
            },
            {
              subject: "Nordic Supplies",
              relation: "uses",
              object: "nordic supplies",
            },
            null,
          ],
        },
        sourceText,
      ),
    ).toEqual([answer.relations[0]]);
    expect(() => groundedRelations({}, sourceText)).toThrow(
      "RELATION_EXTRACTION_INVALID",
    );
  });
});

describe("grounded concepts and definitions", () => {
  const text =
    "Queueing theory. Backpressure slows producers when consumers lag.\nBackpressure is a flow control method.";

  it("keeps concept marks of relation ends and verbatim definitions only", () => {
    const graph = groundedGraph(
      {
        relations: [
          {
            subject: "Backpressure",
            relation: "is_a",
            object: "flow control method",
          },
          {
            subject: "Backpressure",
            relation: "contradicts",
            object: "Unbounded buffering",
          },
        ],
        concepts: ["backpressure", "Queueing theory", 7],
        definitions: [
          {
            term: "Backpressure",
            quote: "Backpressure slows producers when consumers lag.",
          },
          {
            term: "flow control method",
            quote: "A method that controls flow.",
          },
          { term: "Queueing theory", quote: "Queueing theory." },
        ],
      },
      text,
    );
    expect(graph.relations).toEqual([
      {
        subject: "Backpressure",
        relation: "is_a",
        object: "flow control method",
      },
    ]);
    expect(graph.concepts).toEqual(["Backpressure"]);
    expect(graph.definitions).toEqual([
      {
        term: "Backpressure",
        quote: "Backpressure slows producers when consumers lag.",
      },
    ]);
  });

  it("declares the conceptual relation types and a new prompt version", () => {
    const items = (
      (RELATION_SCHEMA.properties as Record<string, { items: unknown }>)
        .relations!.items as {
        properties: { relation: { enum: string[] } };
      }
    ).properties.relation.enum;
    for (const type of [
      "defines",
      "is_a",
      "depends_on",
      "causes",
      "supports",
      "contradicts",
      "example_of",
      "part_of",
    ])
      expect(items).toContain(type);
    expect(RELATION_PROMPT_VERSION).toBe("entity-relations-v2");
  });
});

describe("relation proposals in the review draft", () => {
  it("is off without an assigned model", async () => {
    const original = plan();
    const result = await proposeEntityRelations(db([]), input, original, () => {
      throw new Error("must not be called");
    });
    expect(result).toEqual({ plan: original });
  });

  it("writes grounded relations into the draft and tells the reviewer", async () => {
    let user = "";
    const result = await proposeEntityRelations(
      db([role()]),
      input,
      plan(),
      model(async (_system, message) => {
        user = message;
        return answer;
      }),
    );
    const change = result.plan.proposedChanges[0]!;
    expect(change.content).toContain(
      'entity_relations:\n  - "Nordic Supplies | has_term | Exit fee: 20%"\n---',
    );
    expect(change.content).not.toContain("30%");
    expect(change.reasons).toHaveLength(2);
    expect(user).toContain(sourceText);
    expect(result.metadata).toMatchObject({
      status: "PROPOSED",
      relationCount: 1,
    });
  });

  it("never blocks ingestion and keeps relations the draft already declares", async () => {
    const original = plan();
    const failed = await proposeEntityRelations(
      db([role()]),
      input,
      original,
      model(async () => {
        throw new Error("timeout");
      }),
    );
    expect(failed.plan).toBe(original);
    expect(failed.metadata?.status).toBe("FAILED");

    const declared = plan('entity_relations:\n  - "A | uses | B"\n');
    const kept = await proposeEntityRelations(
      db([role()]),
      input,
      declared,
      model(async () => answer),
    );
    expect(kept.plan).toBe(declared);
  });

  it("does not send a local-only source to a hosted model", async () => {
    const result = await proposeEntityRelations(
      db([
        role({
          provider_kind: "ANTHROPIC",
          model: "hosted-1",
          model_digest: null,
          base_url: null,
          credential_env: "ANTHROPIC_API_KEY",
        }),
      ]),
      input,
      plan(),
      () => {
        throw new Error("must not be called");
      },
    );
    expect(result.metadata?.status).toBe("UNAVAILABLE");
  });

  it("withholds a no-paid source from a hosted model even where residency allows it", async () => {
    const result = await proposeEntityRelations(
      db([
        role({
          provider_kind: "ANTHROPIC",
          model: "hosted-1",
          model_digest: null,
          base_url: null,
          credential_env: "ANTHROPIC_API_KEY",
        }),
      ]),
      { ...input, residency: "EXTERNAL_ALLOWED", costPolicy: "NO_PAID" },
      plan(),
      () => {
        throw new Error("must not be called");
      },
    );
    expect(result.metadata?.status).toBe("WITHHELD");
  });
});
