/**
 * Per-knowledge-base retrieval settings, stored in `vaults.retrieval_config`
 * under `settings`. Search and answers read them for one-vault requests and
 * apply them only where the request leaves a value unset. Reading needs
 * knowledge:read on the vault; changing needs unrestricted admin on it, and
 * every change is audited.
 */
import {
  createConfiguredEmbeddingProvider,
  createOllamaEmbeddingProvider,
} from "@akp/retrieval";
import { loadModelRoles, localModelInstalled } from "../model-roles.js";
import {
  askedSettings,
  checkSearchServices,
  keepSearchServices,
} from "../search-services.js";
import type { FastifyInstance } from "fastify";
import {
  type VaultRerankService,
  type VaultRetrievalSettings,
  storedVaultRetrievalSettings,
} from "@akp/contracts";
import {
  readCurrentActiveEmbeddingGenerations,
  readEnabledVaultSpaceId,
  readEntityGraphState,
  readOverviewThemeState,
  readThemeReportProgress,
  listModelRoleAssignments,
  passagesKeptHere,
  readVaultRetrievalSettings,
  readVaultServiceKeys,
  withPostgresTransaction,
  resolveAuthorizedVaultScope,
  writeVaultRetrievalSettings,
  type Postgres,
} from "@akp/postgres";
import {
  queryHybridAlpha,
  resolveRetrievalPolicy,
  type BoundedCrossEncoderPort,
  type RetrievalCandidateChannel,
  type RetrievalPolicyInput,
} from "@akp/retrieval";
import {
  actorOf,
  audit,
  hasSpaceAccess,
  hasUnrestrictedPathAccess,
  requirePermission,
  type Actor,
} from "../auth.js";

const HYBRID_CHANNELS = {
  exact: "EXACT",
  lexical: "LEXICAL",
  vector: "VECTOR",
} as const satisfies Record<string, RetrievalCandidateChannel>;

export interface EffectiveHybridFusion {
  fusion: "RRF" | "WEIGHTED_RRF";
  /** Vector share of this question's reweighting, when adaptive alpha applied. */
  alpha?: number;
  weights: Record<keyof typeof HYBRID_CHANNELS, number>;
}

/**
 * The per-question alpha a knowledge base's hybrid settings ask for, or
 * undefined when adaptive alpha is off, there is no question, or fusion is
 * plain RRF (which ignores weights).
 */
export function adaptiveHybridAlpha(
  settings: VaultRetrievalSettings,
  query: string | undefined,
) {
  const hybrid = settings.hybrid;
  if (!hybrid?.adaptiveAlpha || query === undefined) return undefined;
  if (
    resolveRetrievalPolicy(hybrid.fusion ? { fusion: hybrid.fusion } : {})
      .fusion === "RRF"
  )
    return undefined;
  return queryHybridAlpha(query);
}

/**
 * The retrieval policy a knowledge base's hybrid settings ask for, or
 * undefined when it sets none. With adaptive alpha the question scales the
 * exact and lexical weights against the vector weight (the knowledge base's
 * weights, else the deployment defaults). Request- or step-specific policy
 * is merged on top by `mergeRetrievalPolicy`.
 */
export function hybridRetrievalPolicy(
  settings: VaultRetrievalSettings,
  query?: string,
): RetrievalPolicyInput | undefined {
  const hybrid = settings.hybrid;
  if (!hybrid) return undefined;
  const channels: NonNullable<RetrievalPolicyInput["channels"]> = {};
  for (const [name, channel] of Object.entries(HYBRID_CHANNELS)) {
    const weight = hybrid.weights?.[name as keyof typeof HYBRID_CHANNELS];
    if (weight !== undefined) channels[channel] = { weight };
  }
  if (hybrid.entityGraph !== undefined)
    channels.ENTITY_GRAPH = { enabled: hybrid.entityGraph };
  const alpha = adaptiveHybridAlpha(settings, query);
  if (alpha) {
    const base = resolveRetrievalPolicy({ channels }).channels;
    channels.EXACT = { weight: (base.EXACT.weight ?? 1) * alpha.lexicalFactor };
    channels.LEXICAL = {
      weight: (base.LEXICAL.weight ?? 1) * alpha.lexicalFactor,
    };
    channels.VECTOR = {
      weight: (base.VECTOR.weight ?? 1) * alpha.vectorFactor,
    };
  }
  return {
    ...(hybrid.fusion ? { fusion: hybrid.fusion } : {}),
    ...(hybrid.documentLengthPrior !== undefined
      ? { documentLengthPrior: hybrid.documentLengthPrior }
      : {}),
    ...(Object.keys(channels).length > 0 ? { channels } : {}),
  };
}

/** Overlays `override` on `base`, channel by channel. */
export function mergeRetrievalPolicy(
  base: RetrievalPolicyInput | undefined,
  override: RetrievalPolicyInput,
): RetrievalPolicyInput {
  if (!base) return override;
  const channels: NonNullable<RetrievalPolicyInput["channels"]> = {
    ...base.channels,
  };
  for (const [channel, policy] of Object.entries(override.channels ?? {})) {
    const key = channel as RetrievalCandidateChannel;
    channels[key] = { ...channels[key], ...policy };
  }
  return { ...base, ...override, channels };
}

/** The fusion and weights a retrieval actually ran with, for the response. */
export function effectiveHybridFusion(
  policyInput: RetrievalPolicyInput | undefined,
  alpha?: number,
): EffectiveHybridFusion {
  const policy = resolveRetrievalPolicy(policyInput ?? {});
  const weights = Object.fromEntries(
    Object.entries(HYBRID_CHANNELS).map(([name, channel]) => [
      name,
      policy.channels[channel].weight ?? 1,
    ]),
  ) as EffectiveHybridFusion["weights"];
  return {
    fusion: policy.fusion,
    ...(alpha !== undefined ? { alpha } : {}),
    weights,
  };
}

export interface RetrievalCapabilities {
  rerankAvailable: boolean;
  maxRerankCandidates: number;
  deploymentLexicalRanking: "BM25" | "ALL_TERMS";
  deploymentRerankCandidates: number | null;
  /** Fusion and weights applied when a knowledge base sets none. */
  deploymentHybrid: EffectiveHybridFusion;
  /** What the deployment fixes or defaults, for the settings page. */
  deployment: DeploymentRetrievalSettings;
}

/**
 * Effective deployment values behind a knowledge base's settings. Model names
 * only: endpoints, credentials and their variables are never included.
 */
export interface DeploymentRetrievalSettings {
  /** Vector search on, and the embedding model bases use by default. */
  vectorSearch: boolean;
  embedding: { provider: string; model: string; dimensions: number } | null;
  /** The query transformer, or null when the deployment has none. */
  queryTransform: {
    kind: "TRANSLATION" | "DECOMPOSITION" | "CUSTOM";
    mode: "ALWAYS" | "ON_WEAK_RETRIEVAL";
    model: string | null;
    languages: string[];
  } | null;
  /** The Evidence Reader that admits passages, or null when none does. */
  reader: {
    model: string;
    rankingMode: "OFF" | "PROMOTE_CONFIRMED" | "PROMOTE_AND_DEMOTE";
    readPassages: number;
    confirmQuote: boolean;
    admissionTimeoutMs: number;
  } | null;
  admissionMode: "DETERMINISTIC" | "SHADOW" | "ENFORCE" | "LAYERED";
  answer: {
    enabled: boolean;
    expandedDocuments: number;
    contextChars: number;
  };
  visualPages: boolean;
  /** Entity graph retrieval where a knowledge base sets no value. */
  entityGraph: boolean;
  maxUnitsPerDocument: number | null;
}

/** How a Reader reads when only the space chose it. */
export type SpaceReaderSettings = Omit<
  NonNullable<DeploymentRetrievalSettings["reader"]>,
  "model"
>;

/** The deployment's embedding model, or null when none is configured. */
export function deploymentEmbedding(): DeploymentRetrievalSettings["embedding"] {
  try {
    const descriptor = createConfiguredEmbeddingProvider()?.descriptor;
    return descriptor
      ? {
          provider: descriptor.provider,
          model: descriptor.model,
          dimensions: descriptor.dimensions,
        }
      : null;
  } catch {
    return null;
  }
}

/** Whether two settings index with different embedding models. */
export function embeddingChoiceChanged(
  before: VaultRetrievalSettings,
  after: VaultRetrievalSettings,
): boolean {
  // An absent choice and DEPLOYMENT_DEFAULT are the same model.
  const choice = (settings: VaultRetrievalSettings) =>
    JSON.stringify(
      settings.embedding?.providerKind === "DEPLOYMENT_DEFAULT"
        ? null
        : (settings.embedding ?? null),
    );
  return choice(before) !== choice(after);
}

/** The embedding model of the index a knowledge base is searched with. */
async function indexedEmbedding(
  db: Postgres,
  spaceId: string,
  vaultId: string,
): Promise<DeploymentRetrievalSettings["embedding"]> {
  const [row] = await readCurrentActiveEmbeddingGenerations(db, {
    spaceId,
    vaultIds: [vaultId],
  });
  return row
    ? {
        provider: String(row.provider),
        model: String(row.model),
        dimensions: Number(row.dimensions),
      }
    : null;
}

/** Ranking options a knowledge base's settings contribute to one retrieval. */
export interface VaultRankingDefaults {
  retrievalPolicy?: RetrievalPolicyInput;
  lexicalBm25?: boolean;
}

/** The cross-encoder a knowledge base's settings allow, when deployed. */
export interface VaultRerankerDefaults {
  crossEncoderReranker?: BoundedCrossEncoderPort;
  crossEncoderRerankMaxCandidates?: number;
}

/**
 * The single place Search and Context turn a knowledge base's stored settings
 * into retrieval engine options, so one question retrieves the same evidence
 * on both surfaces. A value the request sets itself (lexical ranking) wins.
 */
export function vaultRetrievalDefaults(
  settings: VaultRetrievalSettings,
  input: { query: string; lexicalRankingRequested: boolean },
  deployment: {
    crossEncoderReranker?: BoundedCrossEncoderPort | undefined;
    crossEncoderRerankMaxCandidates?: number | undefined;
    /** The model of a hosted service that the base chose for this. */
    serviceReranker?:
      ((service: VaultRerankService) => BoundedCrossEncoderPort) | undefined;
  },
): {
  hybridPolicy: RetrievalPolicyInput | undefined;
  hybridAlpha: ReturnType<typeof adaptiveHybridAlpha>;
  rerankEnabled: boolean;
  ranking: VaultRankingDefaults;
  reranker: VaultRerankerDefaults;
} {
  const hybridPolicy = hybridRetrievalPolicy(settings, input.query);
  const reranker =
    settings.rerank?.enabled !== false
      ? settings.rerank?.service && deployment.serviceReranker
        ? deployment.serviceReranker(settings.rerank.service)
        : deployment.crossEncoderReranker
      : undefined;
  const rerankCandidates =
    settings.rerank?.candidates ?? deployment.crossEncoderRerankMaxCandidates;
  return {
    hybridPolicy,
    hybridAlpha: adaptiveHybridAlpha(settings, input.query),
    rerankEnabled: !!reranker,
    ranking: {
      ...(hybridPolicy ? { retrievalPolicy: hybridPolicy } : {}),
      ...(!input.lexicalRankingRequested && settings.lexicalRanking
        ? { lexicalBm25: settings.lexicalRanking === "BM25" }
        : {}),
    },
    reranker: reranker
      ? {
          crossEncoderReranker: reranker,
          ...(rerankCandidates !== undefined
            ? { crossEncoderRerankMaxCandidates: rerankCandidates }
            : {}),
        }
      : {},
  };
}

/** Settings of one vault, whichever contract version stored them. */
export async function loadVaultRetrievalSettings(
  db: Postgres,
  vaultId: string,
): Promise<VaultRetrievalSettings> {
  return storedVaultRetrievalSettings(
    await readVaultRetrievalSettings(db, vaultId),
  );
}

/**
 * Whether the person may read a vault's settings, or change them (which
 * needs admin on the whole vault).
 */
export async function canAccessVaultSettings(
  db: Postgres,
  actor: Actor,
  spaceId: string,
  vaultId: string,
  permission: "knowledge:read" | "admin",
): Promise<boolean> {
  // The person may, but their token may be for other spaces.
  if (
    permission === "admin"
      ? !hasUnrestrictedPathAccess(actor, spaceId, permission)
      : !hasSpaceAccess(actor, spaceId, permission)
  )
    return false;
  try {
    const scope = await resolveAuthorizedVaultScope(db, {
      userId: actor.id,
      spaceId,
      vaultId,
      permission,
      federated: false,
    });
    const access = scope.accessByVault[vaultId];
    // Settings apply to the whole vault, so a path-limited grant cannot change them.
    return (
      !!access &&
      (permission === "knowledge:read" || access.pathPrefix === null)
    );
  } catch {
    return false;
  }
}

export function registerRetrievalSettingsRoutes(
  app: FastifyInstance,
  db: Postgres,
  deployed: RetrievalCapabilities & {
    spaceReader?: SpaceReaderSettings | null;
  },
  fetchImpl: typeof fetch = (...input) => fetch(...input),
): void {
  const { spaceReader, ...ofDeployment } = deployed;
  // A Reader chosen for the space is one where the deployment has none.
  const capabilitiesIn = async (
    spaceId: string,
  ): Promise<RetrievalCapabilities> => {
    const { deployment } = ofDeployment;
    if (!spaceReader || deployment.reader) return ofDeployment;
    const role = (await loadModelRoles(db, spaceId)).EVIDENCE_READER;
    return role
      ? {
          ...ofDeployment,
          deployment: {
            ...deployment,
            reader: { ...spaceReader, model: role.model },
          },
        }
      : ofDeployment;
  };
  /** What the services of a base have, and what is not sent to them. */
  const servicesOf = async (
    vaultId: string,
    settings: VaultRetrievalSettings,
  ) => ({
    serviceKeys: await readVaultServiceKeys(db, vaultId),
    keptHere:
      settings.embedding?.providerKind === "OPENAI_COMPATIBLE"
        ? await passagesKeptHere(db, vaultId)
        : 0,
  });
  app.get<{ Params: { vaultId: string } }>(
    "/v1/vaults/:vaultId/retrieval-settings",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const actor = actorOf(request)!;
      const spaceId = await readEnabledVaultSpaceId(db, request.params.vaultId);
      if (
        !spaceId ||
        !(await canAccessVaultSettings(
          db,
          actor,
          spaceId,
          request.params.vaultId,
          "knowledge:read",
        ))
      )
        return reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      const settings = await loadVaultRetrievalSettings(
        db,
        request.params.vaultId,
      );
      return {
        settings,
        ...(await servicesOf(request.params.vaultId, settings)),
        capabilities: await capabilitiesIn(spaceId),
        indexedEmbedding: await indexedEmbedding(
          db,
          spaceId,
          request.params.vaultId,
        ),
        entityGraph: await readEntityGraphState(db, {
          spaceId,
          vaultId: request.params.vaultId,
        }),
        // Overview answers (beta): theme detection and report progress, and
        // whether the space chose the model that writes the reports.
        overview: {
          themes: (await readOverviewThemeState(db, request.params.vaultId))
            .status,
          reports: await readThemeReportProgress(db, request.params.vaultId),
          summaryModel: (
            await listModelRoleAssignments(db, "COMMUNITY_SUMMARY")
          ).some((assignment) => assignment.spaceId === spaceId),
        },
      };
    },
  );

  app.put<{ Params: { vaultId: string }; Body: unknown }>(
    "/v1/vaults/:vaultId/retrieval-settings",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const asked = askedSettings(request.body);
      if (!asked)
        return reply.code(400).send({ code: "INVALID_RETRIEVAL_SETTINGS" });
      const actor = actorOf(request)!;
      const vaultId = request.params.vaultId;
      const spaceId = await readEnabledVaultSpaceId(db, vaultId);
      if (
        !spaceId ||
        !(await canAccessVaultSettings(db, actor, spaceId, vaultId, "admin"))
      )
        return reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      const before = await loadVaultRetrievalSettings(db, vaultId);
      // A knowledge base's own embedding model must be installed with the
      // pinned digest and produce vectors of the declared size before it is
      // stored; using it then needs a re-index of the knowledge base.
      const embeddingChanged = embeddingChoiceChanged(before, asked.settings);
      const embedding = asked.settings.embedding;
      if (embeddingChanged && embedding?.providerKind === "OLLAMA_LOCAL") {
        const installed = await localModelInstalled(embedding);
        if (!installed.ok)
          return reply.code(422).send({ code: installed.code });
        try {
          await createOllamaEmbeddingProvider(embedding).embed(["probe"], {
            role: "passage",
          });
        } catch {
          return reply
            .code(422)
            .send({ code: "EMBEDDING_MODEL_DIMENSIONS_MISMATCH" });
        }
      }
      const checked = await checkSearchServices(db, {
        spaceId,
        vaultId,
        before,
        asked,
        fetchImpl,
      });
      if ("code" in checked)
        return reply.code(checked.status).send({ code: checked.code });
      const { settings } = checked;
      await withPostgresTransaction(db, async (client) => {
        await writeVaultRetrievalSettings(client, {
          vaultId,
          settingsJson: JSON.stringify(settings),
        });
        await keepSearchServices(client, {
          spaceId,
          vaultId,
          userId: actor.id,
          checked,
        });
      });
      await audit(
        db,
        request,
        "vault.retrieval_settings.update",
        "vault",
        vaultId,
        { vaultId, before, after: settings },
        spaceId,
      );
      return {
        settings,
        ...(await servicesOf(vaultId, settings)),
        capabilities: await capabilitiesIn(spaceId),
        indexedEmbedding: await indexedEmbedding(db, spaceId, vaultId),
        ...(embeddingChoiceChanged(before, settings)
          ? { reindexRequired: true }
          : {}),
      };
    },
  );
}
