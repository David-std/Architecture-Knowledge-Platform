import { describe, expect, it, vi } from "vitest";
import type { Postgres } from "@akp/postgres";
import {
  SearchHit,
  SearchWithSourceCandidatesRequest,
  SourcePassageSearchRequest,
  SourceDiscovery,
} from "@akp/contracts";
import type { Actor } from "../src/auth.js";
import {
  discoverSourcePassageCandidates,
  sourcePassageQueryTerms,
  sourceAnchorLexicalQuery,
  mergeSourcePassageVariantPools,
  sourceReadVaultsForRetrieval,
  sourceDiscoveryFromCandidates,
  sourceDiscoveryStillReadable,
  runAuthorizedSourceDiscovery,
} from "../src/source-passage-candidates.js";

const scope = "00000000-0000-4000-8000-000000000001";
const vault = "00000000-0000-4000-8000-000000000002";

const actorWithoutSourcePermission: Actor = {
  id: "00000000-0000-4000-8000-000000000003",
  email: "test@example.invalid",
  roles: [],
  spaceIds: [],
  memberships: [],
  authenticationKind: "API_TOKEN",
  principalId: "00000000-0000-4000-8000-000000000003",
  principalKind: "HUMAN",
  parentPrincipalId: null,
  principalSessionId: null,
  principalVaultId: null,
  principalAllowedActions: ["*"],
  principalPolicyRevision: 0,
  idempotencyScopeFingerprint: "test",
};

describe("SOURCE passage candidate boundary", () => {
  it("gates parameterized PARTIAL SQL evaluation off by default before any SQL", async () => {
    const query = vi.fn();
    const db = { pool: { query } } as unknown as Postgres;
    try {
      vi.stubEnv("AKP_S2_SOURCE_PARTIAL_SQL_EVAL_ENABLED", "false");
      await expect(
        discoverSourcePassageCandidates(db, {
          spaceId: scope,
          authorizedSourceVaultIds: [vault],
          query: "¿Cuál mecanismo gestiona versiones Rust?",
          recallMode: "PARTIAL_SQL_EVAL",
        }),
      ).rejects.toThrow("SOURCE_PARTIAL_SQL_EVAL_DISABLED");
      expect(query).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("binds a sanitized OR query, keeps current SOURCE/vault restrictions, and caps the SQL pool", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const db = { pool: { query } } as unknown as Postgres;
    try {
      vi.stubEnv("AKP_S2_SOURCE_PARTIAL_SQL_EVAL_ENABLED", "true");
      await expect(
        discoverSourcePassageCandidates(db, {
          spaceId: scope,
          authorizedSourceVaultIds: [vault],
          query: "¿Cuál mecanismo gestiona versiones Rust?",
          recallMode: "PARTIAL_SQL_EVAL",
          limit: 4,
        }),
      ).resolves.toEqual([]);
      const sql = String(query.mock.calls[0]?.[0]);
      expect(sql).toContain("s.vault_id=any($2::uuid[])");
      expect(sql).toContain("s.status='ACTIVE' and v.enabled");
      expect(sql).toContain("a.id=(select recent.id");
      expect(sql).toContain("u.source_sha256=s.sha256");
      expect(sql).toContain("to_tsquery('simple',$3)");
      expect(sql).toContain("limit $4");
      expect(sql).not.toContain("gestiona");
      expect(query.mock.calls[0]?.[1]).toEqual([
        scope,
        [vault],
        "mecanismo | gestiona | versiones | rust",
        200,
      ]);
      expect(query).toHaveBeenCalledTimes(1);
      query.mockClear();
      await expect(
        discoverSourcePassageCandidates(db, {
          spaceId: scope,
          authorizedSourceVaultIds: [vault],
          query: "¿cómo que de?",
          recallMode: "PARTIAL_SQL_EVAL",
        }),
      ).rejects.toThrow("SOURCE_UNIT_QUERY_INVALID");
      expect(query).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("hydrates only selected OR units and fails closed if source revision disappears between SQL stages", async () => {
    const body = "Rust versions are documented in the canonical source.";
    const light = {
      source_id: scope,
      source_sha256: "a".repeat(64),
      vault_id: vault,
      source_artifact_id: "00000000-0000-4000-8000-000000000099",
      source_markdown_hash: "b".repeat(64),
      unit_key: "intro",
      body,
      body_sha256: "c".repeat(64),
      source_span_sha256: "d".repeat(64),
      structural_order: 1,
      lexical_score: 0.5,
    };
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [light] })
      .mockResolvedValueOnce({ rows: [] });
    const db = { pool: { query } } as unknown as Postgres;
    try {
      vi.stubEnv("AKP_S2_SOURCE_PARTIAL_SQL_EVAL_ENABLED", "true");
      await expect(
        discoverSourcePassageCandidates(db, {
          spaceId: scope,
          authorizedSourceVaultIds: [vault],
          query: "Rust versions",
          recallMode: "PARTIAL_SQL_EVAL",
          limit: 3,
        }),
      ).rejects.toThrow("SOURCE_PASSAGE_CHANGED_DURING_PARTIAL_RECALL");
      expect(query).toHaveBeenCalledTimes(2);
      const firstSql = String(query.mock.calls[0]?.[0]);
      const secondSql = String(query.mock.calls[1]?.[0]);
      expect(firstSql).toContain("NULL::jsonb document_artifact");
      expect(firstSql).toContain("NULL::text source_markdown");
      expect(firstSql).toContain("limit $4");
      expect(query.mock.calls[0]?.[1]?.[3]).toBe(200);
      expect(secondSql).toContain("a.document_artifact");
      expect(secondSql).toContain("a.source_markdown");
      expect(secondSql).toContain("s.status='ACTIVE' and v.enabled");
      expect(secondSql).toContain("a.id=(select recent.id");
      expect(query.mock.calls[1]?.[1]?.[1]).toEqual([vault]);
      expect(JSON.parse(String(query.mock.calls[1]?.[1]?.[2]))).toEqual([
        { artifactId: light.source_artifact_id, unitKey: "intro" },
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("rejects a source body drift between lightweight selection and hydration", async () => {
    const first = {
      source_id: scope,
      source_sha256: "a".repeat(64),
      vault_id: vault,
      source_artifact_id: "00000000-0000-4000-8000-000000000099",
      source_markdown_hash: "b".repeat(64),
      unit_key: "intro",
      body: "Rust versions are documented in the source",
      body_sha256: "c".repeat(64),
      source_span_sha256: "d".repeat(64),
      structural_order: 1,
      lexical_score: 0.5,
    };
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [first] })
      .mockResolvedValueOnce({
        rows: [{ ...first, body: "Rust versions were replaced" }],
      });
    const db = { pool: { query } } as unknown as Postgres;
    try {
      vi.stubEnv("AKP_S2_SOURCE_PARTIAL_SQL_EVAL_ENABLED", "true");
      await expect(
        discoverSourcePassageCandidates(db, {
          spaceId: scope,
          authorizedSourceVaultIds: [vault],
          query: "Rust versions",
          recallMode: "PARTIAL_SQL_EVAL",
        }),
      ).rejects.toThrow("SOURCE_PASSAGE_CHANGED_DURING_PARTIAL_RECALL");
      expect(query).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not run optional PARTIAL SQL with no authorized SOURCE vaults", async () => {
    const query = vi.fn();
    const db = { pool: { query } } as unknown as Postgres;
    try {
      vi.stubEnv("AKP_S2_SOURCE_PARTIAL_SQL_EVAL_ENABLED", "true");
      await expect(
        discoverSourcePassageCandidates(db, {
          spaceId: scope,
          authorizedSourceVaultIds: [],
          query: "Rust versions",
          recallMode: "PARTIAL_SQL_EVAL",
        }),
      ).resolves.toEqual([]);
      expect(query).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("uses bounded original-token matching, not answer inference", () => {
    expect(sourcePassageQueryTerms("Rust versions")).toBe("(rust & versions)");
    expect(sourcePassageQueryTerms("Rust")).toBeNull();
    expect(sourcePassageQueryTerms("Rust ".repeat(100))).toBeNull();
  });

  it("extracts bounded multilingual anchors without interrogative stopwords", () => {
    expect(
      sourceAnchorLexicalQuery(
        "\u00bfQu\u00e9 herramienta gestiona las versiones de Rust?",
      ),
    ).toBe("herramienta | gestiona | versiones | rust");
    expect(sourceAnchorLexicalQuery("\u00bfQu\u00e9 y de?")).toBeNull();
    expect(sourceAnchorLexicalQuery("x".repeat(257))).toBeNull();
    expect(sourceAnchorLexicalQuery("Rust")).toBe("rust");
    expect(sourcePassageQueryTerms("Rust")).toBeNull();
  });

  it("recovers short hyphenated SOURCE identifiers only in opt-in candidate discovery", () => {
    const question = "¿Quién reemplazó el filtro ZF-19?";
    try {
      vi.stubEnv("AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED", "false");
      expect(sourceAnchorLexicalQuery(question)).toBe("reemplazó | filtro");
      expect(sourceAnchorLexicalQuery("ZF-19")).toBeNull();
      vi.stubEnv("AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED", "true");
      expect(sourceAnchorLexicalQuery(question)).toBe(
        "(zf & '-19') | reemplazó | filtro",
      );
      expect(sourceAnchorLexicalQuery("ZF-19")).toBe("(zf & '-19')");
      expect(sourceAnchorLexicalQuery("ZF-99")).toBe("(zf & '-99')");
      expect(sourceAnchorLexicalQuery("una 19")).toBeNull();
      expect(sourceAnchorLexicalQuery("a-7")).toBeNull();
      expect(sourceAnchorLexicalQuery("x".repeat(257))).toBeNull();
      expect(sourcePassageQueryTerms("ZF-19")).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("requires named short identifiers for opt-in SOURCE candidate precision, without widening default lexical search", () => {
    const query = "¿Quién reemplazó el filtro ZF-19?";
    try {
      vi.stubEnv("AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED", "true");
      vi.stubEnv("AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED", "false");
      expect(sourceAnchorLexicalQuery(query)).toBe(
        "(zf & '-19') | reemplazó | filtro",
      );
      vi.stubEnv("AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED", "true");
      expect(sourceAnchorLexicalQuery(query)).toBe("(zf & '-19')");
      expect(sourceAnchorLexicalQuery("Who installed filter ZF-21?")).toBe(
        "(zf & '-21')",
      );
      expect(sourceAnchorLexicalQuery("Who installed ZF-18 and PP-8?")).toBe(
        "(zf & '-18') | (pp & '-8')",
      );
      expect(sourceAnchorLexicalQuery("What manages Rust versions?")).toBe(
        "manages | rust | versions",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("G236 binds segmented technical identifiers to the authorized SOURCE lexical SQL only when explicitly enabled", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const db = { pool: { query } } as unknown as Postgres;
    const spanish =
      "¿Quién calibró el módulo VM-27 y quién aprobó su permiso de inspección IP-73?";
    try {
      vi.stubEnv("AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED", "false");
      vi.stubEnv("AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED", "false");
      await discoverSourcePassageCandidates(db, {
        spaceId: scope,
        authorizedSourceVaultIds: [vault],
        query: spanish,
        recallMode: "ANCHOR",
        limit: 4,
      });
      const baseline = String(query.mock.calls.at(-1)?.[1]?.[2]);
      expect(baseline).not.toContain("'-27'");
      expect(baseline).not.toContain("'-73'");
      vi.stubEnv("AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED", "true");
      vi.stubEnv("AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED", "true");
      await discoverSourcePassageCandidates(db, {
        spaceId: scope,
        authorizedSourceVaultIds: [vault],
        query: spanish,
        recallMode: "ANCHOR",
        limit: 4,
      });
      const [sql, args] = query.mock.calls.at(-1)!;
      expect(args).toEqual([scope, [vault], "(vm & '-27') | (ip & '-73')", 4]);
      expect(String(sql)).toContain("s.vault_id=any($2::uuid[])");
      expect(String(sql)).toContain("s.status='ACTIVE' and v.enabled");
      expect(String(sql)).toContain("u.source_sha256=s.sha256");
      expect(String(sql)).toContain("a.id=(select recent.id");
      expect(String(sql)).toContain("to_tsquery('simple',$3)");
      expect(String(sql)).not.toContain("VM-27");
      expect(String(sql)).not.toContain("IP-73");
      await discoverSourcePassageCandidates(db, {
        spaceId: scope,
        authorizedSourceVaultIds: [vault],
        query: "Who approved inspection permit IP-99?",
        recallMode: "ANCHOR",
      });
      expect(query.mock.calls.at(-1)?.[1]?.[2]).toBe("(ip & '-99')");
      // SQL candidate matches are never an authorization or a support claim.
      expect(sourcePassageQueryTerms("IP-99")).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("merges query-variant candidates without duplication", () => {
    const first = {
      sourceArtifactId: "00000000-0000-4000-8000-000000000004",
      unitKey: "one",
      bodySha256: "a".repeat(64),
      originalSpanSha256: "b".repeat(64),
    } as unknown as import("@akp/contracts").SourcePassageCandidate;
    const second = {
      ...first,
      sourceArtifactId: "00000000-0000-4000-8000-000000000005",
    };
    expect(
      mergeSourcePassageVariantPools([[first], [second, first], [first]], 5),
    ).toEqual([first, second]);
  });

  it("uses the identical SOURCE custody projection for E5 and requires an active profile", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const db = { pool: { query } } as unknown as Postgres;
    const vector = [1, ...Array(383).fill(0)];
    await expect(
      discoverSourcePassageCandidates(db, {
        spaceId: scope,
        authorizedSourceVaultIds: [vault],
        query: "Rust",
        limit: 5,
        recallMode: "E5",
        vector,
      }),
    ).resolves.toEqual([]);
    const sql = String(query.mock.calls[0]?.[0]);
    expect(sql).toContain("join source_projection_embedding_state st");
    expect(sql).toContain("and st.ready");
    expect(sql).toContain("e.body_sha256=u.body_sha256");
    expect(sql).toContain("e.embedding <=> $3::vector(384)");
    expect(sql).toContain("s.vault_id=any($2::uuid[])");
    expect(sql).not.toContain("u.body) @@");
    expect(query.mock.calls[0]?.[1]?.[1]).toEqual([vault]);
  });

  it("opt-in original-bound SOURCE recall filters unusable tiny units before LIMIT in E5 and lexical channels", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const db = { pool: { query } } as unknown as Postgres;
    try {
      vi.stubEnv("AKP_S2_SOURCE_ORIGINAL_BOUND_RECALL_ENABLED", "false");
      await discoverSourcePassageCandidates(db, {
        spaceId: scope,
        authorizedSourceVaultIds: [vault],
        query: "Rust versions",
        limit: 4,
      });
      expect(String(query.mock.calls.at(-1)?.[0])).not.toContain(
        "char_length(u.body) +",
      );
      vi.stubEnv("AKP_S2_SOURCE_ORIGINAL_BOUND_RECALL_ENABLED", "true");
      await discoverSourcePassageCandidates(db, {
        spaceId: scope,
        authorizedSourceVaultIds: [vault],
        query: "Rust versions",
        limit: 4,
      });
      const lexical = String(query.mock.calls.at(-1)?.[0]);
      expect(lexical).toContain("char_length(u.body) +");
      expect(lexical).toContain("u.body=btrim(u.body,U&");
      expect(lexical).toContain("limit $4");
      await discoverSourcePassageCandidates(db, {
        spaceId: scope,
        authorizedSourceVaultIds: [vault],
        query: "Rust",
        recallMode: "E5",
        vector: [1, ...Array(383).fill(0)],
        limit: 4,
      });
      const semantic = String(query.mock.calls.at(-1)?.[0]);
      expect(semantic).toContain("char_length(u.body) +");
      expect(semantic).toContain("e.embedding <=> $3::vector(384)");
      expect(semantic).toContain("s.vault_id=any($2::uuid[])");
      expect(query.mock.calls.at(-1)?.[1]?.[3]).toBe(4);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("rejects invalid semantic query vectors before any SQL", async () => {
    const query = vi.fn();
    const db = { pool: { query } } as unknown as Postgres;
    await expect(
      discoverSourcePassageCandidates(db, {
        spaceId: scope,
        authorizedSourceVaultIds: [vault],
        query: "Rust versions",
        recallMode: "E5",
        vector: [1],
      }),
    ).rejects.toThrow("SOURCE_E5_VECTOR_INVALID");
    expect(query).not.toHaveBeenCalled();
  });

  it("does not consult source tables without separately authorized vaults", async () => {
    const query = vi.fn();
    const db = { pool: { query } } as unknown as Postgres;
    await expect(
      discoverSourcePassageCandidates(db, {
        spaceId: scope,
        authorizedSourceVaultIds: [],
        query: "Rust versions",
      }),
    ).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects an unbounded or unmatchable source search before SQL", async () => {
    const query = vi.fn();
    const db = { pool: { query } } as unknown as Postgres;
    await expect(
      discoverSourcePassageCandidates(db, {
        spaceId: scope,
        authorizedSourceVaultIds: [vault],
        query: "Rust",
      }),
    ).rejects.toThrow("SOURCE_UNIT_QUERY_INVALID");
    expect(query).not.toHaveBeenCalled();
  });

  it("keeps SOURCE requests separate from canonical search filters", () => {
    const request = { spaceId: scope, vaultId: vault, query: "Rust versions" };
    expect(SourcePassageSearchRequest.safeParse(request).success).toBe(true);
    expect(
      SourcePassageSearchRequest.safeParse({
        ...request,
        minimumTrust: "HUMAN_REVIEWED",
      }).success,
    ).toBe(false);
  });

  it("requires an explicit Search opt-in for noncanonical passages", () => {
    const base = {
      spaceId: scope,
      vaultId: vault,
      query: "Rust versions",
    };
    expect(
      SearchWithSourceCandidatesRequest.parse(base).includeSourceCandidates,
    ).toBe(false);
    expect(
      SearchWithSourceCandidatesRequest.parse({
        ...base,
        includeSourceCandidates: true,
      }).includeSourceCandidates,
    ).toBe(true);
    expect(
      SearchWithSourceCandidatesRequest.safeParse({
        ...base,
        includeSourceCandidates: "true",
      }).success,
    ).toBe(false);
  });

  it("fails closed on a broken SOURCE revision rather than returning evidence", async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [
        {
          source_id: scope,
          source_sha256: "a".repeat(64),
          source_markdown: null,
          unit_key: "u1",
          body: "Rust versions",
          locator: { startChar: 0, endChar: 13 },
        },
      ],
    });
    const db = { pool: { query } } as unknown as Postgres;
    await expect(
      discoverSourcePassageCandidates(db, {
        spaceId: scope,
        authorizedSourceVaultIds: [vault],
        query: "Rust versions",
      }),
    ).rejects.toThrow("SOURCE_PASSAGE_INTEGRITY_FAILED");
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("keeps a SOURCE passage outside the canonical SearchHit contract", () => {
    expect(
      SearchHit.safeParse({
        kind: "SOURCE_PASSAGE",
        candidateOnly: true,
        canonicalKnowledge: false,
        sourceId: scope,
        sourceArtifactId: vault,
      }).success,
    ).toBe(false);
  });

  it("preserves an agent principal's pinned vault even with wider membership", async () => {
    const query = vi.fn();
    const db = { pool: { query } } as unknown as Postgres;
    const agent: Actor = {
      ...actorWithoutSourcePermission,
      principalKind: "AGENT_PROCESS",
      principalVaultId: "00000000-0000-4000-8000-000000000004",
      spaceIds: [scope],
      memberships: [
        {
          spaceId: scope,
          role: "VIEWER",
          pathPrefix: null,
          permissions: ["source:read"],
        },
      ],
    };
    await expect(
      sourceReadVaultsForRetrieval(db, agent, scope, [vault]),
    ).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it("does not return SOURCE from shared discovery without separate permission", async () => {
    const query = vi.fn();
    const db = { pool: { query } } as unknown as Postgres;
    await expect(
      runAuthorizedSourceDiscovery(db, actorWithoutSourcePermission, {
        spaceId: scope,
        vaultIds: [vault],
        query: "Rust versions",
        limit: 6,
      }),
    ).resolves.toEqual({ status: "NO_SOURCE_READ_SCOPE", candidates: [] });
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects an unsupported query before shared discovery SQL", async () => {
    const query = vi.fn();
    const db = { pool: { query } } as unknown as Postgres;
    await expect(
      runAuthorizedSourceDiscovery(db, actorWithoutSourcePermission, {
        spaceId: scope,
        vaultIds: [vault],
        query: "y de",
        limit: 6,
      }),
    ).resolves.toEqual({ status: "QUERY_UNSUPPORTED", candidates: [] });
    expect(query).not.toHaveBeenCalled();
  });

  it("keeps only immutable SOURCE references in Context discovery", () => {
    const source = {
      kind: "SOURCE_PASSAGE" as const,
      candidateOnly: true as const,
      canonicalKnowledge: false as const,
      trustTier: "MACHINE_EXTRACTED" as const,
      sourceId: scope,
      sourceArtifactId: "00000000-0000-4000-8000-000000000004",
      vaultId: vault,
      sourceSha256: "a".repeat(64),
      markdownSha256: "b".repeat(64),
      unitKey: "row-1",
      unitType: "paragraph",
      headingPath: ["Overview"],
      structuralOrder: 0,
      body: "SENSITIVE SOURCE CONTENT",
      bodySha256: "c".repeat(64),
      originalSpanSha256: "d".repeat(64),
      locator: { startChar: 1, endChar: 10 },
      lexicalScore: 1,
    };
    const ref = sourceDiscoveryFromCandidates("SEARCHED", [source]);
    expect(SourceDiscovery.safeParse(ref).success).toBe(true);
    expect(ref.references).toHaveLength(1);
    expect(JSON.stringify(ref)).not.toContain("SENSITIVE SOURCE CONTENT");
    expect(JSON.stringify(ref)).not.toContain("lexicalScore");
  });

  it("rejects Reader observations detached from frozen SOURCE references", async () => {
    const query = vi.fn();
    const db = { pool: { query } } as unknown as Postgres;
    const discovery = {
      ...sourceDiscoveryFromCandidates("SEARCHED", []),
      readerObservations: [
        {
          sourceArtifactId: "00000000-0000-4000-8000-000000000004",
          unitKey: "unknown-unit",
          status: "READER_PROPOSED_SUPPORT" as const,
          reasonCode: "READER_SOURCE_SPAN_VALID" as const,
          admitted: false as const,
        },
      ],
    };
    await expect(
      sourceDiscoveryStillReadable(
        db,
        actorWithoutSourcePermission,
        scope,
        "Rust versions",
        discovery,
      ),
    ).resolves.toBe(false);
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects persisted SOURCE refs after source-read revocation", async () => {
    const query = vi.fn();
    const db = { pool: { query } } as unknown as Postgres;
    const candidate = sourceDiscoveryFromCandidates("SEARCHED", [
      {
        kind: "SOURCE_PASSAGE",
        candidateOnly: true,
        canonicalKnowledge: false,
        trustTier: "MACHINE_EXTRACTED",
        sourceId: scope,
        sourceArtifactId: "00000000-0000-4000-8000-000000000004",
        vaultId: vault,
        sourceSha256: "a".repeat(64),
        markdownSha256: "b".repeat(64),
        unitKey: "row-1",
        unitType: "paragraph",
        headingPath: [],
        structuralOrder: 0,
        body: "Rust versions",
        bodySha256: "c".repeat(64),
        originalSpanSha256: "d".repeat(64),
        locator: { startChar: 0, endChar: 13 },
        lexicalScore: 1,
      },
    ]);
    await expect(
      sourceDiscoveryStillReadable(
        db,
        actorWithoutSourcePermission,
        scope,
        "Rust versions",
        candidate,
      ),
    ).resolves.toBe(false);
    expect(query).not.toHaveBeenCalled();
  });

  it("does not upgrade knowledge permission into source permission", async () => {
    const query = vi.fn();
    const db = { pool: { query } } as unknown as Postgres;
    await expect(
      sourceReadVaultsForRetrieval(db, actorWithoutSourcePermission, scope, [
        vault,
      ]),
    ).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});
