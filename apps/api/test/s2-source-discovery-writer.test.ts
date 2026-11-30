import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import type { ObjectStore } from "@akp/object-store";
import type { Postgres } from "@akp/postgres";
import type { QueryConditionedEvidenceVerifierInput } from "@akp/retrieval";
import { registerS2SourceDiscoveryWriterRoutes } from "../src/routes/s2-source-discovery-writer.js";
import type { S2AtomicWriterProvider } from "../src/s2-local-atomic-provider.js";
import { makeSyntheticHttpWriterResponse } from "../../../scripts/s2-esa/wp02f-synthetic-http-provider.mjs";
import { diagnoseClaimBindingSurface } from "../../../scripts/s2-esa/claim-binding-diagnostics.mjs";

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
// Distinct SOURCE document, not a second converted unit of the same original.
const secondSourceId = uuid(7);
const secondArtifactId = uuid(8);
const secondSourceBody = "Asha Venn calibrated module VM-37 on 10 March 2026.";
const secondRaw = "Introduction\n" + secondSourceBody + "\nNext";
const secondSha = hash(secondRaw);
const secondUnitSha = hash(secondSourceBody);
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
  secondDistinctSource?: boolean;
  packetQuestion?: string;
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
  const secondRef = params?.secondDistinctSource
    ? {
        ...mainRef,
        sourceId: secondSourceId,
        sourceArtifactId: secondArtifactId,
        sourceSha256: secondSha,
        markdownSha256: secondSha,
        unitKey: "unit-2",
        bodySha256: secondUnitSha,
        originalSpanSha256: secondUnitSha,
        locator: {
          startChar: "Introduction\n".length,
          endChar: "Introduction\n".length + secondSourceBody.length,
        },
      }
    : {
        ...mainRef,
        unitKey: "unit-2",
        bodySha256: hash(transformedBody),
        originalSpanSha256: hash(transformedBody),
      };
  const fixtureStored = {
    ...stored,
    packet: {
      ...packet,
      ...(params?.packetQuestion ? { query: params.packetQuestion } : {}),
      sourceDiscovery: {
        ...packet.sourceDiscovery,
        references:
          params?.secondUnmappable ||
          params?.secondMissingOriginal ||
          params?.secondDistinctSource
            ? [mainRef, secondRef]
            : [mainRef],
      },
    },
    request: {
      ...stored.request,
      ...(params?.packetQuestion ? { query: params.packetQuestion } : {}),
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
        const distinct = second && params?.secondDistinctSource === true;
        return {
          rows: [
            {
              source_id: distinct ? secondSourceId : sourceId,
              source_sha256: distinct ? secondSha : sha,
              source_object_key: "sha256/" + (distinct ? secondSha : sha),
              source_byte_size: String(
                Buffer.byteLength(distinct ? secondRaw : rawOriginal),
              ),
              source_media_type: params?.htmlOriginal
                ? "text/html; charset=utf-8"
                : "text/markdown",
              source_artifact_id: distinct ? secondArtifactId : artifactId,
              source_markdown_hash: distinct ? secondSha : hash(rawOriginal),
              vault_id: vaultId,
              unit_key: second ? "unit-2" : "unit-1",
              unit_type: "paragraph",
              heading_path: [],
              body: distinct
                ? secondSourceBody
                : second
                  ? transformedBody
                  : (params?.sourceBody ?? projected),
              body_sha256: distinct
                ? secondUnitSha
                : second
                  ? hash(transformedBody)
                  : unitHash,
              source_span_sha256: distinct
                ? secondUnitSha
                : second
                  ? hash(transformedBody)
                  : unitHash,
            },
          ],
        };
      }
      throw Error("Unexpected SQL");
    });
  const bytes = Buffer.from(rawOriginal, "utf8");
  let sourceLookups = 0;
  const store: ObjectStore = {
    exists: vi.fn(async (key: string) => {
      sourceLookups++;
      if (params?.secondMissingOriginal && sourceLookups === 2) return null;
      // ObjectStore.exists takes the content digest, not the object key.
      const isDistinct = params?.secondDistinctSource && key === secondSha;
      return {
        bucket: "raw",
        key: isDistinct ? "sha256/" + secondSha : "sha256/" + sha,
        sha256: isDistinct ? secondSha : sha,
        bytes: isDistinct ? Buffer.byteLength(secondRaw) : bytes.length,
      };
    }),
    get: vi.fn(async (ref: Parameters<ObjectStore["get"]>[0]) =>
      Readable.from([
        params?.secondDistinctSource && ref.sha256 === secondSha
          ? Buffer.from(secondRaw, "utf8")
          : bytes,
      ]),
    ),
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

  it("sends the effective statements-first canonical schema from the compiled evaluator, not just the opt-in flag", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED", "true");
    const resources = setup();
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
              statements: [{ text: "rustup.", citationId: "SECTION1" }],
              abstained: false,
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
        status: "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(resources.generate).toHaveBeenCalledTimes(1);
      const request = JSON.parse(
        Buffer.from(resources.generate.mock.calls[0]![0]).toString("utf8"),
      );
      expect(request.format.required).toEqual(["statements", "abstained"]);
      expect(Object.keys(request.format.properties)).toEqual([
        "statements",
        "abstained",
      ]);
      expect(response.body).not.toContain("rustup.");
      expect(response.body).not.toContain(raw);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("sends the effective source-faithful guidance via the compiled evaluator only when opted in", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_ANSWERABILITY_GUIDANCE_EVAL_ENABLED", "true");
    const resources = setup();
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
              statements: [{ text: "rustup.", citationId: "SECTION1" }],
              abstained: false,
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
      expect(response.json().status).toBe(
        "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
      );
      expect(resources.generate).toHaveBeenCalledTimes(1);
      const request = JSON.parse(
        Buffer.from(resources.generate.mock.calls[0]![0]).toString("utf8"),
      );
      expect(request.messages[1].content).toContain(
        "Source-faithful answerability check",
      );
      expect(Object.keys(request.format.properties)).toEqual([
        "abstained",
        "statements",
      ]);
      expect(response.body).not.toContain("rustup.");
      expect(response.body).not.toContain(raw);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("changes only native num_ctx on compact SOURCE opt-in while preserving original text, citations and non-admission", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED", "true");
    const captured: unknown[] = [];
    try {
      for (const [compact, expectedCtx] of [
        [false, 8192],
        [true, 4096],
      ] as const) {
        vi.stubEnv(
          "AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED",
          String(compact),
        );
        const resources = setup();
        resources.generate.mockResolvedValue(
          Buffer.from(
            JSON.stringify({
              done: true,
              done_reason: "stop",
              prompt_eval_count: 200,
              eval_count: 30,
              message: {
                role: "assistant",
                content: JSON.stringify({
                  statements: [{ text: "rustup.", citationId: "SECTION1" }],
                  abstained: false,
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
            status: "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
            productionAdmission: false,
            releaseGateAccepted: false,
          });
          expect(resources.generate).toHaveBeenCalledTimes(1);
          const request = JSON.parse(
            Buffer.from(resources.generate.mock.calls[0]![0]).toString("utf8"),
          );
          expect(request.options.num_ctx).toBe(expectedCtx);
          expect(request.options.num_predict).toBe(384);
          expect(Object.keys(request.format.properties)).toEqual([
            "statements",
            "abstained",
          ]);
          expect(response.body).not.toContain(raw);
          expect(response.body).not.toContain("rustup.");
          request.options.num_ctx = 0;
          captured.push(request);
        } finally {
          await app.close();
        }
      }
      expect(captured[1]).toEqual(captured[0]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("sends claims-only via compiled evaluator and keeps every claim review-only", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_CLAIMS_ONLY_EVAL_ENABLED", "true");
    const resources = setup();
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
        status: "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
        claimCount: 1,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      const request = JSON.parse(
        Buffer.from(resources.generate.mock.calls[0]![0]).toString("utf8"),
      );
      expect(request.format.required).toEqual(["statements"]);
      expect(Object.keys(request.format.properties)).toEqual(["statements"]);
      expect(response.body).not.toContain("rustup.");
      expect(response.body).not.toContain(raw);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });
  it("fails closed before inference when claims-only is mixed with another opt-in contract", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_CLAIMS_ONLY_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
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
        status: "WITHHELD_SOURCE_EVAL_CONTRACT_MISMATCH",
        modelInvoked: false,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(resources.generate).not.toHaveBeenCalled();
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

  it("G213 opt-in overlaps only question + one claim Reader without changing diagnostics or custody", async () => {
    const run = async (parallel: boolean) => {
      sourceScope.revalidate.mockResolvedValue(true);
      vi.stubEnv(
        "AKP_S2_SOURCE_PARALLEL_READER_EVAL_ENABLED",
        String(parallel),
      );
      let inFlight = 0;
      let highest = 0;
      const verify = vi.fn(
        async (_input: QueryConditionedEvidenceVerifierInput) => {
          inFlight++;
          highest = Math.max(highest, inFlight);
          await new Promise<void>((resolve) => setTimeout(resolve, 35));
          inFlight--;
          return {
            decision: "INSUFFICIENT" as const,
            reason: "synthetic test",
          };
        },
      );
      const resources = setup();
      const app = Fastify({ logger: false });
      try {
        registerS2SourceDiscoveryWriterRoutes(
          app,
          resources.db,
          resources.store,
          resources.provider,
          { id: "synthetic-parallel-reader", verify },
        );
        const response = await app.inject({
          method: "POST",
          url: "/v1/s2/source-discovery/generate-audit",
          payload: { packetId, packetHash, language: "en" },
        });
        expect(response.statusCode).toBe(200);
        expect(verify).toHaveBeenCalledTimes(2);
        expect(response.body).not.toContain(raw);
        expect(response.body).not.toContain("rustup.");
        return { highest, body: response.json() as Record<string, unknown> };
      } finally {
        await app.close();
        vi.unstubAllEnvs();
      }
    };
    const baseline = await run(false);
    const parallel = await run(true);
    expect(baseline.highest).toBe(1);
    expect(parallel.highest).toBe(2);
    for (const result of [baseline.body, parallel.body]) {
      expect(result).toMatchObject({
        status: "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
        questionReaderCheckedCount: 1,
        claimReaderSupportCount: 0,
        questionSupportCount: 0,
        questionAndClaimsReaderProposed: false,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
    }
    expect(parallel.body.claimObservations).toEqual(
      baseline.body.claimObservations,
    );
    expect(parallel.body.questionReaderObservations).toEqual(
      baseline.body.questionReaderObservations,
    );
  });

  it("G213 parallel Reader never retains output after midflight ACL revocation", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_PARALLEL_READER_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_PRIVATE_REVIEW_CAPTURE_ENABLED", "true");
    const resources = setup();
    const privateSink = vi.fn(async () => {});
    const verify = vi.fn(
      async (_input: QueryConditionedEvidenceVerifierInput) => {
        sourceScope.revalidate.mockResolvedValue(false);
        return { decision: "INSUFFICIENT" as const, reason: "revoked" };
      },
    );
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
        { id: "parallel-revoke", verify },
        privateSink,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        code: "S2_SOURCE_CHANGED_AFTER_READER",
      });
      expect(privateSink).not.toHaveBeenCalled();
      expect(response.body).not.toContain(raw);
      expect(response.body).not.toContain("rustup.");
    } finally {
      sourceScope.revalidate.mockResolvedValue(true);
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

  it("G232 composes two independently cited clauses without fabricating a model response", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_TWO_CLAUSE_COVERAGE_EVAL_ENABLED", "true");
    const question =
      "Which tool manages Rust versions and who calibrated module VM-37?";
    const resources = setup({
      secondDistinctSource: true,
      packetQuestion: question,
    });
    resources.generate.mockImplementation(async (requestBytes: Uint8Array) => {
      const nativeRequest = JSON.parse(
        new TextDecoder().decode(requestBytes),
      ) as {
        messages: { content: string }[];
      };
      const prompt = nativeRequest.messages[1]!.content;
      const first = prompt.includes(
        "Question (answer the original language):\n\nWhich tool manages Rust versions?",
      );
      const second = prompt.includes(
        "Question (answer the original language):\n\nwho calibrated module VM-37?",
      );
      if (first === second) throw Error("G232_UNEXPECTED_MODEL_QUERY");
      return Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 200,
          eval_count: 20,
          message: {
            role: "assistant",
            content: JSON.stringify({
              statements: first
                ? [{ text: body, citationId: "SECTION1" }]
                : [{ text: secondSourceBody, citationId: "SECTION2" }],
              abstained: false,
            }),
          },
        }),
      );
    });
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
        claimCount: 2,
        nativeModelCallCount: 2,
        compositeCoverageMode: "TWO_EXPLICIT_CLAUSES_DEV",
        deterministicClauseAssembly: true,
        allExplicitClausesStructurallyCited: true,
        productionAdmission: false,
        releaseGateAccepted: false,
        claimObservations: [
          {
            citationSha256: hash("SECTION1:" + artifactId + ":unit-1"),
            admitted: false,
          },
          {
            citationSha256: hash("SECTION2:" + secondArtifactId + ":unit-2"),
            admitted: false,
          },
        ],
      });
      expect(resources.generate).toHaveBeenCalledTimes(2);
      expect(result.body).not.toContain(body);
      expect(result.body).not.toContain(secondSourceBody);
      expect(result.body).not.toContain(raw);
      expect(result.body).not.toContain(secondRaw);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("G232 withholds both clauses when the second model call abstains", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_TWO_CLAUSE_COVERAGE_EVAL_ENABLED", "true");
    const resources = setup({
      secondDistinctSource: true,
      packetQuestion:
        "Which tool manages Rust versions and who calibrated module VM-37?",
    });
    let calls = 0;
    resources.generate.mockImplementation(async () => {
      const first = ++calls === 1;
      return Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 200,
          eval_count: 20,
          message: {
            role: "assistant",
            content: JSON.stringify({
              statements: first ? [{ text: body, citationId: "SECTION1" }] : [],
              abstained: !first,
            }),
          },
        }),
      );
    });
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
        status: "WITHHELD_SOURCE_COMPOSITE_CLAUSE_INCOMPLETE",
        modelInvoked: true,
        completedClauseCount: 1,
        clauseCount: 2,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(resources.generate).toHaveBeenCalledTimes(2);
      expect(result.body).not.toContain(body);
      expect(result.body).not.toContain(secondSourceBody);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("G232 stops before the second LLM call if SOURCE authorization is revoked after the first", async () => {
    sourceScope.revalidate.mockReset();
    sourceScope.revalidate.mockResolvedValueOnce(true);
    sourceScope.revalidate.mockResolvedValue(false);
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_TWO_CLAUSE_COVERAGE_EVAL_ENABLED", "true");
    const resources = setup({
      secondDistinctSource: true,
      packetQuestion:
        "Which tool manages Rust versions and who calibrated module VM-37?",
    });
    resources.generate.mockResolvedValue(
      Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 200,
          eval_count: 20,
          message: {
            role: "assistant",
            content: JSON.stringify({
              statements: [{ text: body, citationId: "SECTION1" }],
              abstained: false,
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
      expect(result.statusCode).toBe(409);
      expect(result.json()).toEqual({ code: "S2_SOURCE_CHANGED_AFTER_WRITER" });
      expect(resources.generate).toHaveBeenCalledTimes(1);
      expect(result.body).not.toContain(body);
      expect(result.body).not.toContain(secondSourceBody);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
      sourceScope.revalidate.mockReset();
      sourceScope.revalidate.mockResolvedValue(true);
    }
  });

  it("G232 changes no default request without the explicit coverage flag", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_TWO_CLAUSE_COVERAGE_EVAL_ENABLED", "false");
    const resources = setup({
      secondDistinctSource: true,
      packetQuestion:
        "Which tool manages Rust versions and who calibrated module VM-37?",
    });
    resources.generate.mockResolvedValue(
      Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 200,
          eval_count: 20,
          message: {
            role: "assistant",
            content: JSON.stringify({
              statements: [{ text: body, citationId: "SECTION1" }],
              abstained: false,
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
      expect(result.json()).not.toHaveProperty("compositeCoverageMode");
      expect(resources.generate).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("G244 refuses a second clause when the SOURCE grant is revoked after the first model call", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_TWO_CLAUSE_COVERAGE_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_CLAUSE_FIRST_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED", "true");
    const resources = setup({
      secondDistinctSource: true,
      packetQuestion:
        "Which tool manages Rust versions and tools and who calibrated module VM-37?",
    });
    resources.generate.mockImplementation(async () => {
      sourceScope.revalidate.mockResolvedValue(false);
      return Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 200,
          eval_count: 20,
          message: {
            role: "assistant",
            content: JSON.stringify({
              statements: [{ text: body, citationId: "SECTION1" }],
              abstained: false,
            }),
          },
        }),
      );
    });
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
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        code: "S2_SOURCE_CHANGED_AFTER_WRITER",
      });
      expect(resources.generate).toHaveBeenCalledTimes(1);
      expect(response.body).not.toContain(body);
      expect(response.body).not.toContain(secondSourceBody);
      expect(response.body).not.toContain(raw);
    } finally {
      sourceScope.revalidate.mockResolvedValue(true);
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("G244 refuses a second clause when the other original disappears after first inference", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_TWO_CLAUSE_COVERAGE_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_CLAUSE_FIRST_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED", "true");
    const resources = setup({
      secondDistinctSource: true,
      packetQuestion:
        "Which tool manages Rust versions and tools and who calibrated module VM-37?",
    });
    let originalRevoked = false;
    vi.mocked(resources.store.get).mockImplementation(
      async (ref: Parameters<ObjectStore["get"]>[0]) => {
        if (originalRevoked && ref.sha256 === secondSha)
          throw Error("G244_SECOND_ORIGINAL_WITHDRAWN");
        return Readable.from([
          Buffer.from(ref.sha256 === secondSha ? secondRaw : raw, "utf8"),
        ]);
      },
    );
    resources.generate.mockImplementation(async () => {
      originalRevoked = true;
      return Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 200,
          eval_count: 20,
          message: {
            role: "assistant",
            content: JSON.stringify({
              statements: [{ text: body, citationId: "SECTION1" }],
              abstained: false,
            }),
          },
        }),
      );
    });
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
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        code: "S2_SOURCE_CHANGED_AFTER_WRITER",
      });
      expect(resources.generate).toHaveBeenCalledTimes(1);
      expect(response.body).not.toContain(body);
      expect(response.body).not.toContain(secondSourceBody);
      expect(response.body).not.toContain(secondRaw);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("G241 reorders clause-specific original passages yet retains stable SECTION citations, ACL and withholding", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_TWO_CLAUSE_COVERAGE_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_CLAUSE_FIRST_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED", "true");
    const question =
      "Which tool manages Rust versions and tools and who calibrated module VM-37?";
    const resources = setup({
      secondDistinctSource: true,
      packetQuestion: question,
    });
    const native = (text: string, citationId: string) =>
      Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 200,
          eval_count: 25,
          message: {
            role: "assistant",
            content: JSON.stringify({
              statements: [{ text, citationId }],
              abstained: false,
            }),
          },
        }),
      );
    resources.generate
      .mockResolvedValueOnce(native(body, "SECTION1"))
      .mockResolvedValueOnce(native(secondSourceBody, "SECTION2"));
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
        compositeCoverageMode: "TWO_EXPLICIT_CLAUSES_DEV",
        deterministicClauseAssembly: true,
        nativeModelCallCount: 2,
        claimCount: 2,
        productionAdmission: false,
        releaseGateAccepted: false,
        claimObservations: [
          {
            citationSha256: hash("SECTION1:" + artifactId + ":unit-1"),
            admitted: false,
          },
          {
            citationSha256: hash("SECTION2:" + secondArtifactId + ":unit-2"),
            admitted: false,
          },
        ],
      });
      expect(resources.generate).toHaveBeenCalledTimes(2);
      const requests = resources.generate.mock.calls.map(
        ([bytes]) =>
          JSON.parse(Buffer.from(bytes).toString("utf8")) as {
            messages: Array<{ content: string }>;
          },
      );
      const first = requests[0]!.messages[1]!.content;
      const second = requests[1]!.messages[1]!.content;
      expect(first.indexOf(body)).toBeLessThan(first.indexOf(secondSourceBody));
      expect(second.indexOf(secondSourceBody)).toBeLessThan(
        second.indexOf(body),
      );
      // Neither the SQL reader nor the public route can reassign the original.
      expect(first).toContain('"id":"SECTION1"');
      expect(second).toContain('"id":"SECTION2"');
      expect(sourceScope.revalidate).toHaveBeenCalled();
      for (const secret of [body, raw, secondSourceBody, secondRaw]) {
        expect(result.body).not.toContain(secret);
      }
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("G233 composes two complete clauses from two original documents without granting citation authority", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_TWO_CLAUSE_COVERAGE_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED", "true");
    const query =
      "Which tool manages Rust versions and tools and who calibrated module VM-37?";
    const resources = setup({
      secondDistinctSource: true,
      packetQuestion: query,
    });
    const nativeResponse = (
      statements: { text: string; citationId: string }[],
      abstained = false,
    ) =>
      Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 250,
          eval_count: 25,
          message: {
            role: "assistant",
            content: JSON.stringify({
              statements,
              abstained,
            }),
          },
        }),
      );
    resources.generate
      .mockResolvedValueOnce(
        nativeResponse([{ text: body, citationId: "SECTION1" }]),
      )
      .mockResolvedValueOnce(
        nativeResponse([{ text: secondSourceBody, citationId: "SECTION2" }]),
      );
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
      );
      const res = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        status: "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
        compositeCoverageMode: "TWO_EXPLICIT_CLAUSES_DEV",
        deterministicClauseAssembly: true,
        nativeModelCallCount: 2,
        claimCount: 2,
        sourcePassageCount: 2,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(resources.generate).toHaveBeenCalledTimes(2);
      const requests = resources.generate.mock.calls.map(([bytes]) =>
        JSON.parse(Buffer.from(bytes).toString("utf8")),
      );
      expect(requests[0].messages[1].content).toContain(body);
      expect(requests[0].messages[1].content).toContain(secondSourceBody);
      expect(requests[1].messages[1].content).toContain(body);
      expect(requests[1].messages[1].content).toContain(secondSourceBody);
      // Same system instruction and same frozen SOURCE; only the user's
      // question changes between the two independent model requests.
      expect(requests[0].messages[1].content).toContain(
        "Which tool manages Rust versions and tools?",
      );
      expect(requests[1].messages[1].content).toContain(
        "who calibrated module VM-37?",
      );
      expect(requests[0].messages[1].content).not.toEqual(
        requests[1].messages[1].content,
      );
      for (const secret of [body, raw, secondSourceBody, secondRaw])
        expect(res.body).not.toContain(secret);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("G233 withholds the entire composite if second clause abstains and never promotes partial output", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_TWO_CLAUSE_COVERAGE_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED", "true");
    const query =
      "Which tool manages Rust versions and tools and who calibrated module VM-37?";
    const resources = setup({
      secondDistinctSource: true,
      packetQuestion: query,
    });
    const pack = (
      statements: { text: string; citationId: string }[],
      abstained: boolean,
    ) =>
      Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 250,
          eval_count: 24,
          message: {
            role: "assistant",
            content: JSON.stringify({ statements, abstained }),
          },
        }),
      );
    resources.generate
      .mockResolvedValueOnce(
        pack([{ text: body, citationId: "SECTION1" }], false),
      )
      .mockResolvedValueOnce(pack([], true));
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
      );
      const res = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        status: "WITHHELD_SOURCE_COMPOSITE_CLAUSE_INCOMPLETE",
        modelInvoked: true,
        completedClauseCount: 1,
        clauseCount: 2,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(resources.generate).toHaveBeenCalledTimes(2);
      expect(res.body).not.toContain(body);
      expect(res.body).not.toContain(secondSourceBody);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("G225 binds two distinct original SOURCE documents to separate claims and citations, never admission", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED", "true");
    const resources = setup({ secondDistinctSource: true });
    resources.generate.mockResolvedValue(
      Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 200,
          eval_count: 32,
          message: {
            role: "assistant",
            content: JSON.stringify({
              statements: [
                { text: body, citationId: "SECTION1" },
                { text: secondSourceBody, citationId: "SECTION2" },
              ],
              abstained: false,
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
        sourcePassageCount: 2,
        verifiedSourceReferenceCount: 2,
        claimCount: 2,
        productionAdmission: false,
        releaseGateAccepted: false,
        claimObservations: [
          {
            citationSha256: hash("SECTION1:" + artifactId + ":unit-1"),
            admitted: false,
          },
          {
            citationSha256: hash("SECTION2:" + secondArtifactId + ":unit-2"),
            admitted: false,
          },
        ],
      });
      const requestBytes = resources.generate.mock.calls[0]?.[0];
      const providerRequest = JSON.parse(
        Buffer.from(requestBytes).toString("utf8"),
      );
      expect(providerRequest.options.num_ctx).toBe(4096);
      expect(
        providerRequest.format.properties.statements.items.properties.citationId
          .enum,
      ).toEqual(["SECTION1", "SECTION2"]);
      expect(providerRequest.messages[1].content).toContain(body);
      expect(providerRequest.messages[1].content).toContain(secondSourceBody);
      // Public diagnostics must never include one original or either claim.
      for (const secret of [body, raw, secondSourceBody, secondRaw])
        expect(result.body).not.toContain(secret);
      expect(resources.generate).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("G225 fails closed when only the second original disappears after inference", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
    vi.stubEnv("AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED", "true");
    const resources = setup({ secondDistinctSource: true });
    let secondOriginalRevoked = false;
    vi.mocked(resources.store.get).mockImplementation(
      async (ref: Parameters<ObjectStore["get"]>[0]) => {
        if (secondOriginalRevoked && ref.sha256 === secondSha)
          throw Error("SOURCE_SECOND_ORIGINAL_REVOKED");
        return Readable.from([
          Buffer.from(ref.sha256 === secondSha ? secondRaw : raw, "utf8"),
        ]);
      },
    );
    resources.generate.mockImplementation(async () => {
      secondOriginalRevoked = true;
      return Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 200,
          eval_count: 30,
          message: {
            role: "assistant",
            content: JSON.stringify({
              statements: [
                { text: body, citationId: "SECTION1" },
                { text: secondSourceBody, citationId: "SECTION2" },
              ],
              abstained: false,
            }),
          },
        }),
      );
    });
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
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        code: "S2_SOURCE_CHANGED_AFTER_WRITER",
      });
      expect(resources.generate).toHaveBeenCalledOnce();
      expect(response.body).not.toContain(body);
      expect(response.body).not.toContain(secondSourceBody);
      expect(response.body).not.toContain(secondRaw);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("compact SOURCE refuses oversized literal passages without truncation or model invocation", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED", "true");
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
        status: "WITHHELD_SOURCE_CONTEXT_BUDGET",
        modelInvoked: false,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(resources.generate).not.toHaveBeenCalled();
      expect(response.body).not.toContain("rustup.");
      expect(response.body).not.toContain(raw);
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

  it("compact SOURCE rejects a revoked grant AFTER model inference without exposing generated text", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED", "true");
    const resources = setup();
    resources.generate.mockImplementation(async () => {
      // The grant is revoked during inference, before the route revalidates.
      sourceScope.revalidate.mockResolvedValue(false);
      return Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 200,
          eval_count: 23,
          message: {
            role: "assistant",
            content: JSON.stringify({
              answerText: "rustup.",
              statements: [{ text: "rustup.", citationId: "SECTION1" }],
              abstained: false,
            }),
          },
        }),
      );
    });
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
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        code: "S2_SOURCE_CHANGED_AFTER_WRITER",
      });
      expect(resources.generate).toHaveBeenCalledTimes(1);
      expect(response.body).not.toContain("rustup.");
      expect(response.body).not.toContain(raw);
    } finally {
      sourceScope.revalidate.mockResolvedValue(true);
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("G15 native shadow requires an explicitly configured private sink", async () => {
    vi.stubEnv("AKP_S2_SOURCE_NATIVE_LEXICAL_SHADOW_ENABLED", "true");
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
      ).toThrow("S2_NATIVE_LEXICAL_SHADOW_SINK_REQUIRED");
      expect(resources.generate).not.toHaveBeenCalled();
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("G15 opt-in shadow captures only source-bound metadata and keeps Writer request unchanged", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_QUERY_WINDOW_EVAL_ENABLED", "false");
    vi.stubEnv("AKP_S2_SOURCE_NATIVE_LEXICAL_SHADOW_ENABLED", "false");
    const baseline = setup({ questionWindowOriginal: true });
    const appBefore = Fastify({ logger: false });
    registerS2SourceDiscoveryWriterRoutes(
      appBefore,
      baseline.db,
      baseline.store,
      baseline.provider,
    );
    let baselineBody: Uint8Array;
    let baselineStatus: string;
    try {
      const response = await appBefore.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(200);
      baselineStatus = response.json().status as string;
      baselineBody = Buffer.from(baseline.generate.mock.calls[0]![0]);
    } finally {
      await appBefore.close();
    }
    vi.stubEnv("AKP_S2_SOURCE_NATIVE_LEXICAL_SHADOW_ENABLED", "true");
    const shadow = setup({ questionWindowOriginal: true });
    const sink = vi.fn(async (_observation: unknown) => {});
    const appAfter = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        appAfter,
        shadow.db,
        shadow.store,
        shadow.provider,
        undefined,
        undefined,
        sink,
      );
      const response = await appAfter.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().status).toBe(baselineStatus);
      expect(response.json()).toMatchObject({
        productionAdmission: false,
        releaseGateAccepted: false,
        sourcePassageCount: 1,
        queryOriginalWindowAdded: false,
      });
      expect(Buffer.from(shadow.generate.mock.calls[0]![0])).toEqual(
        baselineBody,
      );
      expect(sink).toHaveBeenCalledOnce();
      const metric = sink.mock.calls[0]![0] as Record<string, unknown>;
      expect(metric).toMatchObject({
        schemaVersion: "akp.s2.source-native-lexical-shadow.v1",
        verifiedSourceReferences: 1,
        originalOnly: true,
        candidateOnly: true,
        sourceAuthorizationRecheckedAfterModel: true,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(metric.caseSha256).toBe(hash("en\0" + packet.query));
      expect(Object.keys(metric).sort()).toEqual(
        [
          "candidateOnly",
          "caseSha256",
          "humanClaimGoldVerified",
          "originalOnly",
          "productionAdmission",
          "releaseGateAccepted",
          "schemaVersion",
          "selectedCandidateSha256",
          "selectedDistinctTerms",
          "sourceAuthorizationRecheckedAfterModel",
          "sourceWindowCandidateCount",
          "verifiedSourceReferences",
        ].sort(),
      );
      expect(JSON.stringify(metric)).not.toContain(raw);
      expect(JSON.stringify(metric)).not.toContain(packet.query);
      expect(response.body).not.toContain("selectedCandidateSha256");
      expect(response.body).not.toContain("sourceWindowCandidateCount");
      expect(shadow.query).toHaveBeenCalled();
      expect(shadow.store.get).toHaveBeenCalled();
    } finally {
      await appAfter.close();
      vi.unstubAllEnvs();
    }
  });

  it("G15 native shadow never captures when SOURCE packet revoked during Writer inference", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_NATIVE_LEXICAL_SHADOW_ENABLED", "true");
    const resources = setup({ revokeAfter: true });
    const sink = vi.fn(async (_observation: unknown) => {});
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
        undefined,
        undefined,
        sink,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe("S2_SOURCE_CHANGED_AFTER_WRITER");
      expect(sink).not.toHaveBeenCalled();
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("G15 native shadow never captures tampered original content", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_NATIVE_LEXICAL_SHADOW_ENABLED", "true");
    const resources = setup({ sourceBody: "invented source projection" });
    const sink = vi.fn(async (_observation: unknown) => {});
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
        undefined,
        undefined,
        sink,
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
      expect(sink).not.toHaveBeenCalled();
      expect(resources.generate).not.toHaveBeenCalled();
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("G15 private sink failure withholds rather than returning privileged text", async () => {
    sourceScope.revalidate.mockResolvedValue(true);
    vi.stubEnv("AKP_S2_SOURCE_NATIVE_LEXICAL_SHADOW_ENABLED", "true");
    const resources = setup();
    const sink = vi.fn(async (_observation: unknown) => {
      throw new Error("SYNTHETIC_SINK_UNAVAILABLE");
    });
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
        undefined,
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
        status: "WITHHELD_PRIVATE_NATIVE_SHADOW_CAPTURE_FAILED",
        modelInvoked: true,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(sink).toHaveBeenCalledOnce();
      expect(response.body).not.toContain(raw);
      expect(response.body).not.toContain(packet.query);
      expect(response.body).not.toContain("SYNTHETIC_SINK_UNAVAILABLE");
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });
});

describe("G25 live SOURCE shadow is an opt-in, non-admitting HTTP observation", () => {
  const reviewers = () => [
    {
      modelFamily: "model-alpha",
      modelDigestSha256: hash("alpha-model"),
      config: {
        questionRelevanceProbe: {
          id: "alpha-question@1",
          verify: async () => ({
            decision: "INSUFFICIENT" as const,
            reason: "QUESTION_UNCERTAIN",
          }),
        },
        claimEntailmentProbe: {
          id: "alpha-claim@1",
          verify: async () => ({
            decision: "INSUFFICIENT" as const,
            reason: "CLAIM_UNCERTAIN",
          }),
        },
      },
    },
    {
      modelFamily: "model-beta",
      modelDigestSha256: hash("beta-model"),
      config: {
        questionRelevanceProbe: {
          id: "beta-question@1",
          verify: async () => ({
            decision: "INSUFFICIENT" as const,
            reason: "QUESTION_UNCERTAIN",
          }),
        },
        claimEntailmentProbe: {
          id: "beta-claim@1",
          verify: async () => ({
            decision: "INSUFFICIENT" as const,
            reason: "CLAIM_UNCERTAIN",
          }),
        },
      },
    },
  ];

  it("leaves default response unchanged when shadow flag is off", async () => {
    vi.stubEnv("AKP_S2_G25_LIVE_SOURCE_SHADOW_ENABLED", "false");
    sourceScope.revalidate.mockResolvedValue(true);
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
      expect(response.json()).not.toHaveProperty("g25ShadowStatus");
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("refuses to enable G25 without pinned models and private sink", async () => {
    vi.stubEnv("AKP_S2_G25_LIVE_SOURCE_SHADOW_ENABLED", "true");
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
      ).toThrow(
        "S2_G25_LIVE_SOURCE_SHADOW_REQUIRES_PINNED_MODELS_AND_PRIVATE_SINK",
      );
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("binds G25 to current SOURCE custody and sends only private aggregate observations", async () => {
    vi.stubEnv("AKP_S2_G25_LIVE_SOURCE_SHADOW_ENABLED", "true");
    sourceScope.revalidate.mockResolvedValue(true);
    const resources = setup();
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
              answerText: body,
              abstained: false,
              statements: [{ text: body, citationId: "SECTION1" }],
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
        undefined,
        undefined,
        reviewers(),
        sink,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(response.json()).toMatchObject({
        status: "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
        g25ShadowStatus: "WITHHELD_SEMANTIC_VETO",
      });
      expect(sink, response.body).toHaveBeenCalledTimes(1);
      expect(sourceScope.revalidate.mock.calls.length).toBeGreaterThanOrEqual(
        3,
      );
      expect(sink.mock.calls[0]![0]).toMatchObject({
        sourcePermissionReauthenticatedByRealHttp: false,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(JSON.stringify(sink.mock.calls[0]![0])).not.toContain(raw);
      expect(JSON.stringify(sink.mock.calls[0]![0])).not.toContain(body);
      expect(response.body).not.toContain(body);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });
});

describe("G25 source revocation during semantic inference", () => {
  function validOriginalBoundWriter(resources: ReturnType<typeof setup>) {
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
              answerText: body,
              abstained: false,
              statements: [{ text: body, citationId: "SECTION1" }],
            }),
          },
        }),
      ),
    );
  }
  const semanticReviewers = (onQuestion: () => void) =>
    ["model-alpha", "model-beta"].map((family) => ({
      modelFamily: family,
      modelDigestSha256: hash(family),
      config: {
        questionRelevanceProbe: {
          id: family + "-question@1",
          verify: async () => {
            onQuestion();
            return { decision: "INSUFFICIENT" as const, reason: "UNCERTAIN" };
          },
        },
        claimEntailmentProbe: {
          id: family + "-claim@1",
          verify: async () => ({
            decision: "INSUFFICIENT" as const,
            reason: "UNCERTAIN",
          }),
        },
      },
    }));

  it("returns 409 without private capture when a grant is revoked during G25", async () => {
    vi.stubEnv("AKP_S2_G25_LIVE_SOURCE_SHADOW_ENABLED", "true");
    sourceScope.revalidate.mockResolvedValue(true);
    const resources = setup();
    validOriginalBoundWriter(resources);
    const privateSink = vi.fn(async (_result: unknown) => {});
    const models = semanticReviewers(() =>
      sourceScope.revalidate.mockResolvedValue(false),
    );
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
        undefined,
        undefined,
        undefined,
        models,
        privateSink,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        code: "S2_SOURCE_CHANGED_DURING_G25_SHADOW",
      });
      expect(privateSink).not.toHaveBeenCalled();
      expect(response.body).not.toContain(body);
      expect(response.body).not.toContain(raw);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it("returns 409 when immutable original bytes change after semantic precheck", async () => {
    vi.stubEnv("AKP_S2_G25_LIVE_SOURCE_SHADOW_ENABLED", "true");
    sourceScope.revalidate.mockResolvedValue(true);
    const resources = setup();
    validOriginalBoundWriter(resources);
    let rawReads = 0;
    vi.mocked(resources.store.get).mockImplementation(async () => {
      rawReads++;
      return Readable.from([
        rawReads >= 4 ? Buffer.from("replaced raw object") : Buffer.from(raw),
      ]);
    });
    const privateSink = vi.fn(async (_result: unknown) => {});
    const app = Fastify({ logger: false });
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
        undefined,
        undefined,
        undefined,
        semanticReviewers(() => {}),
        privateSink,
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      expect(rawReads).toBeGreaterThanOrEqual(4);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        code: "S2_SOURCE_CHANGED_DURING_G25_SHADOW",
      });
      expect(privateSink).not.toHaveBeenCalled();
      expect(response.body).not.toContain(raw);
      expect(response.body).not.toContain(body);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  // WP01: deterministic authorization/custody race tests. In-process HTTP
  // injection with a mocked PostgreSQL/object-store fixture, NOT a real DB
  // revocation or a production rollout.
  it("WP01 withholds before inference when SOURCE authority has already been revoked", async () => {
    sourceScope.revalidate.mockReset();
    sourceScope.revalidate.mockResolvedValue(false);
    const resources = setup();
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
      expect(result.statusCode).toBe(409);
      expect(result.json()).toEqual({
        code: "S2_SOURCE_CURRENT_CUSTODY_FAILED",
      });
      expect(resources.generate).not.toHaveBeenCalled();
      expect(result.body).not.toContain(raw);
      expect(result.body).not.toContain(body);
    } finally {
      sourceScope.revalidate.mockReset();
      sourceScope.revalidate.mockResolvedValue(true);
      await app.close();
    }
  });

  it("WP01 blocks a pending Writer result after grant revocation while inference is suspended", async () => {
    sourceScope.revalidate.mockReset();
    sourceScope.revalidate.mockResolvedValue(true);
    const resources = setup();
    let signalStarted: () => void = () => {
      throw Error("WP01_PROVIDER_START_NOT_READY");
    };
    let finishProvider: (response: Uint8Array) => void = () => {
      throw Error("WP01_PROVIDER_RELEASE_NOT_READY");
    };
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const providerPending = new Promise<Uint8Array>((resolve) => {
      finishProvider = resolve;
    });
    resources.generate.mockImplementation(async () => {
      signalStarted();
      return providerPending;
    });
    const app = Fastify({ logger: false });
    let resolved = false;
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
      );
      const inFlight = app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      await started;
      expect(resources.generate).toHaveBeenCalledTimes(1);
      sourceScope.revalidate.mockResolvedValue(false);
      finishProvider(
        Buffer.from(
          JSON.stringify({
            done: true,
            done_reason: "stop",
            prompt_eval_count: 200,
            eval_count: 22,
            message: {
              role: "assistant",
              content: JSON.stringify({
                statements: [
                  {
                    text: "EXPLICIT_WP01_PRIVATE_MODEL_TEXT",
                    citationId: "SECTION1",
                  },
                ],
                abstained: false,
              }),
            },
          }),
        ),
      );
      resolved = true;
      const result = await inFlight;
      expect(result.statusCode).toBe(409);
      expect(result.json()).toEqual({
        code: "S2_SOURCE_CHANGED_AFTER_WRITER",
      });
      expect(sourceScope.revalidate).toHaveBeenCalledTimes(2);
      expect(result.body).not.toContain("EXPLICIT_WP01_PRIVATE_MODEL_TEXT");
      expect(result.body).not.toContain(raw);
      expect(result.body).not.toContain(body);
    } finally {
      if (!resolved) finishProvider(new Uint8Array());
      sourceScope.revalidate.mockReset();
      sourceScope.revalidate.mockResolvedValue(true);
      await app.close();
    }
  });

  it("WP01 blocks a pending Writer result when immutable original bytes change while inference is suspended", async () => {
    sourceScope.revalidate.mockReset();
    sourceScope.revalidate.mockResolvedValue(true);
    const resources = setup();
    let originalCurrent = true;
    let sourceReadCount = 0;
    vi.mocked(resources.store.get).mockImplementation(async () => {
      sourceReadCount++;
      return Readable.from([
        originalCurrent
          ? Buffer.from(raw)
          : Buffer.from("WP01_TAMPERED_ORIGINAL_SOURCE_BYTES"),
      ]);
    });
    let signalStarted: () => void = () => {
      throw Error("WP01_PROVIDER_START_NOT_READY");
    };
    let finishProvider: (response: Uint8Array) => void = () => {
      throw Error("WP01_PROVIDER_RELEASE_NOT_READY");
    };
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const providerPending = new Promise<Uint8Array>((resolve) => {
      finishProvider = resolve;
    });
    resources.generate.mockImplementation(async () => {
      signalStarted();
      return providerPending;
    });
    const app = Fastify({ logger: false });
    let resolved = false;
    try {
      registerS2SourceDiscoveryWriterRoutes(
        app,
        resources.db,
        resources.store,
        resources.provider,
      );
      const inFlight = app.inject({
        method: "POST",
        url: "/v1/s2/source-discovery/generate-audit",
        payload: { packetId, packetHash, language: "en" },
      });
      await started;
      expect(sourceReadCount).toBeGreaterThanOrEqual(1);
      originalCurrent = false;
      finishProvider(
        Buffer.from(
          JSON.stringify({
            done: true,
            done_reason: "stop",
            prompt_eval_count: 200,
            eval_count: 22,
            message: {
              role: "assistant",
              content: JSON.stringify({
                statements: [
                  {
                    text: "WP01_SOURCE_PRIVATE_OUTPUT",
                    citationId: "SECTION1",
                  },
                ],
                abstained: false,
              }),
            },
          }),
        ),
      );
      resolved = true;
      const result = await inFlight;
      expect(result.statusCode).toBe(409);
      expect(result.json()).toEqual({
        code: "S2_SOURCE_CHANGED_AFTER_WRITER",
      });
      expect(sourceReadCount).toBeGreaterThanOrEqual(2);
      expect(resources.generate).toHaveBeenCalledTimes(1);
      expect(result.body).not.toContain("WP01_SOURCE_PRIVATE_OUTPUT");
      expect(result.body).not.toContain("WP01_TAMPERED_ORIGINAL_SOURCE_BYTES");
      expect(result.body).not.toContain(raw);
      expect(result.body).not.toContain(body);
    } finally {
      if (!resolved) finishProvider(new Uint8Array());
      sourceScope.revalidate.mockReset();
      sourceScope.revalidate.mockResolvedValue(true);
      await app.close();
    }
  });

  // WP02F-H: exercise the real Fastify Writer HTTP route with the same
  // isolated synthetic provider used by WP02F. This is a MOCK DB / MOCK
  // authorization / in-process HTTP bridge; not a live PostgreSQL gate.
  for (const [
    ordinal,
    kind,
    publicStatus,
    expectedReason,
    diagnosticExpected,
  ] of [
    [
      0,
      "VALID_ACTOR_CITED",
      "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
      null,
      [0, 0, 0],
    ],
    [
      1,
      "UNKNOWN_CITATION",
      "WITHHELD_SOURCE_WRITER_OUTPUT",
      "CLAIM_CITATION_UNAUTHORIZED",
      [1, 0, 0],
    ],
    [
      2,
      "ACTOR_OMITTED",
      "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
      null,
      [0, 1, 0],
    ],
    [
      3,
      "MALFORMED_CITATION_TYPE",
      "WITHHELD_SOURCE_WRITER_OUTPUT",
      null,
      [0, 0, 1],
    ],
    [
      4,
      "INVALID_JSON",
      "WITHHELD_SOURCE_WRITER_OUTPUT",
      "OUTPUT_NOT_JSON",
      null,
    ],
    [
      5,
      "MIXED_CITATION_AND_ACTOR",
      "WITHHELD_SOURCE_WRITER_OUTPUT",
      "CLAIM_CITATION_UNAUTHORIZED",
      [1, 1, 0],
    ],
    [6, "EXACT_ABSTENTION", "SOURCE_WRITER_ABSTAINED", null, [0, 0, 0]],
    [
      7,
      "ACTOR_PRESENT_NEGATED_RELATION",
      "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
      null,
      [0, 0, 0],
    ],
  ] as const) {
    it(
      "WP02F-H actual in-process HTTP Writer classifies " +
        kind +
        " without admitting SOURCE",
      async () => {
        sourceScope.revalidate.mockReset();
        sourceScope.revalidate.mockResolvedValue(true);
        vi.stubEnv("AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED", "true");
        vi.stubEnv("AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED", "true");
        vi.stubEnv("AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED", "true");
        const resources = setup();
        // This fixture is public, fictional unit-test text; it is NOT G29.
        const documentKey = hash("WP02F-H:" + sourceSha);
        const sectionToDocument = new Map([["SECTION1", documentKey]]);
        const sourceActorByDocument = new Map([
          [documentKey, body.split(" ")[0]!],
        ]);
        let injectedKind: string | null = null;
        let parsedReasons: ReturnType<
          typeof diagnoseClaimBindingSurface
        > | null = null;
        resources.generate.mockImplementation(
          async (requestBytes: Uint8Array) => {
            const injected = makeSyntheticHttpWriterResponse({
              requestBytes,
              sectionToDocument,
              sourceActorByDocument,
              callOrdinal: ordinal,
            });
            injectedKind = injected.scenario;
            const envelope = JSON.parse(
              Buffer.from(injected.responseBytes).toString("utf8"),
            ) as {
              message: { content: string };
            };
            try {
              const response = JSON.parse(envelope.message.content) as {
                statements?: Array<{ text: string; citationId: string }>;
              };
              if (Array.isArray(response.statements)) {
                parsedReasons = diagnoseClaimBindingSurface({
                  statements: response.statements,
                  sectionToDocument,
                  sourceActorByDocument,
                });
              }
            } catch {
              parsedReasons = null;
            }
            return injected.responseBytes;
          },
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
          const payload = response.json() as Record<string, unknown>;
          expect(payload.status).toBe(publicStatus);
          if (expectedReason) expect(payload.reason).toBe(expectedReason);
          expect(payload.productionAdmission).toBe(false);
          expect(payload.releaseGateAccepted).toBe(false);
          expect(injectedKind).toBe(kind);
          expect(resources.generate).toHaveBeenCalledTimes(1);
          expect(
            sourceScope.revalidate.mock.calls.length,
          ).toBeGreaterThanOrEqual(2);
          expect(
            vi.mocked(resources.store.get).mock.calls.length,
          ).toBeGreaterThanOrEqual(2);
          if (diagnosticExpected) {
            expect(parsedReasons).not.toBeNull();
            expect(parsedReasons?.unknownCitationPositions).toHaveLength(
              diagnosticExpected[0],
            );
            expect(parsedReasons?.actorAbsentFromClaimPositions).toHaveLength(
              diagnosticExpected[1],
            );
            expect(parsedReasons?.otherInvalidClaimPositions).toHaveLength(
              diagnosticExpected[2],
            );
            expect(parsedReasons?.semanticEntailmentVerified).toBe(false);
            expect(parsedReasons?.productionAdmissionAllowed).toBe(false);
          } else {
            expect(parsedReasons).toBeNull();
          }
          // SOURCE and untrusted provider text never cross this public route.
          expect(response.body).not.toContain(raw);
          expect(response.body).not.toContain(body);
          expect(response.body).not.toContain("synthetic record");
          expect(response.body).not.toContain("WP02F-H:");
          if (
            kind === "ACTOR_OMITTED" ||
            kind === "ACTOR_PRESENT_NEGATED_RELATION"
          ) {
            // Native Writer considers these structurally valid; any model claim
            // remains PRIVATE and requires independent semantic review.
            expect(payload.status).toBe("SOURCE_WRITER_CLAIM_REVIEW_REQUIRED");
            expect(payload.independentClaimAuthority).toBe(false);
          }
        } finally {
          sourceScope.revalidate.mockReset();
          sourceScope.revalidate.mockResolvedValue(true);
          await app.close();
          vi.unstubAllEnvs();
        }
      },
    );
  }
});
