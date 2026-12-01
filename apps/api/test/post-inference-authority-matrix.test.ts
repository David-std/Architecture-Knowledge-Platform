import { describe, expect, it } from "vitest";
import { assertAuthorizedRetrievalRequest } from "../src/retrieval/authorized-scope.js";
import { searchPostInferenceAuthorityUnchanged } from "../src/retrieval/authorized-scope.js";

/**
 * WP-01-S: deterministic Search/Context post-inference authorization matrix.
 * Real shared production helper, synthetic scopes and hits only.
 * No live DB, access tokens, Ollama, G29 SOURCE, or API code changes.
 */
const space = "33333333-3333-4333-8333-333333333333";
const otherSpace = "44444444-4444-4444-8444-444444444444";
const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";
const third = "55555555-5555-4555-8555-555555555555";

type Scope = Parameters<typeof searchPostInferenceAuthorityUnchanged>[0];
type Returned = Parameters<typeof searchPostInferenceAuthorityUnchanged>[2];

const pathA = "projects/a/original.md";
const pathB = "projects/b/original.md";
const hitA = { vaultId: a, document: { path: pathA } };
const hitB = { vaultId: b, document: { path: pathB } };

const allow: Scope["pathAuthorizer"] = (path, vault) =>
  (vault === a && path.startsWith("projects/a/")) ||
  (vault === b && path.startsWith("projects/b/"));

function mono(): Scope {
  return {
    principalVaultId: null,
    spaceId: space,
    vaultIds: [a],
    accessByVault: { [a]: { pathPrefix: "projects/a" } },
    graphScopes: [{ vaultId: a, pathPrefix: "projects/a" }],
    rawScopes: [{ vaultId: a, pathPrefix: "projects/a" }],
    pathAuthorizer: allow,
  };
}

function federated(): Scope {
  return {
    principalVaultId: null,
    spaceId: space,
    vaultIds: [a, b],
    accessByVault: {
      [a]: { pathPrefix: "projects/a" },
      [b]: { pathPrefix: "projects/b" },
    },
    graphScopes: [
      { vaultId: a, pathPrefix: "projects/a" },
      { vaultId: b, pathPrefix: "projects/b" },
    ],
    rawScopes: [
      { vaultId: a, pathPrefix: "projects/a" },
      { vaultId: b, pathPrefix: "projects/b" },
    ],
    pathAuthorizer: allow,
  };
}

describe("WP01-S Search/Context shared post-inference authority matrix", () => {
  it("keeps identical authorized scope with zero hits, but never claims SOURCE custody", () => {
    const before = mono();
    expect(searchPostInferenceAuthorityUnchanged(before, mono(), [])).toBe(
      true,
    );
    expect(searchPostInferenceAuthorityUnchanged(before, mono(), [hitA])).toBe(
      true,
    );
  });

  const changes: {
    name: string;
    after: (before: Scope) => Scope;
  }[] = [
    {
      name: "space identity",
      after: (s) => ({ ...s, spaceId: otherSpace }),
    },
    {
      name: "principal vault identity",
      after: (s) => ({ ...s, principalVaultId: third }),
    },
    {
      name: "complete grant revocation",
      after: (s) => ({
        ...s,
        vaultIds: [],
        accessByVault: {},
        graphScopes: [],
        rawScopes: [],
        pathAuthorizer: () => false,
      }),
    },
    {
      name: "silent widening to another vault",
      after: (s) => ({ ...s, vaultIds: [a, b] }),
    },
    {
      name: "loss of accessByVault grant",
      after: (s) => ({ ...s, accessByVault: {} }),
    },
    {
      name: "reduced accessByVault path",
      after: (s) => ({
        ...s,
        accessByVault: { [a]: { pathPrefix: "projects/a/restricted" } },
      }),
    },
    {
      name: "expanded accessByVault path",
      after: (s) => ({
        ...s,
        accessByVault: { [a]: { pathPrefix: "" } },
      }),
    },
    {
      name: "graph scope removed",
      after: (s) => ({ ...s, graphScopes: [] }),
    },
    {
      name: "graph scope widened",
      after: (s) => ({
        ...s,
        graphScopes: [{ vaultId: a, pathPrefix: "" }],
      }),
    },
    {
      name: "raw scope removed",
      after: (s) => ({ ...s, rawScopes: [] }),
    },
    {
      name: "raw scope narrowed",
      after: (s) => ({
        ...s,
        rawScopes: [{ vaultId: a, pathPrefix: "projects/a/restricted" }],
      }),
    },
    {
      name: "foreign graph scope injected",
      after: (s) => ({
        ...s,
        graphScopes: [{ vaultId: third, pathPrefix: "projects/a" }],
      }),
    },
    {
      name: "foreign raw scope injected",
      after: (s) => ({
        ...s,
        rawScopes: [{ vaultId: third, pathPrefix: "projects/a" }],
      }),
    },
    {
      name: "unlisted accessByVault entry injected",
      after: (s) => ({
        ...s,
        accessByVault: {
          [a]: { pathPrefix: "projects/a" },
          [b]: { pathPrefix: "projects/b" },
        },
      }),
    },
  ];

  it.each(changes)(
    "fails closed for $name even with ZERO returned hits",
    ({ after }) => {
      const before = mono();
      expect(
        searchPostInferenceAuthorityUnchanged(before, after(before), []),
      ).toBe(false);
      expect(
        searchPostInferenceAuthorityUnchanged(before, after(before), [hitA]),
      ).toBe(false);
    },
  );

  const invalidHits: {
    name: string;
    hits: Returned;
  }[] = [
    {
      name: "foreign vault",
      hits: [{ vaultId: b, document: { path: pathA } }],
    },
    {
      name: "foreign file path",
      hits: [{ vaultId: a, document: { path: pathB } }],
    },
    {
      name: "case-sensitive path mismatch",
      hits: [{ vaultId: a, document: { path: "projects/A/original.md" } }],
    },
    {
      name: "empty path",
      hits: [{ vaultId: a, document: { path: "" } }],
    },
    {
      name: "missing document",
      hits: [{ vaultId: a, document: null } as unknown as Returned[number]],
    },
    {
      name: "out-of-authority mixed result set",
      hits: [hitA, { vaultId: third, document: { path: pathA } }],
    },
    {
      name: "path traversal without canonical authorization",
      hits: [{ vaultId: a, document: { path: "projects/a/../../escape.md" } }],
    },
  ];

  it.each(invalidHits)(
    "withholds $name despite otherwise unchanged grants",
    ({ hits }) => {
      const before = mono();
      const after = mono();
      const safeBefore = {
        ...before,
        pathAuthorizer: (path: string, vault?: string) =>
          before.pathAuthorizer(path, vault) && !path.includes(".."),
      };
      const safeAfter = {
        ...after,
        pathAuthorizer: safeBefore.pathAuthorizer,
      };
      expect(
        searchPostInferenceAuthorityUnchanged(safeBefore, safeAfter, hits),
      ).toBe(false);
    },
  );

  it("keeps true two-vault federation when the same grant sets are reordered", () => {
    const before = federated();
    const reversed: Scope = {
      ...federated(),
      vaultIds: [b, a],
      rawScopes: [...before.rawScopes].reverse(),
      graphScopes: [...before.graphScopes].reverse(),
    };
    expect(
      searchPostInferenceAuthorityUnchanged(before, reversed, [hitA, hitB]),
    ).toBe(true);
    expect(
      searchPostInferenceAuthorityUnchanged(before, reversed, [
        { vaultId: third, document: { path: "projects/c/unapproved.md" } },
      ]),
    ).toBe(false);
  });

  it("rejects implicit widening when a new scope is returned after a narrowed request", () => {
    expect(() =>
      assertAuthorizedRetrievalRequest(
        { spaceId: space, vaultId: a, vaultIds: [], federated: false },
        { spaceId: space, vaultIds: [a, b] },
      ),
    ).toThrow("RETRIEVAL_AUTHORIZED_SCOPE_MISMATCH");
    expect(() =>
      assertAuthorizedRetrievalRequest(
        { spaceId: space, vaultId: undefined, vaultIds: [a], federated: true },
        { spaceId: space, vaultIds: [a, b] },
      ),
    ).toThrow("RETRIEVAL_AUTHORIZED_SCOPE_MISMATCH");
  });
});
