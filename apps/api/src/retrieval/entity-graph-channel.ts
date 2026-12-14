/**
 * The ENTITY_GRAPH retrieval channel: links the query to entity and concept
 * nodes by name, runs Personalized PageRank over the authorized entity–fact–
 * passage neighborhood and returns passages as an independent ranked list
 * for reciprocal-rank fusion. SQL lives in @akp/postgres and ranking in
 * @akp/retrieval; this module only wires them and reports degradation.
 */
import {
  linkQueryEntities,
  queryEntityMatchKeys,
  rankEntityGraphPassages,
  type EntityGraphRankingPolicy,
  type EntityLinkPolicy,
  type RetrievalCandidate,
  type RetrievalPolicyInput,
} from "@akp/retrieval";
import {
  loadKnowledgeEntityNeighborhood,
  readEntityGraphBuilds,
  searchKnowledgeEntityCandidates,
  type KnowledgeRetrievalScope,
  type Postgres,
} from "@akp/postgres";

export interface EntityGraphChannelPolicy
  extends EntityLinkPolicy, EntityGraphRankingPolicy {
  maxHops: number;
  maxEntities: number;
  maxFacts: number;
  mentionsPerEntity: number;
  linkCandidates: number;
}

export const DEFAULT_ENTITY_GRAPH_CHANNEL_POLICY: EntityGraphChannelPolicy =
  Object.freeze({
    minimumCoverage: 0.6,
    maxSeedEntities: 8,
    restartProbability: 0.5,
    maxNodes: 10000,
    maxPassages: 50,
    passageSeedWeight: 0,
    maxHops: 2,
    maxEntities: 200,
    maxFacts: 600,
    mentionsPerEntity: 20,
    linkCandidates: 200,
  });

/**
 * The deployment benchmark switch: `AKP_ENTITY_GRAPH_ENABLED=true` turns the
 * channel on unless the knowledge base or request disabled it explicitly.
 * `AKP_ENTITY_GRAPH_PASSAGE_SEED_WEIGHT` (0-1) seeds PPR weakly from the
 * direct channels' passages as well.
 */
export function withEntityGraphDeploymentDefault(
  policy: RetrievalPolicyInput | undefined,
  env: NodeJS.ProcessEnv = process.env,
): RetrievalPolicyInput | undefined {
  if (env.AKP_ENTITY_GRAPH_ENABLED !== "true") return policy;
  if (policy?.channels?.ENTITY_GRAPH?.enabled === false) return policy;
  return {
    ...(policy ?? {}),
    channels: {
      ...(policy?.channels ?? {}),
      ENTITY_GRAPH: { ...policy?.channels?.ENTITY_GRAPH, enabled: true },
    },
  };
}

export function entityGraphChannelPolicy(
  overrides: Partial<EntityGraphChannelPolicy> = {},
  env: NodeJS.ProcessEnv = process.env,
): EntityGraphChannelPolicy {
  const raw = env.AKP_ENTITY_GRAPH_PASSAGE_SEED_WEIGHT;
  const parsed = raw === undefined || raw === "" ? undefined : Number(raw);
  const passageSeedWeight =
    parsed !== undefined &&
    Number.isFinite(parsed) &&
    parsed >= 0 &&
    parsed <= 1
      ? parsed
      : DEFAULT_ENTITY_GRAPH_CHANNEL_POLICY.passageSeedWeight;
  return {
    ...DEFAULT_ENTITY_GRAPH_CHANNEL_POLICY,
    passageSeedWeight,
    ...overrides,
  };
}

export interface EntityGraphPassageSeedInput {
  documentId: string;
  unitId: string;
  vaultId: string;
}

/**
 * Runs the channel. Returns no candidates, with a warning, when no vault has
 * an entity graph built at its current graph revision or no entity links.
 */
export async function retrieveEntityGraphCandidates(input: {
  db: Postgres;
  scope: KnowledgeRetrievalScope;
  query: string;
  policy: EntityGraphChannelPolicy;
  /** Direct passages, best first; used only when passageSeedWeight > 0. */
  passageSeeds: readonly EntityGraphPassageSeedInput[];
  warningSink?: string[];
}): Promise<RetrievalCandidate[]> {
  const { db, scope, policy } = input;
  const builds = await readEntityGraphBuilds(db, {
    spaceId: scope.spaceId,
    vaultIds: scope.vaultIds,
  });
  const current = builds.filter(
    (build) =>
      build.built_revision !== null &&
      build.built_revision === build.graph_revision,
  );
  if (current.length === 0) {
    input.warningSink?.push("ENTITY_GRAPH_UNAVAILABLE:NOT_BUILT");
    return [];
  }
  if (current.length < builds.length)
    input.warningSink?.push("ENTITY_GRAPH_PARTIAL:REVISION_MISMATCH");
  const candidates = await searchKnowledgeEntityCandidates(db, scope, {
    matchKeys: queryEntityMatchKeys(input.query),
    limit: policy.linkCandidates,
  });
  const linked = linkQueryEntities(
    input.query,
    candidates.map((row) => ({
      entityId: row.entity_id,
      scopeId: row.vault_id,
      names: [row.display_name, ...(row.aliases ?? [])],
      mentionCount: Number(row.mention_count),
    })),
    policy,
  );
  if (linked.length === 0) {
    input.warningSink?.push("ENTITY_GRAPH_NO_LINKED_ENTITY");
    return [];
  }
  const neighborhood = await loadKnowledgeEntityNeighborhood(db, scope, {
    seedEntityIds: linked.map((entity) => entity.entityId),
    maxHops: policy.maxHops,
    maxEntities: policy.maxEntities,
    maxFacts: policy.maxFacts,
    mentionsPerEntity: policy.mentionsPerEntity,
  });
  const ranked = rankEntityGraphPassages({
    seeds: linked,
    facts: neighborhood.facts.map((fact) => ({
      subjectEntityId: fact.subject_entity_id,
      objectEntityId: fact.object_entity_id,
      scopeId: fact.vault_id,
    })),
    mentions: neighborhood.mentions.map((mention) => ({
      entityId: mention.entity_id,
      unitId: mention.unit_id,
      documentId: mention.document_id,
      scopeId: mention.vault_id,
    })),
    // Passage seeds are authorized hits of the direct channels; a weight of
    // 1/(rank+1) keeps the strongest dominant.
    passageSeeds: input.passageSeeds.map((seed, index) => ({
      unitId: seed.unitId,
      documentId: seed.documentId,
      scopeId: seed.vaultId,
      weight: 1 / (index + 1),
    })),
    policy,
  });
  if (!ranked.converged)
    input.warningSink?.push("ENTITY_GRAPH_PPR_MAX_ITERATIONS_REACHED");
  const revisionByVault = new Map(
    current.map((build) => [build.vault_id, String(build.graph_revision)]),
  );
  return ranked.candidates
    .filter((candidate) => revisionByVault.has(candidate.scopeId))
    .map((candidate, index) => {
      const revision = revisionByVault.get(candidate.scopeId)!;
      return {
        candidateId: `${candidate.documentId}:${candidate.unitId}`,
        channel: "ENTITY_GRAPH" as const,
        rank: index + 1,
        rawScore: candidate.score,
        scopeId: scope.spaceId,
        documentId: candidate.documentId,
        unitId: candidate.unitId,
        revision,
        trace: { generation: { kind: "GRAPH" as const, id: revision } },
        selectionReason: "entity-graph:ppr",
      };
    });
}
