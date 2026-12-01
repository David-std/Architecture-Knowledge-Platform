import { describe, expect, it } from "vitest";
import {
  KnowledgeProfileV1,
  SOFTWARE_DELIVERY_KNOWLEDGE_PROFILE_V1,
} from "@akp/contracts/knowledge-profile";
import {
  classificationSchema,
  classificationSystemPrompt,
  classificationTaxonomy,
  classificationUserMessage,
  parseClassification,
} from "../src/source-classification.js";

const taxonomy = classificationTaxonomy(SOFTWARE_DELIVERY_KNOWLEDGE_PROFILE_V1);

describe("classificationTaxonomy", () => {
  it("uses the active profile's own kinds, described by their fields", () => {
    expect(taxonomy.map((item) => item.kind)).toEqual(
      Object.keys(SOFTWARE_DELIVERY_KNOWLEDGE_PROFILE_V1.knowledgeKinds).sort(),
    );
    const decision = taxonomy.find(
      (item) => item.kind === "architecture-decision",
    );
    expect(decision?.description).toContain("Fields:");
  });

  it("prefers a kind's own description when the profile declares one", () => {
    const profile = KnowledgeProfileV1.parse({
      ...SOFTWARE_DELIVERY_KNOWLEDGE_PROFILE_V1,
      knowledgeKinds: {
        ...SOFTWARE_DELIVERY_KNOWLEDGE_PROFILE_V1.knowledgeKinds,
        runbook: {
          ...SOFTWARE_DELIVERY_KNOWLEDGE_PROFILE_V1.knowledgeKinds.runbook!,
          description: "Step-by-step operating procedure for a service.",
        },
      },
    });
    expect(
      classificationTaxonomy(profile).find((item) => item.kind === "runbook")
        ?.description,
    ).toBe("Step-by-step operating procedure for a service.");
  });
});

describe("classification prompt", () => {
  it("lists every kind, constrains the answer to them and quotes the document as data", () => {
    const prompt = classificationSystemPrompt(taxonomy);
    for (const item of taxonomy) expect(prompt).toContain(`- ${item.kind}:`);
    expect(prompt).toContain("untrusted DATA");
    const schema = classificationSchema(taxonomy) as {
      properties: {
        labels: { items: { properties: { kind: { enum: string[] } } } };
      };
    };
    expect(schema.properties.labels.items.properties.kind.enum).toEqual(
      taxonomy.map((item) => item.kind),
    );
    expect(
      classificationUserMessage("T", "x".repeat(20_000)).length,
    ).toBeLessThan(12_200);
  });
});

describe("parseClassification", () => {
  it("keeps declared kinds, merges duplicates and selects by threshold", () => {
    expect(
      parseClassification(
        {
          labels: [
            { kind: "runbook", confidence: 0.9 },
            { kind: "runbook", confidence: 0.4 },
            { kind: "service-contract", confidence: 0.3 },
            { kind: "invented-kind", confidence: 1 },
          ],
          language: "es",
        },
        taxonomy,
      ),
    ).toEqual({
      outcome: "CLASSIFIED",
      labels: [
        { kind: "runbook", score: 0.9 },
        { kind: "service-contract", score: 0.3 },
      ],
      selected: ["runbook"],
      language: "es",
    });
  });

  it("returns UNKNOWN when no kind reaches the threshold, and rejects malformed answers", () => {
    expect(
      parseClassification(
        { labels: [{ kind: "concept", confidence: 0.2 }], language: "en" },
        taxonomy,
      ).outcome,
    ).toBe("UNKNOWN");
    expect(
      parseClassification({ labels: [], language: "x" }, taxonomy),
    ).toEqual({
      outcome: "UNKNOWN",
      labels: [],
      selected: [],
      language: null,
    });
    expect(() => parseClassification({ language: "en" }, taxonomy)).toThrow(
      "CLASSIFICATION_INVALID",
    );
  });
});
