import { describe, expect, it } from "vitest";
import { assertAuthorizedRetrievalRequest } from "../src/retrieval/authorized-scope.js";
import { searchPostInferenceAuthorityUnchanged } from "../src/retrieval/authorized-scope.js";

const vaultA = "11111111-1111-4111-8111-111111111111";
const vaultB = "22222222-2222-4222-8222-222222222222";
const space = "33333333-3333-4333-8333-333333333333";

describe("S2.1 shared typed authorized retrieval boundary", () => {
  const authority = { spaceId: space, vaultIds: [vaultA] };
  const query = {
    spaceId: space,
    vaultId: vaultA,
    vaultIds: [],
    federated: false,
  };

  it("allows the exact scoped request reused by Search and Context", () => {
    expect(() =>
      assertAuthorizedRetrievalRequest(query, authority),
    ).not.toThrow();
  });

  it("fails closed before provider/SQL on foreign vault, space or widened federation", () => {
    for (const request of [
      { ...query, spaceId: vaultB },
      { ...query, vaultId: vaultB },
      { ...query, vaultIds: [vaultB], federated: true },
      { ...query, vaultIds: [vaultA, vaultB], federated: true },
      { ...query, vaultId: undefined, vaultIds: [vaultB] },
    ]) {
      expect(() =>
        assertAuthorizedRetrievalRequest(request, authority),
      ).toThrow("RETRIEVAL_AUTHORIZED_SCOPE_MISMATCH");
    }
  });

  it("does not permit implicit fanout across multiple authorized vaults", () => {
    expect(() =>
      assertAuthorizedRetrievalRequest(
        { ...query, vaultId: undefined, vaultIds: [vaultA, vaultB] },
        { spaceId: space, vaultIds: [vaultA, vaultB] },
      ),
    ).toThrow("RETRIEVAL_AUTHORIZED_SCOPE_MISMATCH");
    expect(() =>
      assertAuthorizedRetrievalRequest(
        {
          ...query,
          vaultId: undefined,
          vaultIds: [vaultA, vaultB],
          federated: true,
        },
        { spaceId: space, vaultIds: [vaultA, vaultB] },
      ),
    ).not.toThrow();
  });

  it("rejects authority expansion beyond an explicitly narrowed request", () => {
    const both = { spaceId: space, vaultIds: [vaultA, vaultB] };
    for (const request of [
      { ...query, federated: true },
      { ...query, vaultId: undefined, vaultIds: [vaultA], federated: true },
      { ...query, vaultId: vaultA, vaultIds: [], federated: false },
    ]) {
      expect(() => assertAuthorizedRetrievalRequest(request, both)).toThrow(
        "RETRIEVAL_AUTHORIZED_SCOPE_MISMATCH",
      );
    }
  });

  it("keeps exact explicit and opt-in implicit federated scope distinct", () => {
    const both = { spaceId: space, vaultIds: [vaultA, vaultB] };
    expect(() =>
      assertAuthorizedRetrievalRequest(
        { ...query, vaultId: undefined, vaultIds: [], federated: true },
        both,
      ),
    ).not.toThrow();
    expect(() =>
      assertAuthorizedRetrievalRequest(
        {
          ...query,
          vaultId: undefined,
          vaultIds: [vaultA, vaultB],
          federated: true,
        },
        both,
      ),
    ).not.toThrow();
    expect(() =>
      assertAuthorizedRetrievalRequest(
        { ...query, vaultId: undefined, vaultIds: [vaultA], federated: false },
        { spaceId: space, vaultIds: [vaultA] },
      ),
    ).not.toThrow();
  });
  it("rejects empty authority even if input has no explicit vault", () => {
    expect(() =>
      assertAuthorizedRetrievalRequest(
        { ...query, vaultId: undefined },
        { spaceId: space, vaultIds: [] },
      ),
    ).toThrow("RETRIEVAL_AUTHORIZED_SCOPE_MISMATCH");
  });
});

describe("G130 post-inference SEARCH authority closure", () => {
  const scope = {
    principalVaultId: null,
    spaceId: space,
    vaultIds: [vaultA],
    accessByVault: {
      [vaultA]: { pathPrefix: "projects/a" },
    },
    graphScopes: [{ vaultId: vaultA, pathPrefix: "projects/a" }],
    rawScopes: [{ vaultId: vaultA, pathPrefix: "projects/a" }],
    pathAuthorizer: (path: string, vault: string) =>
      vault === vaultA && path.startsWith("projects/a/"),
  };
  const candidate = {
    vaultId: vaultA,
    document: { path: "projects/a/original.md" },
  };
  it("retains the exact already-authorized SOURCE path and vault", () => {
    expect(
      searchPostInferenceAuthorityUnchanged(scope, scope, [candidate]),
    ).toBe(true);
  });
  it("withholds when read rights disappear during model inference", () => {
    expect(
      searchPostInferenceAuthorityUnchanged(
        scope,
        {
          ...scope,
          vaultIds: [],
          accessByVault: {},
          graphScopes: [],
          rawScopes: [],
          pathAuthorizer: () => false,
        },
        [candidate],
      ),
    ).toBe(false);
  });
  it("withholds on a new narrower path prefix or removed SOURCE permission", () => {
    expect(
      searchPostInferenceAuthorityUnchanged(
        scope,
        {
          ...scope,
          accessByVault: { [vaultA]: { pathPrefix: "projects/a/subfolder" } },
          graphScopes: [
            { vaultId: vaultA, pathPrefix: "projects/a/subfolder" },
          ],
          rawScopes: [{ vaultId: vaultA, pathPrefix: "projects/a/subfolder" }],
          pathAuthorizer: () => false,
        },
        [candidate],
      ),
    ).toBe(false);
    expect(
      searchPostInferenceAuthorityUnchanged(
        scope,
        {
          ...scope,
          rawScopes: [],
        },
        [candidate],
      ),
    ).toBe(false);
  });
  it("withholds on a silently widened vault/scope or source path outside the authority", () => {
    const wider = { ...scope, vaultIds: [vaultA, vaultB] };
    expect(
      searchPostInferenceAuthorityUnchanged(scope, wider, [candidate]),
    ).toBe(false);
    expect(
      searchPostInferenceAuthorityUnchanged(scope, scope, [
        { ...candidate, document: { path: "projects/b/foreign.md" } },
      ]),
    ).toBe(false);
    expect(
      searchPostInferenceAuthorityUnchanged(scope, scope, [
        { ...candidate, vaultId: vaultB },
      ]),
    ).toBe(false);
  });
  it("fails closed if access_by_vault is inconsistent or a graph scope changes", () => {
    expect(
      searchPostInferenceAuthorityUnchanged(
        scope,
        {
          ...scope,
          accessByVault: {},
        },
        [candidate],
      ),
    ).toBe(false);
    expect(
      searchPostInferenceAuthorityUnchanged(
        scope,
        {
          ...scope,
          graphScopes: [],
        },
        [candidate],
      ),
    ).toBe(false);
  });
});
