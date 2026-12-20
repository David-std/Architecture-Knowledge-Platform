/**
 * The ENTITY_GRAPH retrieval channel: links the query to entity and concept
 * nodes by name, runs Personalized PageRank over the authorized entity–fact–
 * passage neighborhood and returns passages as an independent ranked list
 * for reciprocal-rank fusion. SQL lives in @akp/postgres and ranking in
 * @akp/retrieval; this module only wires them and reports degradation.
 */
import {
  linkQueryEntities,
  passageEntitySeeds,
  queryEntityMatchKeys,
  rankEntityGraphPassages,
  type EntityGraphRankingPolicy,
  type EntityLinkPolicy,
  type RetrievalCandidate,
  type RetrievalPolicy,
  type RetrievalPolicyInput,
} from "@akp/retrieval";
import {
  loadKnowledgeEntityNeighborhood,
  readEntityGraphBuilds,
  readEntitiesOfUnits,
  searchKnowledgeEntityCandidates,
  type KnowledgeRetrievalScope,
  type Postgres,
} from "@akp/postgres";
import type { ChannelContext } from "./channel-context.js";
import type { LexicalSearchRow, VectorSearchRow } from "./channel-rows.js";
import { observedRetrieval, recordRetrievalCandidates } from "./telemetry.js";

export interface EntityGraphChannelPolicy
  extends EntityLinkPolicy, EntityGraphRankingPolicy {
  maxHops: number;
  maxEntities: number;
  maxFacts: number;
  mentionsPerEntity: number;
  linkCandidates: number;
  /** Entities taken from direct passages when passageSeedWeight > 0. */
  maxPassageEntities: number;
}

export const DEFAULT_ENTITY_GRAPH_CHANNEL_POLICY: EntityGraphChannelPolicy =
  Object.freeze({
    minimumCoverage: 0.6,
    maxSeedEntities: 8,
    restartProbability: 0.5,
    maxNodes: 10000,
    maxPassages: 50,
    // The measured setting (rag-capability-review.md, ninth sealed set).
    passageSeedWeight: 0.5,
    maxHops: 2,
    maxEntities: 200,
    maxFacts: 600,
    mentionsPerEntity: 20,
    linkCandidates: 200,
    maxPassageEntities: 24,
  });

/**
 * The deployment benchmark switch: `AKP_ENTITY_GRAPH_ENABLED=true` turns the
 * channel on unless the knowledge base or request disabled it explicitly.
 * `AKP_ENTITY_GRAPH_PASSAGE_SEED_WEIGHT` (0-1, default 0.5) changes how much
 * the direct channels' passages and their entities seed the walk; 0 seeds it
 * only from the entities the question names.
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

interface EntityGraphPassageSeedInput {
  documentId: string;
  unitId: string;
  vaultId: string;
}

/** Alternates the channels' best passages, so none is crowded out. */
export function interleaveEntityGraphPassageSeeds(
  channels: readonly (readonly EntityGraphPassageSeedInput[])[],
  limit: number,
): EntityGraphPassageSeedInput[] {
  const seeds = new Map<string, EntityGraphPassageSeedInput>();
  const longest = Math.max(0, ...channels.map((channel) => channel.length));
  for (let index = 0; index < longest && seeds.size < limit; index += 1)
    for (const channel of channels) {
      const seed = channel[index];
      if (seed && seeds.size < limit && !seeds.has(seed.unitId))
        seeds.set(seed.unitId, seed);
    }
  return [...seeds.values()];
}

/**
 * Runs the channel. Returns no candidates, with a warning, when no vault has
 * an entity graph built at its current graph revision or no entity links.
 */
async function retrieveEntityGraphCandidates(input: {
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
  const passageRank = new Map(
    input.passageSeeds.map((seed, index) => [seed.unitId, index + 1]),
  );
  const passageEntities =
    policy.passageSeedWeight > 0
      ? passageEntitySeeds(
          (await readEntitiesOfUnits(db, scope, [...passageRank.keys()])).map(
            (row) => ({
              entityId: row.entity_id,
              scopeId: row.vault_id,
              mentionCount: Number(row.mention_count),
              passageRank: passageRank.get(row.unit_id)!,
            }),
          ),
          {
            share: policy.passageSeedWeight,
            referenceWeight: linked.reduce((sum, seed) => sum + seed.weight, 0),
            maxEntities: policy.maxPassageEntities,
            excludeEntityIds: new Set(linked.map((seed) => seed.entityId)),
          },
        )
      : [];
  const seeds = [...linked, ...passageEntities];
  if (seeds.length === 0) {
    input.warningSink?.push("ENTITY_GRAPH_NO_LINKED_ENTITY");
    return [];
  }
  const neighborhood = await loadKnowledgeEntityNeighborhood(db, scope, {
    seedEntityIds: seeds.map((entity) => entity.entityId),
    maxHops: policy.maxHops,
    maxEntities: policy.maxEntities,
    maxFacts: policy.maxFacts,
    mentionsPerEntity: policy.mentionsPerEntity,
  });
  const ranked = rankEntityGraphPassages({
    seeds,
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

/** Direct passages the walk starts from, alternating vector and lexical. */
const MAX_PASSAGE_SEEDS = 10;

/**
 * Entity graph retrieval has its own entry point (query-to-entity linking)
 * and enters fusion as an independent ranked list. A failure degrades to the
 * other channels with a warning.
 */
export async function collectEntityGraphCandidates(
  context: ChannelContext,
  retrievalPolicy: RetrievalPolicy,
  direct: {
    vectorRows: readonly VectorSearchRow[];
    lexicalRows: readonly LexicalSearchRow[];
  },
): Promise<RetrievalCandidate[]> {
  const { db, input, options, vaultIds, retrievalScope, channels } = context;
  if (
    !retrievalPolicy.channels.ENTITY_GRAPH.enabled ||
    (!channels.has("lexical") && !channels.has("vector"))
  )
    return [];
  try {
    // Lexical rows do not carry their vault, so they seed one-vault requests.
    const singleVault = vaultIds.length === 1 ? vaultIds[0] : undefined;
    const passageSeeds = interleaveEntityGraphPassageSeeds(
      [
        direct.vectorRows.map((row) => ({
          documentId: String(row.id),
          unitId: String(row.unit_id),
          vaultId: String(row.vault_id),
        })),
        singleVault
          ? direct.lexicalRows.flatMap((row) =>
              row.unit_id
                ? [
                    {
                      documentId: String(row.id),
                      unitId: String(row.unit_id),
                      vaultId: singleVault,
                    },
                  ]
                : [],
            )
          : [],
      ],
      MAX_PASSAGE_SEEDS,
    );
    const candidates = await observedRetrieval("entity-graph", () =>
      retrieveEntityGraphCandidates({
        db,
        scope: retrievalScope,
        query: input.query,
        policy: entityGraphChannelPolicy(),
        passageSeeds,
        ...(options.warningSink ? { warningSink: options.warningSink } : {}),
      }),
    );
    recordRetrievalCandidates("entity-graph", candidates.length);
    return candidates;
  } catch (error) {
    const code = error instanceof Error ? error.message : "ENTITY_GRAPH_FAILED";
    options.warningSink?.push(`ENTITY_GRAPH_UNAVAILABLE:${code}`);
    return [];
  }
}
