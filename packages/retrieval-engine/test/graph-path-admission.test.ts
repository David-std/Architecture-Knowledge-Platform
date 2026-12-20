import { describe, expect, it } from "vitest";
import type { GraphDocumentRow, GraphTraversalRow } from "@akp/postgres";
import {
  graphCandidatesFromPaths,
  type GraphPathAdmission,
} from "../src/graph-channel.js";
import {
  ALL_GRAPH_RELATION_TYPES,
  type GraphTraversalPolicy,
} from "../src/scope-policy.js";

const spaceId = "00000000-0000-4000-8000-000000000001";
const vaultId = "00000000-0000-4000-8000-000000000002";
const seed = "10000000-0000-4000-8000-000000000001";
const middle = "10000000-0000-4000-8000-000000000002";
const target = "10000000-0000-4000-8000-000000000003";
const relation = ALL_GRAPH_RELATION_TYPES[0]!;
const otherRelation = ALL_GRAPH_RELATION_TYPES[1]!;

const policy: GraphTraversalPolicy = {
  maxHops: 2,
  allowedRelationTypes: [relation],
  relationWeights: { [relation]: 1 },
  decay: 0.5,
  directionPolicy: "both",
  maxPathsPerCandidate: 3,
  maxCandidates: 10,
};

function node(
  id: string,
  overrides: Partial<GraphDocumentRow> = {},
): GraphDocumentRow {
  return {
    id,
    space_id: spaceId,
    vault_id: vaultId,
    external_id: `DOC-${id.slice(-1)}`,
    path: `knowledge/${id.slice(-1)}.md`,
    current_revision: `rev-${id.slice(-1)}`,
    lifecycle: "ACTIVE",
    refresh_status: "CURRENT",
    trust_tier: "HUMAN_REVIEWED",
    ...overrides,
  };
}

function path(
  ids: string[],
  overrides: Partial<GraphTraversalRow> = {},
): GraphTraversalRow {
  return {
    seed_document_id: ids[0]!,
    seed_vault_id: vaultId,
    target_document_id: ids.at(-1)!,
    hops: ids.length - 1,
    graph_score: 0.5,
    path_document_ids: ids,
    path_relation_types: ids.slice(1).map(() => relation),
    path_directions: ids.slice(1).map(() => "outgoing"),
    ...overrides,
  };
}

function admission(
  overrides: Partial<GraphPathAdmission> = {},
): GraphPathAdmission {
  return {
    spaceId,
    graphScopes: [{ vaultId, pathPrefix: null }],
    graphPolicy: policy,
    allowedLifecycles: new Set(["ACTIVE", "DISPUTED", "SUPERSEDED"]),
    minimumTrust: 1,
    ...overrides,
  };
}

const nodes = new Map(
  [seed, middle, target].map((id) => [id, node(id)] as const),
);

describe("graph path admission", () => {
  it("keeps a consistent in-scope path and weights the target by its paths", () => {
    const candidates = graphCandidatesFromPaths(
      [
        path([seed, target], { graph_score: 0.5 }),
        path([seed, middle, target], { graph_score: 0.25 }),
      ],
      nodes,
      admission(),
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      id: target,
      weight: 0.75,
      candidateRevision: "rev-3",
    });
    expect(candidates[0]!.provenance.map((item) => item.hops)).toEqual([1, 2]);
    expect(candidates[0]!.provenance[1]!.path).toEqual([
      {
        documentId: seed,
        document: "DOC-1",
        relation,
        direction: "outgoing",
      },
      {
        documentId: middle,
        document: "DOC-2",
        relation,
        direction: "outgoing",
      },
      { documentId: target, document: "DOC-3" },
    ]);
  });

  it("drops a path through a node outside the readable scope", () => {
    const cases: Array<
      [string, Map<string, GraphDocumentRow>, GraphPathAdmission]
    > = [
      [
        "foreign vault",
        new Map(nodes).set(middle, node(middle, { vault_id: spaceId })),
        admission(),
      ],
      [
        "draft lifecycle",
        new Map(nodes).set(middle, node(middle, { lifecycle: "DRAFT" })),
        admission(),
      ],
      [
        "blocked refresh",
        new Map(nodes).set(
          middle,
          node(middle, { refresh_status: "STALE_BLOCKED" }),
        ),
        admission(),
      ],
      [
        "trust below the floor",
        new Map(nodes).set(middle, node(middle, { trust_tier: "UNVERIFIED" })),
        admission(),
      ],
      [
        "path prefix",
        nodes,
        admission({ graphScopes: [{ vaultId, pathPrefix: "security" }] }),
      ],
      [
        "path authorizer",
        nodes,
        admission({
          pathAuthorizer: (documentPath) => documentPath !== "knowledge/2.md",
        }),
      ],
      [
        "missing node",
        new Map([seed, target].map((id) => [id, node(id)] as const)),
        admission(),
      ],
    ];
    for (const [name, nodeById, rules] of cases) {
      expect(
        graphCandidatesFromPaths(
          [path([seed, middle, target])],
          nodeById,
          rules,
        ),
        name,
      ).toEqual([]);
    }
  });

  it("drops a path with an inconsistent shape, relation or direction", () => {
    const rows = [
      path([seed, middle, target], { hops: 1 }),
      path([seed, target, target]),
      path([seed, middle, target], { target_document_id: middle }),
      path([seed, target], { path_relation_types: [otherRelation] }),
      path([seed, target], { path_directions: ["sideways"] }),
      path([seed, target], { graph_score: -1 }),
      path([seed, target], { seed_vault_id: "not-a-uuid" }),
    ];
    for (const row of rows) {
      expect(graphCandidatesFromPaths([row], nodes, admission())).toEqual([]);
    }
    expect(
      graphCandidatesFromPaths(
        [path([seed, target], { path_directions: ["incoming"] })],
        nodes,
        admission({ graphPolicy: { ...policy, directionPolicy: "outgoing" } }),
      ),
    ).toEqual([]);
  });

  it("keeps the best paths per target and the strongest targets", () => {
    const candidates = graphCandidatesFromPaths(
      [
        path([seed, target], { graph_score: 0.1 }),
        path([seed, middle, target], { graph_score: 0.4 }),
        path([seed, middle], { graph_score: 0.9 }),
      ],
      nodes,
      admission({
        graphPolicy: { ...policy, maxPathsPerCandidate: 1, maxCandidates: 1 },
      }),
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ id: middle, weight: 0.9 });
  });
});
