import { describe, expect, it } from "vitest";
import {
  DEFAULT_QUERY_PLANNER_CAPABILITIES,
  classifyQueryShape,
  planQuery,
} from "../src/query-planner.js";

describe("query planner", () => {
  it("uses exact channels for stable identifiers", () => {
    expect(planQuery("ADR-001-SEPARATE-VAULT").channels).toEqual([
      "exact",
      "lexical",
    ]);
  });

  it("requires raw evidence for source verification", () => {
    const plan = planQuery("verifica la fuente y la evidencia de este claim", {
      rawAllowed: true,
    });
    expect(plan.intent).toBe("SOURCE_VERIFICATION");
    expect(plan.channels).toContain("raw");
    expect(plan.requireEvidence).toBe(true);
  });

  it("routes code questions to the code adapter", () => {
    expect(
      planQuery("¿qué clase implementa este repositorio?", {
        codeAdapterAvailable: true,
      }).channels,
    ).toContain("code");
  });

  it("recognizes stable identifiers without a vault-specific prefix list", () => {
    expect(planQuery("ERR-NMB-042").intent).toBe("EXACT_LOOKUP");
    expect(planQuery("POLICY_17").intent).toBe("EXACT_LOOKUP");
    expect(planQuery("/src/cache/refresh.py").intent).toBe("EXACT_LOOKUP");
  });

  it("honors an explicit supported intent and can disable retrieval", () => {
    expect(planQuery("compare these two notes", "EXACT_LOOKUP").intent).toBe(
      "EXACT_LOOKUP",
    );
    expect(
      planQuery("the answer is already in the caller", "NO_RETRIEVAL_REQUIRED"),
    ).toMatchObject({
      intent: "NO_RETRIEVAL_REQUIRED",
      channels: [],
      maxGraphHops: 0,
    });
  });

  it("derives intent from the query shape so routing and shape agree", () => {
    const cases = [
      "What is the difference between a loan and a hold?",
      "Haz una síntesis de las quejas recibidas.",
      "Trace which documents rely on the old policy.",
      "Which reports sit downstream of the nightly export?",
      "verify the source of this claim",
    ];
    for (const query of cases) {
      const plan = planQuery(query);
      const shape = classifyQueryShape(query);
      expect(plan.shape).toMatchObject(shape);
    }
    expect(planQuery(cases[0]!).intent).toBe("COMPARISON");
    expect(planQuery(cases[1]!).intent).toBe("GLOBAL_SYNTHESIS");
    expect(planQuery(cases[2]!).intent).toBe("IMPACT_ANALYSIS");
    expect(planQuery(cases[3]!).intent).toBe("IMPACT_ANALYSIS");
    expect(planQuery(cases[4]!).intent).toBe("SOURCE_VERIFICATION");
  });

  it("orders shape signals structurally: identifier, relation chain, comparison, corpus, code, source, process", () => {
    // A literal identifier outranks every word-level cue.
    expect(planQuery("verify the source of POL-07 impact").intent).toBe(
      "EXACT_LOOKUP",
    );
    // A relation chain or comparison outranks code and source cue words.
    expect(planQuery("trace the source of the file change").intent).toBe(
      "IMPACT_ANALYSIS",
    );
    expect(planQuery("compare the source file versions").intent).toBe(
      "COMPARISON",
    );
    // Source verification outranks a work-process cue.
    expect(planQuery("verify the evidence for this task").intent).toBe(
      "SOURCE_VERIFICATION",
    );
    expect(planQuery("who owns this workflow?").intent).toBe(
      "WORKFLOW_EXECUTION",
    );
    // Runtime shape signals add context but do not select the intent.
    expect(
      planQuery("what are the opening hours?", {
        queryShape: { multiHop: true, sourceVerification: true },
      }).intent,
    ).toBe("CONCEPTUAL");
  });

  it("does not treat dependency vocabulary alone as impact analysis", () => {
    const policyRationale = planQuery(
      "Why do dependencies point inward toward domain policies?",
      {
        vectorAvailable: true,
        graphConsistent: true,
        codeAdapterAvailable: true,
      },
    );
    expect(policyRationale.intent).toBe("CONCEPTUAL");
    expect(policyRationale.channels).toContain("vector");
    expect(policyRationale.channels).not.toContain("code");

    const codePolicyRationale = planQuery(
      "Why should code dependencies point toward domain abstractions instead of framework details?",
      {
        vectorAvailable: true,
        graphConsistent: true,
        codeAdapterAvailable: true,
      },
    );
    expect(codePolicyRationale.intent).toBe("CONCEPTUAL");
    expect(codePolicyRationale.channels).toContain("vector");
    expect(codePolicyRationale.channels).not.toContain("code");
    expect(codePolicyRationale.shape.codeSymbolOrPath).toBe(false);

    const conceptual = planQuery("Why are service dependencies documented?", {
      vectorAvailable: true,
      graphConsistent: true,
    });
    expect(conceptual.intent).toBe("CONCEPTUAL");
    expect(conceptual.channels).toContain("vector");

    expect(
      planQuery("Which services are affected by this deployment change?", {
        vectorAvailable: true,
        graphConsistent: true,
      }).intent,
    ).toBe("IMPACT_ANALYSIS");
  });

  it("reserves deeper graph traversal for impact analysis", () => {
    expect(
      planQuery("trace the dependency impact", "IMPACT_ANALYSIS", {
        graphConsistent: true,
      }),
    ).toMatchObject({
      intent: "IMPACT_ANALYSIS",
      maxGraphHops: 3,
    });
    expect(
      planQuery("trace the dependency impact", "CONCEPTUAL").maxGraphHops,
    ).toBe(0);
  });

  it("gates optional channels by explicit runtime capabilities", () => {
    const plan = planQuery(
      "impacto: verifica el repositorio y la fuente",
      "SOURCE_VERIFICATION",
      {
        vectorAvailable: false,
        graphConsistent: false,
        rawAllowed: false,
        codeAdapterAvailable: false,
        contextPackAvailable: false,
      },
    );

    expect(plan).toMatchObject({
      intent: "SOURCE_VERIFICATION",
      channels: ["exact", "lexical"],
      maxGraphHops: 0,
      requireEvidence: true,
      omittedChannels: ["raw"],
    });
    expect(plan.capabilities).toEqual({
      vectorAvailable: false,
      graphConsistent: false,
      communityAvailable: false,
      rawAllowed: false,
      codeAdapterAvailable: false,
      contextPackAvailable: false,
    });
  });

  it("retains an available vector generation across retrieval intents", () => {
    expect(
      planQuery("¿Qué significa responsabilidad única?", "CONCEPTUAL", {
        vectorAvailable: true,
      }).channels,
    ).toEqual(["exact", "lexical", "vector"]);
    expect(
      planQuery("CON-SRP", "EXACT_LOOKUP", { vectorAvailable: true }).channels,
    ).toEqual(["exact", "lexical", "vector"]);
    for (const intent of ["CONCEPTUAL", "COMPARISON"] as const) {
      expect(planQuery("responsabilidad única", intent)).toMatchObject({
        channels: ["exact", "lexical"],
        omittedChannels: [],
      });
    }
  });

  it("does not lose semantic recall when a question selects a specialized tool", () => {
    for (const intent of [
      "EXACT_LOOKUP",
      "WORKFLOW_EXECUTION",
      "SOURCE_VERIFICATION",
      "PROJECT_CODE",
      "IMPACT_ANALYSIS",
    ] as const) {
      const plan = planQuery("requested information", intent, {
        vectorAvailable: true,
      });
      expect(plan.intent).toBe(intent);
      expect(plan.channels).toContain("vector");
      expect(plan.channels).not.toContain("raw");
      expect(plan.channels).not.toContain("code");
    }
    expect(
      planQuery("requested information", "NO_RETRIEVAL_REQUIRED", {
        vectorAvailable: true,
      }).channels,
    ).toEqual([]);
  });

  it("only adds channels to the base retrievers, whatever the intent", () => {
    const capabilities = {
      vectorAvailable: true,
      graphConsistent: true,
      communityAvailable: true,
      rawAllowed: true,
      codeAdapterAvailable: true,
      contextPackAvailable: true,
    };
    for (const intent of [
      "EXACT_LOOKUP",
      "CONCEPTUAL",
      "COMPARISON",
      "WORKFLOW_EXECUTION",
      "SOURCE_VERIFICATION",
      "PROJECT_CODE",
      "GLOBAL_SYNTHESIS",
      "IMPACT_ANALYSIS",
    ] as const) {
      for (const available of [capabilities, {}]) {
        const plan = planQuery("requested information", intent, available);
        expect(plan.channels).toEqual(
          expect.arrayContaining(
            available === capabilities
              ? ["exact", "lexical", "vector"]
              : ["exact", "lexical"],
          ),
        );
      }
    }
    // A lookup that merely mentions an effect is misrouted to impact
    // analysis; it keeps lexical recall and only gains the graph.
    const misrouted = planQuery(
      "How does heavy rain affect the garbage collection schedule?",
      { capabilities },
    );
    expect(misrouted.intent).toBe("IMPACT_ANALYSIS");
    expect(misrouted.channels).toEqual(["exact", "lexical", "graph", "vector"]);
  });

  it("classifies Deep Spec query-shape signals independently from intent", () => {
    expect(
      classifyQueryShape(
        "Compare the current architecture as_of release R2 for /src/cache/refresh.py; trace the dependency path across the whole corpus for ticket INC-42, verify source evidence from a federated peer ACL.",
        "CONCEPTUAL",
      ),
    ).toEqual({
      exactIdentifier: true,
      naturalLanguageConceptual: true,
      versionSensitiveCurrent: true,
      asOfTemporal: true,
      codeSymbolOrPath: true,
      multiHop: true,
      corpusGlobalSynthesis: true,
      ticketWorkProcess: true,
      comparison: true,
      sourceVerification: true,
      permissionSensitiveFederated: true,
    });
  });

  it("lets runtime context add shape signals without suppressing inferred ones", () => {
    const plan = planQuery("verify source evidence", {
      requestedIntent: "CONCEPTUAL",
      queryShape: {
        permissionSensitiveFederated: true,
        sourceVerification: false,
      },
    });

    expect(plan.shape.sourceVerification).toBe(true);
    expect(plan.shape.permissionSensitiveFederated).toBe(true);
  });

  it("uses multi-hop query shape to raise only an already-permitted graph budget", () => {
    const single = planQuery("requested information", "SOURCE_VERIFICATION", {
      graphConsistent: true,
    });
    expect(single.maxGraphHops).toBe(0);
    const plan = planQuery(
      "verify the source chain and trace the dependency path",
      "IMPACT_ANALYSIS",
      {
        graphConsistent: true,
        rawAllowed: false,
      },
    );

    expect(plan.shape).toMatchObject({
      multiHop: true,
      sourceVerification: true,
    });
    expect(plan.channels).toEqual(["exact", "lexical", "graph"]);
    expect(plan.maxGraphHops).toBe(3);
  });

  it("selects global, drift and associative strategies only when their capabilities exist", () => {
    expect(
      planQuery("global architecture synthesis", "GLOBAL_SYNTHESIS", {
        vectorAvailable: true,
        graphConsistent: true,
        communityAvailable: true,
      }).strategy,
    ).toBe("GLOBAL");

    expect(
      planQuery("explain the retry concept", "CONCEPTUAL", {
        communityAvailable: true,
      }).strategy,
    ).toBe("DRIFT");

    expect(
      planQuery("trace the dependency impact", "IMPACT_ANALYSIS", {
        graphConsistent: true,
      }).strategy,
    ).toBe("ASSOCIATIVE");

    expect(
      planQuery("global architecture synthesis", "GLOBAL_SYNTHESIS", {
        communityAvailable: false,
      }).strategy,
    ).toBe("LOCAL");
  });

  it("traverses document relations only for impact analysis", () => {
    const capabilities = {
      vectorAvailable: true,
      graphConsistent: true,
      rawAllowed: true,
      codeAdapterAvailable: true,
      contextPackAvailable: true,
    };
    for (const intent of [
      "EXACT_LOOKUP",
      "CONCEPTUAL",
      "COMPARISON",
      "WORKFLOW_EXECUTION",
      "SOURCE_VERIFICATION",
      "PROJECT_CODE",
      "GLOBAL_SYNTHESIS",
    ] as const) {
      const plan = planQuery("requested information", intent, capabilities);
      expect(plan.channels, intent).not.toContain("graph");
      expect(plan.omittedChannels, intent).not.toContain("graph");
      expect(plan.maxGraphHops, intent).toBe(0);
    }
    const impact = planQuery("requested information", {
      requestedIntent: "IMPACT_ANALYSIS",
      capabilities,
    });
    expect(impact.channels).toContain("graph");
    expect(impact.maxGraphHops).toBe(3);
  });

  it("keeps exact and lexical as deterministic first-class fallbacks", () => {
    const plan = planQuery("impacto de cambios", {
      requestedIntent: "IMPACT_ANALYSIS",
      capabilities: {
        graphConsistent: false,
      },
    });

    expect(plan.intent).toBe("IMPACT_ANALYSIS");
    expect(plan.channels).toEqual(["exact", "lexical"]);
    expect(plan.omittedChannels).toEqual(["graph"]);
    expect(plan.maxGraphHops).toBe(0);
  });

  it("accepts a capabilities-only third argument for legacy callers", () => {
    const plan = planQuery("global synthesis", undefined, {
      vectorAvailable: false,
      graphConsistent: false,
    });

    expect(plan.channels).toEqual(["exact", "lexical"]);
    expect(plan.maxGraphHops).toBe(0);
    expect(plan.omittedChannels).toEqual(["vector", "graph"]);
  });

  it("accepts a capabilities-only options shorthand", () => {
    const plan = planQuery("global synthesis", {
      vectorAvailable: false,
      graphConsistent: false,
    });

    expect(plan.channels).toEqual(["exact", "lexical"]);
    expect(plan.capabilities.vectorAvailable).toBe(false);
  });

  it("gates every optional channel while preserving policy order", () => {
    const plan = planQuery("project code workflow", "PROJECT_CODE", {
      contextPackAvailable: false,
      graphConsistent: false,
      codeAdapterAvailable: false,
    });

    expect(plan.intent).toBe("PROJECT_CODE");
    expect(plan.channels).toEqual(["exact", "lexical"]);
    expect(plan.omittedChannels).toEqual(["context-pack", "graph", "code"]);
  });

  it("does not let query heuristics override an explicit intent", () => {
    const plan = planQuery("impacto de código y fuentes", {
      requestedIntent: "CONCEPTUAL",
      capabilities: {
        graphConsistent: false,
        rawAllowed: false,
      },
    });

    expect(plan.intent).toBe("CONCEPTUAL");
    expect(plan.channels).toEqual(["exact", "lexical"]);
  });

  it("fails unknown optional capabilities closed and produces repeatable plans", () => {
    const first = planQuery("global architecture synthesis");
    const second = planQuery("global architecture synthesis");

    expect(first).toEqual(second);
    expect(first.capabilities).toEqual(DEFAULT_QUERY_PLANNER_CAPABILITIES);
    expect(first.channels).toEqual(["exact", "lexical"]);
    expect(first.omittedChannels).toEqual(["vector", "graph"]);
  });
});
