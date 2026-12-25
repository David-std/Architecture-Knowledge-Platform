import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  deriveKnowledgePath,
  deriveProfileKnowledgePath,
  durableCompilerKnowledgeProfileContext,
  knowledgeProfileHash,
  type ConfiguredKnowledgeCompiler,
  type KnowledgeCompilerRouteCandidate,
} from "@akp/compiler";
import { DocumentArtifact, ModelRolePolicy } from "@akp/contracts";
import {
  NEUTRAL_KNOWLEDGE_PROFILE_V1,
  canonicalKnowledgeProfileJson,
} from "@akp/contracts/knowledge-profile";
import type { Postgres } from "@akp/postgres";
import { buildCompilationStage } from "../src/compilation-stage.js";
import { buildFaithfulSourceMarkdown } from "../src/document-artifact.js";

const SPACE_ID = "11111111-1111-4111-8111-111111111111";
const VAULT_ID = "22222222-2222-4222-8222-222222222222";
const SOURCE_ID = "33333333-3333-4333-8333-333333333333";
const ARTIFACT_ID = "44444444-4444-4444-8444-444444444444";
const EVIDENCE_ID = "55555555-5555-4555-8555-555555555555";
const PROFILE_REVISION_ID = "77777777-7777-4777-8777-777777777777";
const SECOND_PROFILE_REVISION_ID = "88888888-8888-4888-8888-888888888888";
const SOURCE_HASH = "a".repeat(64);
const EXCERPT =
  "Invalidate cached material when the authoritative revision changes.";
const EXCERPT_HASH = createHash("sha256").update(EXCERPT).digest("hex");

function locator() {
  return {
    kind: "paragraph" as const,
    source_hash: SOURCE_HASH,
    path: `source:${SOURCE_ID}`,
    paragraph: 1,
    heading_path: ["Guidance"],
  };
}

function artifact() {
  return DocumentArtifact.parse({
    source_id: SOURCE_ID,
    source_hash: SOURCE_HASH,
    media_type: "text/markdown",
    extractor: "fixture",
    extractor_version: "1",
    paragraphs: [
      {
        id: "p1",
        kind: "paragraph",
        text: EXCERPT,
        locator: locator(),
      },
    ],
    reading_order: ["p1"],
    locators: [locator()],
  });
}

function stageInput() {
  const sourceArtifact = artifact();
  return {
    spaceId: SPACE_ID,
    vaultId: VAULT_ID,
    sourceId: SOURCE_ID,
    sourceArtifactId: ARTIFACT_ID,
    evidenceId: EVIDENCE_ID,
    sha256: SOURCE_HASH,
    title: "Cache guidance",
    mediaType: "text/markdown",
    extractor: "fixture",
    extractorVersion: "1",
    artifact: sourceArtifact,
    sourceMarkdown: buildFaithfulSourceMarkdown(sourceArtifact),
    vectorEnabled: false,
  };
}

function neutralProfileRow(revisionId = PROFILE_REVISION_ID) {
  return {
    schema_profile: {},
    current_revision: "managed:neutral-1",
    active_profile_revision_id: revisionId,
    profile_revision_id: revisionId,
    profile_hash: knowledgeProfileHash(NEUTRAL_KNOWLEDGE_PROFILE_V1),
    canonical_profile: canonicalKnowledgeProfileJson(
      NEUTRAL_KNOWLEDGE_PROFILE_V1,
    ),
  };
}

function residencyRow() {
  return {
    rows: [
      {
        organization_model_residency: "EXTERNAL_ALLOWED",
        space_model_residency: "EXTERNAL_ALLOWED",
        source_model_residency: "EXTERNAL_ALLOWED",
      },
    ],
  };
}

function decisionRows(decidedKinds: string[] | null) {
  return { rows: decidedKinds === null ? [] : [{ kinds: decidedKinds }] };
}

function dbWithNeutralProfile(
  postCompileRevisionId = PROFILE_REVISION_ID,
  decidedKinds: string[] | null = null,
) {
  const query = vi
    .fn()
    // No relation extraction model is assigned.
    .mockResolvedValue({ rows: [] })
    .mockResolvedValueOnce({ rows: [neutralProfileRow()] })
    .mockResolvedValueOnce(residencyRow())
    .mockResolvedValueOnce(decisionRows(decidedKinds))
    .mockResolvedValueOnce({
      rows: [
        {
          id: EVIDENCE_ID,
          locator: locator(),
          content_hash: EXCERPT_HASH,
          excerpt: EXCERPT,
        },
      ],
    })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({
      rows: [neutralProfileRow(postCompileRevisionId)],
    });
  return {
    db: { pool: { query } } as unknown as Postgres,
    query,
  };
}

function configuredCompiler(
  kind: "note" | "rule",
  beforeReturn?: () => Promise<void> | void,
) {
  const statement = "Invalidate stale cached material after a revision change.";
  const compile = vi.fn(async () => {
    await beforeReturn?.();
    return {
      identity: {
        classification: "DISTINCT" as const,
        candidates: [],
        reason: "New grounded guidance.",
      },
      evidenceCandidates: [
        {
          sourceArtifactId: ARTIFACT_ID,
          locator: locator(),
          excerptHash: EXCERPT_HASH,
        },
      ],
      knowledgeCandidates: [
        {
          candidateId: "candidate-1",
          kind,
          statement,
          scope: "Revision-addressed caches.",
          evidenceIds: [EVIDENCE_ID],
          confidence: 0.9,
          proposedAction: "CREATE" as const,
        },
      ],
      contradictions: [],
      proposedFileChanges: [
        {
          candidateId: "candidate-1",
          path:
            kind === "note"
              ? deriveProfileKnowledgePath({
                  title: statement,
                  kind,
                  candidateId: "candidate-1",
                  knowledgeProfile: durableCompilerKnowledgeProfileContext({
                    revisionId: PROFILE_REVISION_ID,
                    profileHash: knowledgeProfileHash(
                      NEUTRAL_KNOWLEDGE_PROFILE_V1,
                    ),
                    profile: NEUTRAL_KNOWLEDGE_PROFILE_V1,
                  }),
                })
              : deriveKnowledgePath({ title: statement, kind }),
          operation: "CREATE" as const,
          content: `---\nid: CACHE-1\ntype: ${kind}\nstatus: draft\n---\n\n${statement}\n`,
          reasons: ["Grounded in source evidence."],
          evidenceIds: [EVIDENCE_ID],
        },
      ],
      impactedDocumentIds: [],
      probes: [
        {
          question: "Is the proposal grounded?",
          criticality: "CRITICAL" as const,
          evidenceIds: [EVIDENCE_ID],
        },
      ],
      warnings: [],
      summary: "One grounded proposal for review.",
    };
  });
  const configured = {
    compiler: { compile },
    descriptor: {
      role: "KNOWLEDGE_COMPILE",
      provider: "openai-compatible" as const,
      model: "fixture-compiler",
      endpointRef: "fixture",
      policyDataResidency: "EXTERNAL_ALLOWED" as const,
      dataResidency: "EXTERNAL_ALLOWED" as const,
      configurationHash: "f".repeat(64),
    },
  } satisfies ConfiguredKnowledgeCompiler;
  const candidate: KnowledgeCompilerRouteCandidate = {
    policy: ModelRolePolicy.parse({
      role: "KNOWLEDGE_COMPILE",
      provider: "openai-compatible",
      model: "fixture-compiler",
      endpointRef: "fixture",
      timeoutMs: 30_000,
      maxRetries: 0,
      concurrency: 1,
      structuredOutputRequired: true,
      dataResidency: "EXTERNAL_ALLOWED",
      degradationSafe: false,
    }),
    descriptor: configured.descriptor,
    supportsStructuredOutput: true,
    createConfigured: () => configured,
  };
  return { configured, candidate, compile };
}

describe("active profile compiler integration", () => {
  it("passes the exact active profile revision and its allowed kinds to the provider", async () => {
    const { db } = dbWithNeutralProfile();
    const { candidate, compile } = configuredCompiler("note");

    const output = await buildCompilationStage(db, stageInput(), [candidate]);

    expect(output.plan.disposition).toBe("NEW");
    expect(output.metadata).toMatchObject({
      mode: "GENERATIVE",
      sourceMarkdownHash: stageInput().sourceMarkdown.sha256,
      sourceMarkdownRendererVersion: "1.0",
    });
    expect(compile).toHaveBeenCalledOnce();
    expect(compile.mock.calls[0]?.[0]).toMatchObject({
      knowledgeProfile: {
        source: "DURABLE_REVISION",
        revisionId: PROFILE_REVISION_ID,
        profile: {
          profileId: "neutral-notes",
          version: "1.0.0",
        },
      },
      policy: {
        allowedKnowledgeKinds: ["note", "procedure"],
      },
    });
  });

  it("rejects a model-emitted kind that the active profile does not declare", async () => {
    const { db } = dbWithNeutralProfile();
    const { candidate } = configuredCompiler("rule");

    await expect(
      buildCompilationStage(db, stageInput(), [candidate]),
    ).rejects.toThrow(/COMPILER_KIND_NOT_ALLOWED:rule/);
  });

  it("rejects a compilation when the active profile revision changes while the provider is in flight", async () => {
    const { db, query } = dbWithNeutralProfile(SECOND_PROFILE_REVISION_ID);
    let signalProviderEntered!: () => void;
    let releaseProvider!: () => void;
    const providerEntered = new Promise<void>((resolve) => {
      signalProviderEntered = resolve;
    });
    const providerRelease = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const { candidate, compile } = configuredCompiler("note", async () => {
      signalProviderEntered();
      await providerRelease;
    });

    const pending = buildCompilationStage(db, stageInput(), [candidate]);
    await providerEntered;
    releaseProvider();

    await expect(pending).rejects.toThrow("CONTEXT_REVISION_CHANGED");
    expect(compile).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledTimes(6);
  });
});

describe("reviewer-decided kinds narrow the compiler's allowed kinds", () => {
  function sqlOf(query: ReturnType<typeof vi.fn>): string[] {
    return query.mock.calls.map((call) => String(call[0]));
  }

  it("reads only the reviewer's decision for the compiled revision, never a machine proposal", async () => {
    const { db, query } = dbWithNeutralProfile();
    const { candidate, compile } = configuredCompiler("note");

    const output = await buildCompilationStage(db, stageInput(), [candidate]);

    const decisionCall = query.mock.calls.find((call) =>
      String(call[0]).includes("source_classification_decisions"),
    );
    expect(decisionCall?.[1]).toEqual([SOURCE_ID, SOURCE_HASH, SPACE_ID]);
    expect(
      sqlOf(query).some((sql) => /from\s+source_classifications\b/.test(sql)),
    ).toBe(false);
    expect(output.metadata.classification).toBeUndefined();
    expect(compile.mock.calls[0]?.[0]).toMatchObject({
      policy: { allowedKnowledgeKinds: ["note", "procedure"] },
    });
  });

  it("restricts the provider to the decided kinds", async () => {
    const { db } = dbWithNeutralProfile(PROFILE_REVISION_ID, ["note"]);
    const { candidate, compile } = configuredCompiler("note");

    const output = await buildCompilationStage(db, stageInput(), [candidate]);

    expect(compile.mock.calls[0]?.[0]).toMatchObject({
      policy: { allowedKnowledgeKinds: ["note"] },
    });
    expect(output.metadata).toMatchObject({
      mode: "GENERATIVE",
      classification: {
        decidedKinds: ["note"],
        allowedKnowledgeKinds: ["note"],
      },
    });
  });

  it("rejects a profile kind the reviewer did not decide", async () => {
    const { db } = dbWithNeutralProfile(PROFILE_REVISION_ID, ["procedure"]);
    const { candidate, compile } = configuredCompiler("note");

    await expect(
      buildCompilationStage(db, stageInput(), [candidate]),
    ).rejects.toThrow(/COMPILER_KIND_NOT_ALLOWED:note/);
    expect(compile.mock.calls[0]?.[0]).toMatchObject({
      policy: { allowedKnowledgeKinds: ["procedure"] },
    });
  });

  it("never widens the profile with a decided kind it no longer declares", async () => {
    const { db } = dbWithNeutralProfile(PROFILE_REVISION_ID, ["note", "rule"]);
    const { candidate, compile } = configuredCompiler("note");

    const output = await buildCompilationStage(db, stageInput(), [candidate]);

    expect(compile.mock.calls[0]?.[0]).toMatchObject({
      policy: { allowedKnowledgeKinds: ["note"] },
    });
    expect(output.metadata.classification).toEqual({
      decidedKinds: ["note", "rule"],
      allowedKnowledgeKinds: ["note"],
    });
  });

  it.each([
    ["no kind", []],
    ["only undeclared kinds", ["rule"]],
  ])(
    "keeps a provenance draft without calling the provider when the decision allows %s",
    async (_label, decidedKinds) => {
      const query = vi
        .fn()
        // No relation extraction model is assigned.
        .mockResolvedValue({ rows: [] })
        .mockResolvedValueOnce({ rows: [neutralProfileRow()] })
        .mockResolvedValueOnce(residencyRow())
        .mockResolvedValueOnce(decisionRows(decidedKinds))
        .mockResolvedValueOnce({ rows: [] });
      const db = { pool: { query } } as unknown as Postgres;
      const { candidate, compile } = configuredCompiler("note");

      const output = await buildCompilationStage(db, stageInput(), [candidate]);

      expect(compile).not.toHaveBeenCalled();
      expect(output.metadata).toMatchObject({
        mode: "SOURCE_SUMMARY_FALLBACK",
        reason: "CLASSIFICATION_DECISION_ALLOWS_NO_PROFILE_KIND",
        classification: { decidedKinds, allowedKnowledgeKinds: [] },
      });
      expect(output.plan.summary).toContain("no semantic compilation occurred");
      expect(sqlOf(query).some((sql) => sql.includes("from evidence"))).toBe(
        false,
      );
    },
  );
});
