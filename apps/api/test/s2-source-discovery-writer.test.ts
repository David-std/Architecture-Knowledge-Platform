import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import type { ObjectStore } from "@akp/object-store";
import type { Postgres } from "@akp/postgres";
import type { QueryConditionedEvidenceVerifierInput } from "@akp/retrieval";
import { registerS2SourceDiscoveryWriterRoutes } from "../src/routes/s2-source-discovery-writer.js";
import type { S2AtomicWriterProvider } from "../src/s2-local-atomic-provider.js";

const uuid = (n: number) =>
  String(n).padStart(8, "0") + "-0000-4000-8000-000000000001";
const hash = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
const actor = {
  id: uuid(1),
  principalKind: "HUMAN",
};
const sourceScope = vi.hoisted(() => ({ revalidate: vi.fn(async () => true) }));
vi.mock("../src/auth.js", async (original) => ({
  ...(await original<typeof import("../src/auth.js")>()),
  actorOf: vi.fn(() => actor),
  hasSpaceAccess: vi.fn(() => true),
  requirePermission: vi.fn(() => async () => {}),
}));
vi.mock("../src/source-passage-candidates.js", async (original) => ({
  ...(await original<typeof import("../src/source-passage-candidates.js")>()),
  sourceDiscoveryStillReadable: sourceScope.revalidate,
}));

const raw = "Introduction\nrustup manages Rust versions and tools.\nNext";
const body = "rustup manages Rust versions and tools.";
const spaceId = uuid(2);
const vaultId = uuid(3);
const packetId = uuid(4);
const sourceId = uuid(5);
const artifactId = uuid(6);
const sourceSha = hash(raw);
const unitSha = hash(body);
const packetHash = hash("packet-frozen");
const reference = {
  kind: "SOURCE_PASSAGE",
  candidateOnly: true,
  canonicalKnowledge: false,
  sourceId,
  sourceArtifactId: artifactId,
  vaultId,
  sourceSha256: sourceSha,
  markdownSha256: hash(raw),
  unitKey: "unit-1",
  bodySha256: unitSha,
  originalSpanSha256: unitSha,
  locator: { startChar: 13, endChar: 13 + body.length },
};
const packet = {
  packetMode: "FULL_CONTEXT_PACKET",
  packetId,
  query: "Which tool manages Rust versions and tools?",
  intent: "FACT_LOOKUP",
  corpusRevision: "rev-current",
  status: "INSUFFICIENT_KNOWLEDGE",
  indexRevisions: {},
  retrievalConfiguration: {},
  scope: { spaceId, vaultIds: [vaultId], federated: false },
  generatedAt: "2026-10-31T10:00:00.000Z",
  budget: {
    maxTokens: 1024,
    usedTokens: 200,
    contentTokens: 100,
    metadataTokens: 100,
    serializedTokens: 200,
    tokenizer: {
      id: "test",
      label: "test",
      quality: "EXACT",
      approximate: false,
      source: "injected",
    },
  },
  mode: "SOURCE_BACKED",
  requestedContextLevel: "L2",
  searchedChannels: ["lexical"],
  sections: [],
  sourceDiscovery: {
    candidateOnly: true,
    status: "SEARCHED",
    references: [reference],
  },
  citations: [],
  gaps: [],
  conflicts: [],
  requiredActions: [],
  recommendedActions: [],
  continuations: [],
  packetHash,
};
const stored = {
  id: packetId,
  actor_id: actor.id,
  packet_hash: packetHash,
  space_id: spaceId,
  packet,
  request: {
    spaceId,
    vaultId,
    vaultIds: [vaultId],
    query: packet.query,
    mode: "SOURCE_BACKED",
    includeSourceCandidates: true,
  },
};
function setup(params?: {
  sourceBody?: string;
  providerFails?: boolean;
  revokeAfter?: boolean;
  secondUnmappable?: boolean;
  secondMissingOriginal?: boolean;
  anchoredProjection?: boolean;
  htmlOriginal?: boolean;
  questionWindowOriginal?: boolean;
  budgetWindowOriginal?: boolean;
}) {
  const budgetProjected = params?.budgetWindowOriginal
    ? body + "\nX".repeat(4800) + " END"
    : body;
  const alpha =
    "Rustup manages the installed Rust toolchains across several platforms while preserving immutable verified downloads.";
  const beta =
    "Rustup selects the active default version using a source controlled configuration and tracks installed toolchain versions.";
  const rawOriginal = params?.anchoredProjection
    ? "Preface\\n" +
      alpha +
      "\\n\\n.. note:: Original source annotation.\\n\\n" +
      beta +
      "\\nFooter"
    : params?.htmlOriginal
      ? "<html><main><p>" + body + "</p></main></html>"
      : params?.questionWindowOriginal || params?.budgetWindowOriginal
        ? "Introduction\n" +
          budgetProjected +
          "\n" +
          "Unrelated discussion of fixed lifecycle documentation. ".repeat(42) +
          "\nA later chapter says rustup manages Rust versions and tools with verified configuration."
        : raw;
  const projected = params?.anchoredProjection
    ? alpha + "\\n\\n> Converted rendering annotation.\\n\\n" + beta
    : budgetProjected;
  const sha =
    params?.anchoredProjection ||
    params?.htmlOriginal ||
    params?.questionWindowOriginal ||
    params?.budgetWindowOriginal
      ? hash(rawOriginal)
      : sourceSha;
  const unitHash =
    params?.anchoredProjection || params?.budgetWindowOriginal
      ? hash(projected)
      : unitSha;
  const mainRef =
    params?.anchoredProjection ||
    params?.htmlOriginal ||
    params?.questionWindowOriginal ||
    params?.budgetWindowOriginal
      ? {
          ...reference,
          sourceSha256: sha,
          markdownSha256: hash(rawOriginal),
          bodySha256: unitHash,
          originalSpanSha256: unitHash,
        }
      : reference;
  const transformedBody =
    "Invented RST conversion that cannot be located in the frozen original.";
  const secondRef = {
    ...mainRef,
    unitKey: "unit-2",
    bodySha256: hash(transformedBody),
    originalSpanSha256: hash(transformedBody),
  };
  const fixtureStored = {
    ...stored,
    packet: {
      ...packet,
      sourceDiscovery: {
        ...packet.sourceDiscovery,
        references:
          params?.secondUnmappable || params?.secondMissingOriginal
            ? [mainRef, secondRef]
            : [mainRef],
      },
    },
  };
  let packetReads = 0;
  const query = vi
    .fn()
    .mockImplementation(async (sql: string, args?: unknown[]) => {
      if (sql.includes("from context_packets")) {
        packetReads++;
        if (params?.revokeAfter && packetReads > 1) return { rows: [] };
        return { rows: [fixtureStored] };
      }
      if (sql.includes("from source_projection_units")) {
        const second = args?.[6] === "unit-2";
        return {
          rows: [
            {
              source_id: sourceId,
              source_sha256: sha,
              source_object_key: "sha256/" + sha,
              source_byte_size: String(Buffer.byteLength(rawOriginal)),
              source_media_type: params?.htmlOriginal
                ? "text/html; charset=utf-8"
                : "text/markdown",
              source_artifact_id: artifactId,
              source_markdown_hash: hash(rawOriginal),
              vault_id: vaultId,
              unit_key: second ? "unit-2" : "unit-1",
              unit_type: "paragraph",
              heading_path: [],
              body: second
                ? transformedBody
                : (params?.sourceBody ?? projected),
              body_sha256: second ? hash(transformedBody) : unitHash,
              source_span_sha256: second ? hash(transformedBody) : unitHash,
            },
          ],
        };
      }
      throw Error("Unexpected SQL");
    });
  const bytes = Buffer.from(rawOriginal, "utf8");
  let sourceLookups = 0;
  const store: ObjectStore = {
    exists: vi.fn(async () => {
      sourceLookups++;
      if (params?.secondMissingOriginal && sourceLookups === 2) return null;
      return {
        bucket: "raw",
        key: "sha256/" + sha,
        sha256: sha,
        bytes: bytes.length,
      };
    }),
    get: vi.fn(async () => Readable.from([bytes])),
    putImmutable: vi.fn(async () => {
      throw Error("no writes");
    }),
  };
  const generate = vi.fn().mockImplementation(async () => {
    if (params?.providerFails) throw Error("MODEL_DOWN");
    return Buffer.from(
      JSON.stringify({
        done: true,
        done_reason: "stop",
        prompt_eval_count: 200,
        eval_count: 22,
        message: {
          role: "assistant",
          content: JSON.stringify({
            answerText: "rustup.",
            abstained: false,
            statements: [{ text: "rustup.", citationId: "SECTION1" }],
          }),
        },
      }),
    );
  });
  const provider: S2AtomicWriterProvider = {
    id: "fake",
    model: "test-model",
    modelDigestSha256: "f".repeat(64),
    codeCommitSha: "e".repeat(40),
    generate,
  };
  return {
    db: { pool: { query } } as unknown as Postgres,
    store,
    provider,
    query,
    generate,
  };
}

describe("SOURCE original-bound Writer shadow", () => {
  it("enforces opt-in canonical claims without model-generated answer duplication", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    const resources = setup();
    resources.generate.mockResolvedValue(
      Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 200,
          eval_count: 23,
          message: {
            role: "assistant",
            content: JSON.stringify({
              abstained: false,
              statements: [{ text: "rustup.", citationId: "SECTION1" }],
            }),
          },
        }),
      ),
    );
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
      );
      const result = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(result.statusCode).toBe(200);
      expect(result.json()).toMatchObject({
        status: "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
        claimCount: 1,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      const request = JSON.parse(
        Buffer.from(resources.generate.mock.calls[0]![0]).toString("utf8"),
      );
      expect(request.format.required).toEqual(["statements", "abstained"]);
      expect(request.format.properties).not.toHaveProperty("answerText");
      expect(result.body).not.toContain("rustup.");
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("withholds raw HTML source by default, even with a unique literal span", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_HTML_ORIGINAL_ENABLED", "false");
    const resources = setup({ htmlOriginal: true });
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.json()).toMatchObject({
        status: "WITHHELD_LITERAL_ORIGINAL_CUSTODY",
        modelInvoked: false,
        productionAdmission: false,
      });
      expect(resources.generate).not.toHaveBeenCalled();
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("treats permitted raw HTML as inert checksum-verified text, never rendered or admitted", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_HTML_ORIGINAL_ENABLED", "true");
    const resources = setup({ htmlOriginal: true });
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        status: "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
        sourcePassageCount: 1,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(resources.generate).toHaveBeenCalledOnce();
      expect(JSON.stringify(response.json())).not.toContain("<html>");
      expect(JSON.stringify(response.json())).not.toContain(body);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("keeps transformed projections withheld unless the original bridge is enabled", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_ANCHOR_BRIDGE_ENABLED", "false");
    const resources = setup({ anchoredProjection: true });
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.json()).toMatchObject({
        status: "WITHHELD_LITERAL_ORIGINAL_CUSTODY",
        modelInvoked: false,
        productionAdmission: false,
      });
      expect(resources.generate).not.toHaveBeenCalled();
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("sends only the uniquely anchored ORIGINAL excerpt to both Reader and Writer", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_ANCHOR_BRIDGE_ENABLED", "true");
    const resources = setup({ anchoredProjection: true });
    const verify = vi.fn(async () => ({
      decision: "INSUFFICIENT" as const,
      reason: "nonadmitted",
    }));
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
        { id: "anchored-reader", verify },
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        bridgedOriginalReferences: 1,
        unmappableSourceReferences: 0,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(verify).toHaveBeenCalledTimes(2);
      const passage = verify.mock.calls[0]![0].passage;
      expect(passage).toContain(".. note:: Original source annotation.");
      expect(passage).not.toContain("Converted rendering annotation");
      expect(JSON.stringify(response.json())).not.toContain(
        "Original source annotation",
      );
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("lets the Reader observe the same original window supplied to the Writer", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_ORIGINAL_WINDOW_ENABLED", "true");
    const resources = setup();
    const verify = vi.fn(
      async (_input: QueryConditionedEvidenceVerifierInput) => ({
        decision: "INSUFFICIENT" as const,
        reason: "test observation",
      }),
    );
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
        { id: "test-window-reader", verify },
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(200);
      expect(verify).toHaveBeenCalledTimes(2);
      expect(verify.mock.calls.every(([input]) => input.passage === raw)).toBe(
        true,
      );
      expect(response.json().claimObservations[0].evidenceFrame).toMatchObject({
        kind: "RAW_ORIGINAL",
        sourceSha256: sourceSha,
        startUtf16: 0,
        endUtf16: raw.length,
        windowSha256: hash(raw),
      });
      expect(JSON.stringify(response.json())).not.toContain(raw);
      expect(response.json().productionAdmission).toBe(false);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("withholds output and private capture after revocation during Reader inference", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_PRIVATE_REVIEW_CAPTURE_ENABLED", "true");
    const resources = setup();
    const sink = vi.fn(async () => {});
    const verify = vi.fn(
      async (_input: QueryConditionedEvidenceVerifierInput) => {
        sourceScope.revalidate.mockResolvedValue(false);
        return {
          decision: "INSUFFICIENT" as const,
          reason: "test revoked scope",
        };
      },
    );
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
        { id: "test-revocation-reader", verify },
        sink,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(409);
      expect(sink).not.toHaveBeenCalled();
      expect(JSON.stringify(response.json())).not.toContain(raw);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
      sourceScope.revalidate.mockResolvedValue(true);
    }
  });

  it("anchors Reader SUPPORTS spans to the original window, without admitting the generated claim", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_ORIGINAL_WINDOW_ENABLED", "true");
    const resources = setup();
    const verify = vi.fn(
      async (input: QueryConditionedEvidenceVerifierInput) => ({
        decision: "SUPPORTS" as const,
        reason: "proposed source support",
        evidenceSpan: {
          startOffset: input.passage.indexOf(body),
          endOffset: input.passage.indexOf(body) + body.length,
        },
      }),
    );
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
        { id: "test-original-supported-reader", verify },
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(200);
      expect(verify.mock.calls).toHaveLength(2);
      expect(response.json().questionReaderObservations[0]).toMatchObject({
        status: "READER_PROPOSED_SUPPORT",
        evidenceFrame: {
          kind: "RAW_ORIGINAL",
          sourceSha256: sourceSha,
          startUtf16: 0,
          endUtf16: raw.length,
          windowSha256: hash(raw),
        },
        evidenceSpan: {
          startOffset: raw.indexOf(body),
          endOffset: raw.indexOf(body) + body.length,
        },
        admitted: false,
      });
      expect(response.json().productionAdmission).toBe(false);
      expect(response.json().independentClaimAuthority).toBe(false);
      expect(JSON.stringify(response.json())).not.toContain(body);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("withholds the private capture when raw SOURCE bytes change during Reader inference", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_PRIVATE_REVIEW_CAPTURE_ENABLED", "true");
    const resources = setup();
    const sink = vi.fn(async () => {});
    const verify = vi.fn(
      async (_input: QueryConditionedEvidenceVerifierInput) => {
        vi.mocked(resources.store.get).mockImplementation(async () =>
          Readable.from([Buffer.from("corrupted original bytes")]),
        );
        return { decision: "INSUFFICIENT" as const, reason: "reader" };
      },
    );
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
        { id: "source-mutates-during-reader", verify },
        sink,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: "S2_SOURCE_CHANGED_AFTER_READER",
      });
      expect(sink).not.toHaveBeenCalled();
      expect(JSON.stringify(response.json())).not.toContain(body);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("returns static rejection detail without exposing provider answer text", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    const resources = setup();
    const injected = "UNATTRIBUTED before rustup.";
    resources.generate.mockResolvedValue(
      Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 200,
          eval_count: 22,
          message: {
            role: "assistant",
            content: JSON.stringify({
              answerText: injected,
              abstained: false,
              statements: [{ text: "rustup.", citationId: "SECTION1" }],
            }),
          },
        }),
      ),
    );
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        status: "WITHHELD_SOURCE_WRITER_OUTPUT",
        reason: "CLAIM_TEXT_GAP_OR_MISMATCH",
        rejectionDetail: "CLAIM_FOUND_LATER_AFTER_UNCITED_TEXT",
        modelInvoked: true,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(response.body).not.toContain(injected);
      expect(response.body).not.toContain(raw);
    } finally {
      await app.close();
    }
  });

  it("proposes an extra verified source window only with the explicit evaluation flag", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_QUERY_WINDOW_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_ORIGINAL_WINDOW_ENABLED", "false");
    vi.stubEnv("AKP_S2_SOURCE_PRIVATE_REVIEW_CAPTURE_ENABLED", "true");
    const resources = setup({ questionWindowOriginal: true });
    resources.generate.mockResolvedValue(
      Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 260,
          eval_count: 22,
          message: {
            role: "assistant",
            content: JSON.stringify({
              answerText: "rustup.",
              abstained: false,
              statements: [{ text: "rustup.", citationId: "SECTION2" }],
            }),
          },
        }),
      ),
    );
    const sink = vi.fn(async () => {});
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
        undefined,
        sink,
      );
      const result = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(result.statusCode).toBe(200);
      expect(result.json()).toMatchObject({
        status: "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
        sourcePassageCount: 2,
        verifiedSourceReferenceCount: 1,
        queryOriginalWindowAdded: true,
        queryOriginalWindowBudgetFallback: false,
        claimCount: 1,
        claimObservations: [
          {
            citationSha256: hash("SECTION2:" + artifactId + ":unit-1"),
            admitted: false,
          },
        ],
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      const requestBytes = resources.generate.mock.calls[0]?.[0];
      const frozenRequest = JSON.parse(
        Buffer.from(requestBytes).toString("utf8"),
      );
      expect(
        frozenRequest.format.properties.statements.items.properties.citationId
          .enum,
      ).toEqual(["SECTION1", "SECTION2"]);
      expect(frozenRequest.messages[1].content).toContain('"SECTION2"');
      expect(sink).toHaveBeenCalledOnce();
      const sample = sink.mock
        .calls[0]![0] as import("../src/routes/s2-native-writer.js").S2PrivateShadowReviewSample;
      expect(sample.passages).toHaveLength(2);
      expect(sample.passages.map((p) => p.citationId)).toEqual([
        "SECTION1",
        "SECTION2",
      ]);
      const supplemental = sample.passages[1]!;
      expect(supplemental.originalSourceSha256).toBe(
        sample.passages[0]!.originalSourceSha256,
      );
      expect(
        supplemental.originalSourceText.slice(
          supplemental.startUtf16,
          supplemental.endUtf16,
        ),
      ).toBe(supplemental.sourceText);
      expect(supplemental.sourceText).toContain("A later chapter");
      expect(result.body).not.toContain(supplemental.sourceText);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("falls back to unchanged original passages when the extra window exceeds the request budget", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_QUERY_WINDOW_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_ORIGINAL_WINDOW_ENABLED", "false");
    const resources = setup({ budgetWindowOriginal: true });
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        status: "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
        sourcePassageCount: 1,
        verifiedSourceReferenceCount: 1,
        queryOriginalWindowAdded: false,
        queryOriginalWindowBudgetFallback: true,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      const requestBytes = resources.generate.mock.calls[0]?.[0];
      const exactRequest = JSON.parse(
        Buffer.from(requestBytes).toString("utf8"),
      );
      expect(
        exactRequest.format.properties.statements.items.properties.citationId
          .enum,
      ).toEqual(["SECTION1"]);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("uses verified original bytes and returns only non-admitted claim diagnostics", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    const resources = setup();
    const app = Fastify({ logger: false });
    registerS2SourceDiscoveryWriterRoutes(
      app,
      resources.db,
      resources.store,
      resources.provider,
    );
    const result = await app.inject({
      method: "POST",
      url: "/v1/s2/source-discovery/generate-audit",
      payload: { packetId, packetHash, language: "en" },
    });
    expect(result.statusCode).toBe(200);
    const value = result.json();
    expect(value.status).toBe("SOURCE_WRITER_CLAIM_REVIEW_REQUIRED");
    expect(value.claimCount).toBe(1);
    expect(value.claimObservations[0].admitted).toBe(false);
    expect(value.claimReaderSupportCount).toBe(0);
    expect(value.questionSupportCount).toBe(0);
    expect(value.questionReaderCheckedCount).toBe(1);
    expect(value.questionAndClaimsReaderProposed).toBe(false);
    expect(value.claimObservations[0].claimSha256).toBe(hash("rustup."));
    expect(value.productionAdmission).toBe(false);
    expect(value.releaseGateAccepted).toBe(false);
    expect(value.rawOriginalBytesReverified).toBe(true);
    expect(JSON.stringify(value)).not.toContain("rustup.");
    expect(JSON.stringify(value)).not.toContain(raw);
    expect(resources.generate).toHaveBeenCalledTimes(1);
    expect(resources.store.get).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it("reuses the governed private review sink after verified SOURCE custody without exposing prose over HTTP", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_PRIVATE_REVIEW_CAPTURE_ENABLED", "true");
    const resources = setup();
    const sink = vi.fn(async () => {});
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
        undefined,
        sink,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        status: "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(sink).toHaveBeenCalledOnce();
      const sample = sink.mock
        .calls[0]![0] as import("../src/routes/s2-native-writer.js").S2PrivateShadowReviewSample;
      expect(sample.writer.answerText).toBe("rustup.");
      expect(sample.writer.statements).toEqual([
        { text: "rustup.", citationId: "SECTION1" },
      ]);
      expect(sample.passages[0]!.originalSourceText).toBe(raw);
      expect(sample.passages[0]!.sourceText).toBe(body);
      expect(sample.review).toMatchObject({
        sourceAnswerability: null,
        claimFaithfulness: null,
        independentReviewerIdentityVerified: false,
        semanticGoldVerified: false,
        releaseGateAccepted: false,
      });
      expect(JSON.stringify(response.json())).not.toContain("rustup.");
      expect(JSON.stringify(response.json())).not.toContain("Introduction");
      expect(resources.store.get).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("fails closed if private SOURCE review capture is required but unavailable", async () => {
    vi.stubEnv("AKP_S2_SOURCE_PRIVATE_REVIEW_CAPTURE_ENABLED", "true");
    const resources = setup();
    const app = Fastify({ logger: false });
    try {
      expect(() =>
        registerS2SourceDiscoveryWriterRoutes(
          app,
          resources.db,
          resources.store,
          resources.provider,
        ),
      ).toThrow("S2_SOURCE_PRIVATE_REVIEW_SINK_REQUIRED");
      const failing = Fastify({ logger: false });
      try {
        registerS2SourceDiscoveryWriterRoutes(
          failing,
          resources.db,
          resources.store,
          resources.provider,
          undefined,
          async () => {
            throw Error("PRIVATE_REVIEW_SINK_FAILURE");
          },
        );
        const response = await failing.inject({
          method: "POST",
          url: "/v1/s2/source-discovery/generate-audit",
          payload: { packetId, packetHash, language: "en" },
        });
        expect(response.json()).toMatchObject({
          status: "WITHHELD_PRIVATE_REVIEW_CAPTURE_FAILED",
          productionAdmission: false,
          releaseGateAccepted: false,
        });
        expect(JSON.stringify(response.json())).not.toContain("rustup.");
      } finally {
        await failing.close();
      }
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("feeds only literal neighboring ORIGINAL bytes into an opt-in bounded Writer window", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_ORIGINAL_WINDOW_ENABLED", "true");
    const resources = setup();
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        status: "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
        expandedOriginalWindowCount: 1,
        productionAdmission: false,
        releaseGateAccepted: false,
        rawOriginalBytesReverified: true,
      });
      expect(resources.generate).toHaveBeenCalledOnce();
      const serialized = Buffer.from(
        resources.generate.mock.calls[0]![0] as Uint8Array,
      ).toString("utf8");
      expect(serialized).toContain("Introduction");
      expect(serialized).toContain("rustup manages Rust versions");
      expect(serialized).toContain("Next");
      expect(JSON.stringify(response.json())).not.toContain("Introduction");
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("uses only verifiably original-bound passages when one RST projection is unmappable", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    const resources = setup({ secondUnmappable: true });
    const app = Fastify({ logger: false });
    registerS2SourceDiscoveryWriterRoutes(
      app,
      resources.db,
      resources.store,
      resources.provider,
    );
    const response = await app.inject({
      method: "POST",
      url: "/v1/s2/source-discovery/generate-audit",
      payload: { packetId, packetHash, language: "en" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
      sourcePassageCount: 1,
      unmappableSourceReferences: 1,
      productionAdmission: false,
      releaseGateAccepted: false,
      rawOriginalBytesReverified: true,
    });
    expect(resources.generate).toHaveBeenCalledOnce();
    expect(resources.store.get).toHaveBeenCalledTimes(3);
    await app.close();
  });

  it("never skips a missing original object even when another passage is valid", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    const resources = setup({ secondMissingOriginal: true });
    const app = Fastify({ logger: false });
    registerS2SourceDiscoveryWriterRoutes(
      app,
      resources.db,
      resources.store,
      resources.provider,
    );
    const response = await app.inject({
      method: "POST",
      url: "/v1/s2/source-discovery/generate-audit",
      payload: { packetId, packetHash, language: "en" },
    });
    expect(response.json()).toMatchObject({
      status: "WITHHELD_LITERAL_ORIGINAL_CUSTODY",
      modelInvoked: false,
      productionAdmission: false,
    });
    expect(resources.generate).not.toHaveBeenCalled();
    await app.close();
  });

  it("does not invoke Writer for transformed or corrupted SOURCE snippets", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    const resources = setup({ sourceBody: "invented transformed text" });
    const app = Fastify({ logger: false });
    registerS2SourceDiscoveryWriterRoutes(
      app,
      resources.db,
      resources.store,
      resources.provider,
    );
    const result = await app.inject({
      method: "POST",
      url: "/v1/s2/source-discovery/generate-audit",
      payload: { packetId, packetHash, language: "en" },
    });
    expect(result.json()).toMatchObject({
      status: "WITHHELD_LITERAL_ORIGINAL_CUSTODY",
      productionAdmission: false,
      modelInvoked: false,
    });
    expect(resources.generate).not.toHaveBeenCalled();
    await app.close();
  });

  it("withholds a response when the packet expires during model inference", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    const resources = setup({ revokeAfter: true });
    const app = Fastify({ logger: false });
    registerS2SourceDiscoveryWriterRoutes(
      app,
      resources.db,
      resources.store,
      resources.provider,
    );
    const result = await app.inject({
      method: "POST",
      url: "/v1/s2/source-discovery/generate-audit",
      payload: { packetId, packetHash, language: "en" },
    });
    expect(result.statusCode).toBe(409);
    expect(result.json().code).toBe("S2_SOURCE_CHANGED_AFTER_WRITER");
    expect(resources.generate).toHaveBeenCalledTimes(1);
    await app.close();
  });
});
