import type {
  GraphPathNode,
  GraphPathProvenance,
  GraphRelationType,
} from "@akp/contracts";
import {
  pathMatchesVaultPrefix,
  readGraphPathDocuments,
  traverseKnowledgeGraph,
  type GraphDocumentRow,
  type GraphTraversalRow,
} from "@akp/postgres";
import type { GraphCandidateRow } from "./channel-rows.js";
import type { ChannelContext } from "./channel-context.js";
import { TRUST_RANK } from "./document-policy.js";
import {
  ALL_GRAPH_RELATION_TYPES,
  GRAPH_HARD_MAX_FANOUT,
  UUID_PATTERN,
  type GraphScope,
  type GraphTraversalPolicy,
} from "./scope-policy.js";
import { observedRetrieval, recordRetrievalCandidates } from "./telemetry.js";

/** The scope and state every document on a graph path must satisfy. */
export interface GraphPathAdmission {
  spaceId: string;
  graphScopes: readonly GraphScope[];
  graphPolicy: GraphTraversalPolicy;
  /** The lifecycles the SQL scope admits. */
  allowedLifecycles: ReadonlySet<string>;
  minimumTrust: number;
  pathAuthorizer?: ((path: string, vaultId?: string) => boolean) | undefined;
}

/**
 * Turns traversed paths into graph candidates. A path survives only when its
 * shape is consistent, every node is in scope, current, trusted enough and
 * readable, and every hop uses an allowed relation in an allowed direction.
 * Each target keeps its best paths, weighted by their summed graph score.
 */
export function graphCandidatesFromPaths(
  graphRows: readonly GraphTraversalRow[],
  graphNodeById: ReadonlyMap<string, GraphDocumentRow>,
  admission: GraphPathAdmission,
): GraphCandidateRow[] {
  const { spaceId, graphScopes, graphPolicy, allowedLifecycles, minimumTrust } =
    admission;
  const options = { pathAuthorizer: admission.pathAuthorizer };
  const graphPathsByCandidate = new Map<string, GraphPathProvenance[]>();
  for (const row of graphRows) {
    const nodeIds = Array.isArray(row.path_document_ids)
      ? row.path_document_ids.map((id) => String(id))
      : [];
    const relations = Array.isArray(row.path_relation_types)
      ? row.path_relation_types.map((relation) => String(relation))
      : [];
    const directions = Array.isArray(row.path_directions)
      ? row.path_directions.map((direction) => String(direction))
      : [];
    if (
      !UUID_PATTERN.test(String(row.seed_document_id)) ||
      !UUID_PATTERN.test(String(row.seed_vault_id)) ||
      !UUID_PATTERN.test(String(row.target_document_id)) ||
      nodeIds.length < 2 ||
      nodeIds.length !== Number(row.hops) + 1 ||
      relations.length !== Number(row.hops) ||
      directions.length !== Number(row.hops) ||
      new Set(nodeIds).size !== nodeIds.length ||
      nodeIds[0] !== String(row.seed_document_id) ||
      nodeIds.at(-1) !== String(row.target_document_id)
    ) {
      continue;
    }
    const scope = graphScopes.find(
      (candidate) => candidate.vaultId === String(row.seed_vault_id),
    );
    if (!scope) continue;
    const nodes = nodeIds.map((id) => graphNodeById.get(id));
    if (
      nodes.some(
        (node) =>
          !node ||
          String(node.space_id) !== spaceId ||
          String(node.vault_id) !== String(row.seed_vault_id) ||
          !allowedLifecycles.has(String(node.lifecycle)) ||
          ["STALE_BLOCKED", "INVALID"].includes(String(node.refresh_status)) ||
          (TRUST_RANK[String(node.trust_tier)] ?? -1) < minimumTrust ||
          !pathMatchesVaultPrefix(String(node.path), scope.pathPrefix) ||
          (options.pathAuthorizer !== undefined &&
            !options.pathAuthorizer(String(node.path), String(node.vault_id))),
      )
    ) {
      continue;
    }
    if (
      relations.some(
        (relation) =>
          !ALL_GRAPH_RELATION_TYPES.includes(relation as GraphRelationType) ||
          !graphPolicy.allowedRelationTypes.includes(
            relation as GraphRelationType,
          ),
      ) ||
      directions.some(
        (direction) => direction !== "outgoing" && direction !== "incoming",
      ) ||
      (graphPolicy.directionPolicy === "outgoing" &&
        directions.some((direction) => direction !== "outgoing")) ||
      (graphPolicy.directionPolicy === "incoming" &&
        directions.some((direction) => direction !== "incoming"))
    ) {
      continue;
    }
    const graphScore = Number(row.graph_score);
    if (!Number.isFinite(graphScore) || graphScore < 0) continue;
    const path: GraphPathNode[] = nodes.map((node, index) => {
      const document = String(node?.external_id ?? "").trim();
      const graphNode: GraphPathNode = {
        documentId: String(node?.id),
        document: document || String(node?.id),
      };
      if (index < relations.length) {
        graphNode.relation = relations[index] as GraphRelationType;
        graphNode.direction = directions[index] as "outgoing" | "incoming";
      }
      return graphNode;
    });
    const provenance: GraphPathProvenance = {
      channel: "graph",
      seedDocumentId: String(row.seed_document_id),
      targetDocumentId: String(row.target_document_id),
      path,
      hops: Number(row.hops),
      graphScore,
    };
    const candidatePaths =
      graphPathsByCandidate.get(provenance.targetDocumentId) ?? [];
    candidatePaths.push(provenance);
    graphPathsByCandidate.set(provenance.targetDocumentId, candidatePaths);
  }
  const graphCandidates: GraphCandidateRow[] = [...graphPathsByCandidate]
    .map(([id, paths]) => {
      const provenance = paths
        .sort(
          (left, right) =>
            right.graphScore - left.graphScore ||
            left.hops - right.hops ||
            left.seedDocumentId.localeCompare(right.seedDocumentId) ||
            JSON.stringify(left.path).localeCompare(JSON.stringify(right.path)),
        )
        .slice(0, graphPolicy.maxPathsPerCandidate);
      return {
        id,
        weight: provenance.reduce((sum, path) => sum + path.graphScore, 0),
        candidateRevision: String(
          graphNodeById.get(id)?.current_revision ?? "",
        ),
        provenance,
      };
    })
    .filter(
      (candidate) =>
        candidate.provenance.length > 0 &&
        candidate.candidateRevision.length > 0 &&
        Number.isFinite(candidate.weight) &&
        candidate.weight > 0,
    )
    .sort(
      (left, right) =>
        right.weight - left.weight || left.id.localeCompare(right.id),
    )
    .slice(0, graphPolicy.maxCandidates);
  return graphCandidates;
}

/**
 * The typed graph channel: bounded traversal from the direct seeds, then the
 * path admission above. Returns the candidates, the path documents and the
 * provenance by target document.
 */
export async function collectGraphCandidates(
  context: ChannelContext,
  seedIds: readonly string[],
  admission: GraphPathAdmission,
) {
  const { db, channels, retrievalScope } = context;
  const options = context.options;
  const { graphPolicy, graphScopes } = admission;
  const candidateSeedIds = seedIds.filter((id) => UUID_PATTERN.test(id));
  const graphRows =
    candidateSeedIds.length === 0 ||
    !channels.has("graph") ||
    graphPolicy.maxHops === 0 ||
    graphScopes.length === 0
      ? []
      : await observedRetrieval("graph", () =>
          traverseKnowledgeGraph(db, retrievalScope, {
            seedDocumentIds: candidateSeedIds,
            maxHops: graphPolicy.maxHops,
            relationTypes: graphPolicy.allowedRelationTypes,
            relationWeightsJson: JSON.stringify(graphPolicy.relationWeights),
            decay: graphPolicy.decay,
            direction: graphPolicy.directionPolicy,
            graphScopesJson: JSON.stringify(
              graphScopes.map((scope) => ({
                vault_id: scope.vaultId,
                path_prefix: scope.pathPrefix,
              })),
            ),
            maxPathsPerCandidate: graphPolicy.maxPathsPerCandidate,
            maxCandidates: graphPolicy.maxCandidates,
            maxFanout: GRAPH_HARD_MAX_FANOUT,
          }),
        );

  const graphNodeIds = [
    ...new Set(
      graphRows.flatMap((row) =>
        Array.isArray(row.path_document_ids)
          ? row.path_document_ids.map((id) => String(id))
          : [],
      ),
    ),
  ].filter((id) => UUID_PATTERN.test(id));
  const graphNodeDetails =
    graphNodeIds.length === 0
      ? []
      : await readGraphPathDocuments(db, retrievalScope, graphNodeIds);
  const graphNodeById = new Map(
    graphNodeDetails.map((row) => [String(row.id), row]),
  );
  const graphCandidates = graphCandidatesFromPaths(
    graphRows,
    graphNodeById,
    admission,
  );
  const graphProvenanceByCandidate = new Map(
    graphCandidates.map((candidate) => [candidate.id, candidate.provenance]),
  );
  const graph = { rows: graphCandidates };
  recordRetrievalCandidates("graph", graph.rows.length);
  if (
    channels.has("graph") &&
    candidateSeedIds.length > 0 &&
    graphPolicy.maxHops > 0 &&
    graphScopes.length > 0
  ) {
    options.availableChannelSink?.add("graph");
  }
  return { graph, graphNodeById, graphProvenanceByCandidate };
}
