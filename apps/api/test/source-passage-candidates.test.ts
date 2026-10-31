import { describe, expect, it, vi } from "vitest";
import type { Postgres } from "@akp/postgres";
import {
  SearchHit,
  SearchWithSourceCandidatesRequest,
  SourcePassageSearchRequest,
} from "@akp/contracts";
import type { Actor } from "../src/auth.js";
import {
  discoverSourcePassageCandidates,
  sourcePassageQueryTerms,
  sourceReadVaultsForRetrieval,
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
  it("uses bounded original-token matching, not answer inference", () => {
    expect(sourcePassageQueryTerms("Rust versions")).toBe("(rust & versions)");
    expect(sourcePassageQueryTerms("Rust")).toBeNull();
    expect(sourcePassageQueryTerms("Rust ".repeat(100))).toBeNull();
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
