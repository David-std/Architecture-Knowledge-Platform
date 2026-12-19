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
  classificationWithheldReason,
  locateEvidence,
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

  it("asks for the primary kind first and a second kind only for a full match", () => {
    const prompt = classificationSystemPrompt(taxonomy);
    expect(prompt).toContain("its primary kind");
    expect(prompt).toContain("Give a second kind only when");
  });

  it("asks for a verbatim passage per label", () => {
    expect(classificationSystemPrompt(taxonomy)).toContain(
      "exactly as it appears in the document",
    );
    const schema = classificationSchema(taxonomy) as {
      properties: { labels: { items: { required: string[] } } };
    };
    expect(schema.properties.labels.items.required).toContain("evidence");
  });
});

describe("locateEvidence", () => {
  const text =
    "# Rollback\n\nOwner: platform team.\n\n1. Drain the node\n   from the pool.\n2. Restore the snapshot — después verificar ✅ el servicio.";

  it("locates an exact passage by UTF-16 offsets", () => {
    const evidence = locateEvidence(text, "Owner: platform team.");
    expect(evidence).toEqual({
      quote: "Owner: platform team.",
      start: text.indexOf("Owner"),
      end: text.indexOf("Owner") + "Owner: platform team.".length,
    });
  });

  it("matches a quote whose line breaks were reflowed and returns the original characters", () => {
    const evidence = locateEvidence(text, "1. Drain the node from the pool.");
    expect(evidence).not.toBeNull();
    expect(text.slice(evidence!.start, evidence!.end)).toBe(
      "1. Drain the node\n   from the pool.",
    );
    expect(evidence!.quote).toBe(text.slice(evidence!.start, evidence!.end));
  });

  it("keeps offsets exact after non-ASCII characters", () => {
    const evidence = locateEvidence(text, "después verificar ✅ el servicio.");
    expect(text.slice(evidence!.start, evidence!.end)).toBe(
      "después verificar ✅ el servicio.",
    );
  });

  it("rejects passages that are not in the text, too short, or not text", () => {
    expect(locateEvidence(text, "Approved by the architecture board.")).toBe(
      null,
    );
    expect(locateEvidence(text, "the node")).toBe(null);
    expect(locateEvidence(text, 42)).toBe(null);
    expect(locateEvidence(text, "(.*)+ [regex] chars?")).toBe(null);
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

  it("keeps the model's order on equal confidence, so its first label stays the primary", () => {
    const result = parseClassification(
      {
        labels: [
          { kind: "service-contract", confidence: 0.8 },
          { kind: "runbook", confidence: 0.8 },
          { kind: "architecture-decision", confidence: 0.9 },
        ],
        language: "en",
      },
      taxonomy,
    );
    expect(result.selected).toEqual([
      "architecture-decision",
      "service-contract",
      "runbook",
    ]);
  });

  it("attaches located evidence and drops a fabricated passage but not the label", () => {
    const text = "Owner: ops.\n1. Stop the writer.\n2. Promote the replica.";
    const result = parseClassification(
      {
        labels: [
          {
            kind: "runbook",
            confidence: 0.9,
            evidence: "2. Promote the replica.",
          },
          {
            kind: "workflow",
            confidence: 0.6,
            evidence: "This was approved by the board.",
          },
        ],
        language: "en",
      },
      taxonomy,
      text,
    );
    expect(result.labels).toEqual([
      {
        kind: "runbook",
        score: 0.9,
        evidence: {
          quote: "2. Promote the replica.",
          start: text.indexOf("2."),
          end: text.length,
        },
      },
      { kind: "workflow", score: 0.6, evidence: null },
    ]);
    expect(result.selected).toEqual(["runbook", "workflow"]);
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

describe("classificationWithheldReason", () => {
  const local = { providerKind: "OLLAMA_LOCAL" as const, model: "m" };
  const hosted = { providerKind: "ANTHROPIC" as const, model: "h" };
  const open = {
    modelResidency: "EXTERNAL_ALLOWED" as const,
    modelCostPolicy: "PAID_ALLOWED" as const,
  };

  it("never sends LOCAL_ONLY, ORG_APPROVED or NO_PAID sources to a hosted classifier", () => {
    expect(
      classificationWithheldReason(
        hosted,
        { ...open, modelResidency: "LOCAL_ONLY" },
        "EXTERNAL_ALLOWED",
      ),
    ).toBe("SOURCE_LOCAL_ONLY");
    expect(
      classificationWithheldReason(
        hosted,
        { ...open, modelResidency: "ORG_APPROVED" },
        "EXTERNAL_ALLOWED",
      ),
    ).toBe("SOURCE_ORG_APPROVED");
    expect(
      classificationWithheldReason(
        hosted,
        { ...open, modelCostPolicy: "NO_PAID" },
        "EXTERNAL_ALLOWED",
      ),
    ).toBe("SOURCE_NO_PAID");
    expect(classificationWithheldReason(hosted, open, "LOCAL_ONLY")).toBe(
      "PROFILE_RESIDENCY",
    );
    expect(classificationWithheldReason(hosted, open, "EXTERNAL_ALLOWED")).toBe(
      null,
    );
  });

  it("lets a local classifier read every source", () => {
    for (const modelResidency of [
      "LOCAL_ONLY",
      "ORG_APPROVED",
      "EXTERNAL_ALLOWED",
    ] as const)
      for (const modelCostPolicy of ["NO_PAID", "PAID_ALLOWED"] as const)
        expect(
          classificationWithheldReason(
            local,
            { modelResidency, modelCostPolicy },
            "LOCAL_ONLY",
          ),
        ).toBe(null);
  });
});
