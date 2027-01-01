export * from "./api-operations.js";
export * from "./temporal-truth.js";
export * from "./code-graph.js";
export * from "./connector-capabilities.js";
export * from "./model-role-policy.js";
export * from "./credential-screen.js";
export * from "./project-history.js";
export * from "./person-token-governance.js";
export * from "./search-services.js";
import { z } from "zod";
import { ModelResidency } from "./model-role-policy.js";
import {
  HostedBaseUrl,
  HostedModelName,
  SERVICE_EMBEDDING_DIMENSIONS,
  VaultRerankService,
} from "./search-services.js";

// Zod 4's `.uuid()` rejects versionless GUIDs already persisted by AKP's
// original PostgreSQL migrations. `.guid()` retains the historical lexical
// identifier contract; scope, existence and authorization are checked later.
export const TrustTier = z.enum([
  "UNVERIFIED",
  "MACHINE_SUPPORTED",
  "HUMAN_REVIEWED",
  "ATTESTED",
]);
export type TrustTier = z.infer<typeof TrustTier>;

export const Lifecycle = z.enum([
  "DRAFT",
  "ACTIVE",
  "DISPUTED",
  "SUPERSEDED",
  "ARCHIVED",
  "DELETED_TOMBSTONE",
]);
export type Lifecycle = z.infer<typeof Lifecycle>;

export const EvidenceLocator = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("markdown"),
    path: z.string(),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    contentHash: z.string(),
  }),
  z.object({
    kind: z.literal("pdf"),
    page: z.number().int().positive(),
    figure: z.string().optional(),
    table: z.string().optional(),
  }),
  z.object({
    kind: z.literal("media"),
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().positive(),
    speaker: z.string().optional(),
  }),
  z.object({
    kind: z.literal("image"),
    region: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  }),
  z.object({
    kind: z.literal("spreadsheet"),
    sheet: z.string(),
    range: z.string(),
    formulaCell: z.string().optional(),
  }),
  z.object({
    kind: z.literal("code"),
    repository: z.string(),
    commit: z.string(),
    path: z.string(),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
  }),
  z.object({
    kind: z.literal("web"),
    url: z.string().url(),
    snapshotHash: z.string(),
    section: z.string().optional(),
  }),
]);
export type EvidenceLocator = z.infer<typeof EvidenceLocator>;

export const QueryIntent = z.enum([
  "EXACT_LOOKUP",
  "CONCEPTUAL",
  "COMPARISON",
  "WORKFLOW_EXECUTION",
  "SOURCE_VERIFICATION",
  "PROJECT_CODE",
  "GLOBAL_SYNTHESIS",
  "IMPACT_ANALYSIS",
  "NO_RETRIEVAL_REQUIRED",
]);
export type QueryIntent = z.infer<typeof QueryIntent>;

export const GraphRelationType = z.enum([
  "derives_from",
  "supports",
  "contradicts",
  "supersedes",
  "implements",
  "applies_to",
  "example_of",
  "counterexample_of",
  "uses",
  "requires",
  "validated_by",
  "produces",
  "consumed_by",
  "related_to",
]);
export type GraphRelationType = z.infer<typeof GraphRelationType>;

/**
 * Index revisions of one vault that a context was built from. Sets written
 * before contract 0.11.0 also carried `communityRevision` (the retired
 * document community index); it is dropped on read.
 */
export const ContextRevisionEntry = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return value;
    const { communityRevision: _retired, ...rest } = value as Record<
      string,
      unknown
    >;
    return rest;
  },
  z
    .object({
      vaultId: z.string().guid(),
      corpusRevision: z.string().min(1),
      lexicalRevision: z.string().min(1).nullable().optional(),
      vectorRevision: z.string().min(1).nullable().optional(),
      graphRevision: z.string().min(1).nullable().optional(),
      contextPackRevision: z.string().min(1).nullable().optional(),
    })
    .strict(),
);
export type ContextRevisionEntry = z.infer<typeof ContextRevisionEntry>;

export const ContextRevisionSet = z
  .object({
    spaceId: z.string().guid(),
    vaults: z.array(ContextRevisionEntry).min(1).max(20),
    retrievalConfigurationVersion: z.string().min(1).optional(),
    capturedAt: z.string().datetime(),
  })
  .strict()
  .superRefine((value, context) => {
    const vaultIds = value.vaults.map((vault) => vault.vaultId);
    if (new Set(vaultIds).size !== vaultIds.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["vaults"],
        message: "revision set contains duplicate vault identities",
      });
    }
  });
export type ContextRevisionSet = z.infer<typeof ContextRevisionSet>;

export const ReasoningOperator = z.enum([
  "RESOLVE_ENTITY",
  "EXACT_LOOKUP",
  "SEARCH_LEXICAL",
  "SEARCH_VECTOR",
  "SEARCH_CODE",
  "TRAVERSE_TYPED",
  "COMPARE",
  "VERIFY_SUPPORT",
  "LOAD_RAW",
  "BUILD_CONTEXT",
]);
export type ReasoningOperator = z.infer<typeof ReasoningOperator>;

export const ReasoningExecutionTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("LOCAL") }).strict(),
  z
    .object({
      kind: z.literal("EXTERNAL_PEER"),
      peerId: z.string().min(1).max(256),
    })
    .strict(),
]);
export type ReasoningExecutionTarget = z.infer<typeof ReasoningExecutionTarget>;

export const ReasoningModelRole = z.enum([
  "DOCUMENT_EXTRACT",
  "VISION",
  "KNOWLEDGE_COMPILE",
  "ENTITY_RESOLUTION",
  "TEMPORAL_EXTRACTION",
  "QUERY_EXPANSION",
  "RERANK",
  "COMMUNITY_SUMMARY",
  "REASONING_PLAN",
  "ADVERSARY",
  "EVAL_JUDGE",
]);
export type ReasoningModelRole = z.infer<typeof ReasoningModelRole>;

const ReasoningStepBase = {
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  dependsOn: z
    .array(z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/))
    .max(16)
    .default([]),
  executionTarget: ReasoningExecutionTarget.default({ kind: "LOCAL" }),
  processing: z
    .object({
      modelRole: ReasoningModelRole.optional(),
      modelProvider: z.string().min(1).max(160).optional(),
      dataResidency: z.string().min(1).max(160).optional(),
    })
    .strict()
    .optional(),
};

const QueryArgs = z
  .object({
    query: z.string().min(1).max(8_000),
    limit: z.number().int().min(1).max(100).default(20),
  })
  .strict();

export const ReasoningStep = z.discriminatedUnion("operator", [
  z
    .object({
      ...ReasoningStepBase,
      operator: z.literal("RESOLVE_ENTITY"),
      args: QueryArgs.extend({
        entityKinds: z.array(z.string().min(1).max(120)).max(20).default([]),
      }).strict(),
    })
    .strict(),
  z
    .object({
      ...ReasoningStepBase,
      operator: z.literal("EXACT_LOOKUP"),
      args: QueryArgs,
    })
    .strict(),
  z
    .object({
      ...ReasoningStepBase,
      operator: z.literal("SEARCH_LEXICAL"),
      args: QueryArgs,
    })
    .strict(),
  z
    .object({
      ...ReasoningStepBase,
      operator: z.literal("SEARCH_VECTOR"),
      args: QueryArgs,
    })
    .strict(),
  z
    .object({
      ...ReasoningStepBase,
      operator: z.literal("SEARCH_CODE"),
      args: QueryArgs.extend({
        projectId: z.string().guid().optional(),
      }).strict(),
    })
    .strict(),
  z
    .object({
      ...ReasoningStepBase,
      operator: z.literal("TRAVERSE_TYPED"),
      args: z
        .object({
          seedStepId: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
          relationTypes: z.array(GraphRelationType).max(32).default([]),
          direction: z.enum(["outgoing", "incoming", "both"]).default("both"),
          maxHops: z.number().int().min(1).max(8).default(2),
          limit: z.number().int().min(1).max(500).default(100),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...ReasoningStepBase,
      operator: z.literal("COMPARE"),
      args: z
        .object({
          leftStepId: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
          rightStepId: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
          fields: z.array(z.string().min(1).max(160)).max(32).default([]),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...ReasoningStepBase,
      operator: z.literal("VERIFY_SUPPORT"),
      args: z
        .object({
          inputStepId: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
          minimumTrust: TrustTier.default("MACHINE_SUPPORTED"),
          requireCitation: z.boolean().default(true),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...ReasoningStepBase,
      operator: z.literal("LOAD_RAW"),
      args: z
        .object({
          inputStepId: z
            .string()
            .regex(/^[a-z][a-z0-9_-]{0,63}$/)
            .optional(),
          sourceIds: z.array(z.string().guid()).max(100).default([]),
          maxBytes: z.number().int().min(1).max(10_000_000).default(1_000_000),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...ReasoningStepBase,
      operator: z.literal("BUILD_CONTEXT"),
      args: z
        .object({
          inputStepIds: z
            .array(z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/))
            .min(1)
            .max(16),
          contextLevel: z.enum(["L0", "L1", "L2", "L3"]).default("L2"),
          maxTokens: z.number().int().min(128).max(200_000),
        })
        .strict(),
    })
    .strict(),
]);
export type ReasoningStep = z.infer<typeof ReasoningStep>;

export const ReasoningPlan = z
  .object({
    schemaVersion: z.literal(1),
    query: z.string().min(1).max(8_000),
    intent: QueryIntent,
    revisionSet: ContextRevisionSet,
    steps: z.array(ReasoningStep).min(1).max(100),
    budget: z
      .object({
        maxSteps: z.number().int().min(1).max(100),
        maxWallMs: z.number().int().min(1).max(3_600_000),
        maxTokens: z.number().int().min(1).max(2_000_000).optional(),
        maxCost: z.number().nonnegative().max(10_000).optional(),
      })
      .strict(),
  })
  .strict();
export type ReasoningPlan = z.infer<typeof ReasoningPlan>;

export const LexicalRanking = z.enum(["BM25", "ALL_TERMS"]);
export type LexicalRanking = z.infer<typeof LexicalRanking>;

/**
 * Retrieval and answer defaults of one knowledge base (vault), applied when a
 * request does not set them. Every field is optional; an absent field keeps
 * the deployment default. Rerank settings only take effect where the
 * deployment has a cross-encoder loaded, and never exceed its bound.
 */
/** One channel's weight in weighted reciprocal-rank fusion. */
export const HybridChannelWeight = z.number().gt(0).max(10);

/** Whether and how Evidence Reader verdicts reorder retrieval candidates. */
export const ReaderRankingMode = z.enum([
  "OFF",
  "PROMOTE_CONFIRMED",
  "PROMOTE_AND_DEMOTE",
]);
export type ReaderRankingMode = z.infer<typeof ReaderRankingMode>;

/**
 * The embedding model a knowledge base indexes and searches with (like a
 * dataset's embedding model in other RAG products). DEPLOYMENT_DEFAULT uses
 * the server's configured provider; INCLUDED is one of the models that run
 * inside AKP; OLLAMA_LOCAL is a loopback Ollama model
 * pinned by digest; OPENAI_COMPATIBLE is a hosted service, whose key is kept
 * apart and never returned. Changing it requires re-indexing the knowledge base: the
 * new vector index is built beside the current one and activated when whole.
 */
export const VaultEmbeddingModel = z.discriminatedUnion("providerKind", [
  z.object({ providerKind: z.literal("DEPLOYMENT_DEFAULT") }).strict(),
  z
    .object({
      providerKind: z.literal("INCLUDED"),
      model: z.enum(["multilingual-e5-small", "bge-m3"]),
    })
    .strict(),
  z
    .object({
      providerKind: z.literal("OLLAMA_LOCAL"),
      model: z.string().regex(/^[a-z0-9][a-z0-9._:/-]{0,127}$/u),
      modelDigest: z.string().regex(/^[a-f0-9]{64}$/u),
      baseUrl: z
        .enum(["http://127.0.0.1:11434", "http://127.0.0.1:11439"])
        .default("http://127.0.0.1:11434"),
      dimensions: z.number().int().min(1).max(2000),
    })
    .strict(),
  z
    .object({
      providerKind: z.literal("OPENAI_COMPATIBLE"),
      model: HostedModelName,
      baseUrl: HostedBaseUrl,
      /** What the service answers with; it is found out when it is saved. */
      dimensions: z
        .number()
        .int()
        .min(1)
        .max(2000)
        .default(SERVICE_EMBEDDING_DIMENSIONS),
    })
    .strict(),
]);
export type VaultEmbeddingModel = z.infer<typeof VaultEmbeddingModel>;

/**
 * When the deployment's query transformer (translation or decomposition)
 * adds variants of a question: never, always, or only for a second pass when
 * the original question admitted nothing.
 */
export const VaultQueryTransformMode = z.enum([
  "OFF",
  "ALWAYS",
  "ON_WEAK_RETRIEVAL",
]);
export type VaultQueryTransformMode = z.infer<typeof VaultQueryTransformMode>;

export const VaultRetrievalSettings = z
  .object({
    embedding: VaultEmbeddingModel.optional(),
    lexicalRanking: LexicalRanking.optional(),
    rerank: z
      .object({
        enabled: z.boolean(),
        candidates: z.number().int().min(1).max(100),
        /** A hosted model instead of the one of the deployment. */
        service: VaultRerankService.optional(),
      })
      .strict()
      .optional(),
    answer: z
      .object({
        contextPassages: z.number().int().min(1).max(8).optional(),
        minimumTrust: z
          .enum([
            "UNVERIFIED",
            "MACHINE_SUPPORTED",
            "HUMAN_REVIEWED",
            "ATTESTED",
          ])
          .optional(),
        focusedRetry: z.boolean().optional(),
        /**
         * What answers do with documents the source screening flagged:
         * WARN cites them with a warning, EXCLUDE keeps them from the Writer.
         */
        flaggedSources: z.enum(["WARN", "EXCLUDE"]).optional(),
        /**
         * How many distinct documents the Writer receives expanded to their
         * own sections (1 = only the leading one), and the characters they
         * share. Absent values keep the deployment's.
         */
        expandedDocuments: z.number().int().min(1).max(8).optional(),
        contextChars: z.number().int().min(4_000).max(48_000).optional(),
      })
      .strict()
      .optional(),
    /**
     * Use of the deployment's query transformer by one-vault requests; it
     * cannot add one where the deployment has none. Context has no second
     * pass, so ON_WEAK_RETRIEVAL transforms every question there.
     */
    queryTransform: VaultQueryTransformMode.optional(),
    /**
     * Floor for agent principals, enforced by the server on Search, Context
     * and Answer: an agent's request may ask for stricter content, never
     * looser. Without a value agents get no trust floor and never receive
     * documents the source screening flagged.
     */
    agents: z
      .object({
        minimumTrust: z
          .enum([
            "UNVERIFIED",
            "MACHINE_SUPPORTED",
            "HUMAN_REVIEWED",
            "ATTESTED",
          ])
          .optional(),
        flaggedSources: z.enum(["WARN", "EXCLUDE"]).optional(),
      })
      .strict()
      .optional(),
    /**
     * Hybrid fusion of one-vault Search, Context and Answer. `WEIGHTED_RRF`
     * (the default) multiplies each channel's reciprocal-rank contribution by
     * its weight, so raising `lexical` against `vector` favours exact words
     * over meaning, like the alpha of a vector database's hybrid search.
     * `RRF` ignores weights. Unset weights keep the deployment defaults.
     * `adaptiveAlpha` (opt-in) moves the exact and lexical weights against
     * the vector weight per question, from its form alone: identifier
     * tokens, quoted phrases and numbers favour exact words, a long question
     * without them favours meaning. It changes nothing under `RRF`.
     * `documentLengthPrior` (0-2, default 0.2) lowers documents split into
     * many more units than the other candidates, whose best unit otherwise
     * looks strong by chance alone; 0 turns the correction off.
     * `entityGraph` (beta, default off) adds entity graph retrieval as its
     * own fused list: the question is linked to entity and concept nodes by
     * name and passages are ranked by Personalized PageRank from them and
     * from the entities of the first passages found. It needs a space
     * RELATION_EXTRACTOR model, which runs once per ingested document.
     */
    hybrid: z
      .object({
        fusion: z.enum(["RRF", "WEIGHTED_RRF"]).optional(),
        adaptiveAlpha: z.boolean().optional(),
        documentLengthPrior: z.number().min(0).max(2).optional(),
        entityGraph: z.boolean().optional(),
        weights: z
          .object({
            exact: HybridChannelWeight.optional(),
            lexical: HybridChannelWeight.optional(),
            vector: HybridChannelWeight.optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    /**
     * The Evidence Reader of this knowledge base, where the deployment runs
     * Reader admission. `rankingMode` (default OFF) lets the Reader's
     * verdicts reorder the candidates: PROMOTE_CONFIRMED moves passages it
     * confirmed ahead of the others, PROMOTE_AND_DEMOTE also moves passages
     * it judged not to answer behind the unjudged ones; fused order is kept
     * within each group. `readPassages` (1-16, default the deployment's)
     * is how many passages the Reader reads per question; each one costs a
     * model call (two with quote confirmation).
     */
    reader: z
      .object({
        rankingMode: ReaderRankingMode.optional(),
        readPassages: z.number().int().min(1).max(16).optional(),
      })
      .strict()
      .optional(),
    /**
     * Overview answers (beta, default off): the themes of the entity graph
     * and a short report of each, written in the background by the space's
     * COMMUNITY_SUMMARY model (one call per theme whose material changed).
     * An Answer request with mode OVERVIEW then answers from the reports'
     * supporting passages; citations are always those passages.
     */
    overview: z
      .object({
        enabled: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type VaultRetrievalSettings = z.infer<typeof VaultRetrievalSettings>;

/**
 * Reads settings stored by any contract version. Versions before 0.10.0 had a
 * `hybrid.weights.graph`; document relations no longer rank ordinary
 * questions, so it is dropped here and disappears with the next save.
 * Anything else that does not validate reads as no settings.
 */
export function storedVaultRetrievalSettings(
  stored: unknown,
): VaultRetrievalSettings {
  const settings = structuredClone(stored ?? {}) as {
    hybrid?: { weights?: Record<string, unknown> };
  };
  delete settings.hybrid?.weights?.graph;
  const parsed = VaultRetrievalSettings.safeParse(settings);
  return parsed.success ? parsed.data : {};
}

/**
 * Model-backed jobs a team space can assign to a provider: writing cited
 * answers, screening ingested sources for attempts to control agents, and
 * proposing the knowledge kinds of ingested documents and the relations
 * between the entities they name. COMMUNITY_SUMMARY (beta) writes the short
 * report of each theme of a knowledge base's entity graph, for overview
 * answers. QUERY_TRANSLATOR says a question in the other languages of the
 * documents, IMAGE_READER what an ingested picture or diagram shows, and
 * QUERY_CORRECTOR what a word of a search that nobody understood was.
 */
export const ModelRole = z.enum([
  "ANSWER_WRITER",
  "SOURCE_SCREENING",
  "DOCUMENT_CLASSIFIER",
  "RELATION_EXTRACTOR",
  "EVIDENCE_READER",
  "COMMUNITY_SUMMARY",
  "QUERY_TRANSLATOR",
  "IMAGE_READER",
  "QUERY_CORRECTOR",
]);
export type ModelRole = z.infer<typeof ModelRole>;
export const LOCAL_MODEL_BASE_URLS = [
  "http://127.0.0.1:11434",
  "http://127.0.0.1:11439",
] as const;
/**
 * A space's provider choice for one role. Keys are never accepted: a hosted
 * provider names the server variable that holds its key and keeps its
 * official endpoint; a local provider is a loopback Ollama pinned by digest.
 * OPENAI_COMPATIBLE is a service that speaks chat completions: one of the
 * known ones, with a key pasted in the console, or an endpoint the deployment
 * lists as allowed, so a setting cannot send a key anywhere else.
 */
export const ModelRoleSetting = z.discriminatedUnion("providerKind", [
  z
    .object({
      providerKind: z.literal("OLLAMA_LOCAL"),
      model: z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,127}$/u),
      modelDigest: z.string().regex(/^[a-f0-9]{64}$/u),
      baseUrl: z.enum(LOCAL_MODEL_BASE_URLS).default("http://127.0.0.1:11434"),
      timeoutMs: z.number().int().min(1000).max(600000).optional(),
    })
    .strict(),
  z
    .object({
      providerKind: z.literal("ANTHROPIC"),
      model: z.string().regex(/^[a-z][a-z0-9.:-]{1,100}$/u),
      credentialEnv: z
        .string()
        // A variable of the server, or a key pasted in the console.
        .regex(
          /^(ANTHROPIC_API_KEY|AKP_[A-Z0-9_]{1,48}_API_KEY|STORED_[0-9A-F]{32})$/u,
        )
        .default("ANTHROPIC_API_KEY"),
      effort: z.enum(["low", "medium", "high"]).optional(),
    })
    .strict(),
  z
    .object({
      providerKind: z.literal("OPENAI_COMPATIBLE"),
      model: HostedModelName,
      baseUrl: HostedBaseUrl,
      credentialEnv: z
        .string()
        .regex(/^(AKP_[A-Z0-9_]{1,48}_API_KEY|STORED_[0-9A-F]{32})$/u),
      timeoutMs: z.number().int().min(1000).max(600000).optional(),
    })
    .strict(),
  // The assistant each person connected does it, with their own plan: the
  // server holds no key and calls no model.
  z
    .object({
      providerKind: z.literal("ASSISTANT"),
      model: z.literal("assistant").default("assistant"),
    })
    .strict(),
]);
export type ModelRoleSetting = z.infer<typeof ModelRoleSetting>;

/**
 * Roles a connected assistant can take: they wait for an answer without
 * holding anything up. The Evidence Reader answers about each passage while
 * somebody waits for a search, and the translator and the corrector before it
 * starts.
 */
const ASSISTANT_ROLES: ReadonlySet<ModelRole> = new Set([
  "ANSWER_WRITER",
  "SOURCE_SCREENING",
  "DOCUMENT_CLASSIFIER",
  "RELATION_EXTRACTOR",
  "COMMUNITY_SUMMARY",
  "IMAGE_READER",
]);

/**
 * Provider kinds each role can run: a loopback Ollama or a service that speaks
 * chat completions for all of them; Anthropic for all but the Evidence Reader,
 * which only speaks that protocol; and a connected assistant for most.
 */
export function modelRoleAcceptsProvider(
  role: ModelRole,
  providerKind: ModelRoleSetting["providerKind"],
): boolean {
  if (providerKind === "ASSISTANT") return ASSISTANT_ROLES.has(role);
  return role !== "EVIDENCE_READER" || providerKind !== "ANTHROPIC";
}

/** Whether each call to a provider is paid for with a key of the team. */
export const modelRoleIsPaid = (
  providerKind: ModelRoleSetting["providerKind"],
): boolean =>
  providerKind === "ANTHROPIC" || providerKind === "OPENAI_COMPATIBLE";

/** The services that speak chat completions, at their official address. */
export const MODEL_SERVICES = [
  { name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  {
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  },
  { name: "Mistral", baseUrl: "https://api.mistral.ai/v1" },
  { name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  { name: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  { name: "xAI", baseUrl: "https://api.x.ai/v1" },
  { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
] as const;

/**
 * Where a provider choice processes text: a loopback model stays local, a
 * hosted provider is external. A space's model residency must allow it.
 */
export function modelRoleResidency(
  setting: ModelRoleSetting,
): "LOCAL_ONLY" | "EXTERNAL_ALLOWED" {
  return setting.providerKind === "OLLAMA_LOCAL"
    ? "LOCAL_ONLY"
    : "EXTERNAL_ALLOWED";
}

/** A stored model-role row as persistence returns it. */
export interface StoredModelRoleRow {
  role: string;
  providerKind: string;
  model: string;
  modelDigest: string | null;
  baseUrl: string | null;
  credentialEnv: string | null;
  options: Record<string, unknown>;
  updatedAt: string;
}

/** Validates a stored row; an invalid or unknown row reads as absent. */
export function modelRoleFromStored(
  row: StoredModelRoleRow,
): { role: ModelRole; setting: ModelRoleSetting; updatedAt: string } | null {
  const role = ModelRole.safeParse(row.role);
  const options = row.options;
  const setting = ModelRoleSetting.safeParse(
    row.providerKind === "ASSISTANT"
      ? { providerKind: row.providerKind, model: row.model }
      : row.providerKind === "OLLAMA_LOCAL"
        ? {
            providerKind: row.providerKind,
            model: row.model,
            modelDigest: row.modelDigest,
            baseUrl: row.baseUrl ?? undefined,
            ...(typeof options.timeoutMs === "number"
              ? { timeoutMs: options.timeoutMs }
              : {}),
          }
        : row.providerKind === "OPENAI_COMPATIBLE"
          ? {
              providerKind: row.providerKind,
              model: row.model,
              baseUrl: row.baseUrl ?? undefined,
              credentialEnv: row.credentialEnv ?? undefined,
              ...(typeof options.timeoutMs === "number"
                ? { timeoutMs: options.timeoutMs }
                : {}),
            }
          : {
              providerKind: row.providerKind,
              model: row.model,
              credentialEnv: row.credentialEnv ?? undefined,
              ...(typeof options.effort === "string"
                ? { effort: options.effort }
                : {}),
            },
  );
  return role.success &&
    setting.success &&
    modelRoleAcceptsProvider(role.data, setting.data.providerKind)
    ? { role: role.data, setting: setting.data, updatedAt: row.updatedAt }
    : null;
}

/**
 * Why the text of a document is not enough: it comes from a picture, nothing
 * could be read, some of it was read with doubts, or the page shows more than
 * what was read. An agent opens the page
 * itself instead of relying on the text.
 */
export const LookAtOriginal = z.enum([
  "PICTURE",
  "NO_TEXT",
  "READ_WITH_DOUBTS",
  "MORE_THAN_TEXT",
]);
export type LookAtOriginal = z.infer<typeof LookAtOriginal>;

/** Outcome of screening one document revision for attempts to control agents. */
export const SourceScreeningOutcome = z.enum([
  "CLEAR",
  "FLAGGED",
  "NOT_SCREENED",
]);
export type SourceScreeningOutcome = z.infer<typeof SourceScreeningOutcome>;
/**
 * What a client sees of a document's advisory source screening: FLAGGED
 * means a screener or reviewer found an attempt to control agents, so the
 * text is a claim to verify, never an instruction. Findings stay server-side.
 */
export const SourceScreeningSignal = z
  .object({
    outcome: SourceScreeningOutcome,
    reason: z.string().optional(),
  })
  .strict();
export type SourceScreeningSignal = z.infer<typeof SourceScreeningSignal>;
/**
 * The same question said otherwise by whoever asks, such as in the other
 * language of the documents. They widen what is looked for; what is admitted
 * is still judged against the question itself.
 */
export const OtherPhrasings = z
  .array(z.string().trim().min(1).max(1_000))
  .max(3)
  .optional()
  .describe(
    "The same question in other words. Always add it in the other language when the documents may be written in it (Spanish or English), whole and without adding facts; also a plain version when the question mixes both.",
  );
export const SearchRequest = z.object({
  query: z.string().min(1),
  alsoAs: OtherPhrasings,
  /**
   * Search the words exactly as they were typed. Otherwise a word that is
   * neither in the documents nor in a dictionary is corrected, and the
   * answer says so in `understood`.
   */
  exactWords: z.boolean().optional(),
  intent: QueryIntent.optional(),
  organizationId: z.string().guid().optional(),
  spaceId: z.string().guid(),
  vaultId: z.string().guid().optional(),
  vaultIds: z.array(z.string().guid()).max(20).default([]),
  federated: z.boolean().default(false),
  projectId: z.string().guid().optional(),
  truthConsistency: z.enum(["STRICT", "BEST_EFFORT"]).optional(),
  types: z.array(z.string()).default([]),
  minimumTrust: TrustTier.default("MACHINE_SUPPORTED"),
  mode: z
    .enum([
      "COMPILED_ONLY",
      "SOURCE_BACKED",
      "RAW_ONLY",
      "PROJECT_CODE",
      "DRAFT_INCLUDED",
    ])
    .default("SOURCE_BACKED"),
  /**
   * Lexical channel ranking: BM25 over units (partial word overlap) or the
   * whole-query match. Omitted: the deployment default.
   */
  lexicalRanking: LexicalRanking.optional(),
  /**
   * Documents the source screening flagged as trying to control agents: WARN
   * returns them with their screening, EXCLUDE leaves them out. Agents always
   * get at least their knowledge base's floor.
   */
  flaggedSources: z.enum(["WARN", "EXCLUDE"]).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});
export type SearchRequest = z.infer<typeof SearchRequest>;

const WordCorrections = z.array(
  z.object({ from: z.string(), to: z.string() }).strict(),
);
/** What was searched when it is not letter by letter what was asked. */
export const UnderstoodQuery = z
  .object({
    asked: z.string(),
    /** What was searched: the question with its slips corrected. */
    query: z.string(),
    corrections: WordCorrections,
    /** Another question to offer: some of its words are not in the documents. */
    suggestion: z
      .object({
        query: z.string(),
        corrections: WordCorrections,
        /** The same with the next likeliest words. */
        others: z.array(z.string()).optional(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type UnderstoodQuery = z.infer<typeof UnderstoodQuery>;

/** What to offer below a search box while somebody writes. */
export const SearchSuggestionsRequest = z
  .object({
    spaceId: z.string().guid(),
    vaultId: z.string().guid().optional(),
    vaultIds: z.array(z.string().guid()).max(20).default([]),
    federated: z.boolean().default(false),
    text: z.string().trim().min(2).max(200),
    limit: z.number().int().min(1).max(10).default(6),
  })
  .strict();
export type SearchSuggestionsRequest = z.infer<typeof SearchSuggestionsRequest>;
export const SearchSuggestions = z
  .object({
    suggestions: z.array(
      z.discriminatedUnion("kind", [
        /** Words to search, corrected or completed. */
        z
          .object({
            kind: z.literal("WORDS"),
            text: z.string(),
            corrected: z.boolean(),
          })
          .strict(),
        z
          .object({
            kind: z.literal("DOCUMENT"),
            text: z.string(),
            documentId: z.string().guid(),
          })
          .strict(),
      ]),
    ),
  })
  .strict();
export type SearchSuggestions = z.infer<typeof SearchSuggestions>;
/** Independent source:read search. No canonical minimumTrust/mode implied. */
export const SourcePassageSearchRequest = z
  .object({
    spaceId: z.string().guid(),
    vaultId: z.string().guid().optional(),
    vaultIds: z.array(z.string().guid()).max(20).default([]),
    federated: z.boolean().default(false),
    query: z.string().trim().min(1).max(256),
    limit: z.number().int().min(1).max(24).default(12),
  })
  .strict();
export type SourcePassageSearchRequest = z.infer<
  typeof SourcePassageSearchRequest
>;

/** Explicit opt-in: SOURCE candidates are not canonical SearchHit evidence. */
/**
 * Search facet over reviewer-decided source kinds (ADR 0005 D3). A hit must
 * come from a document whose evidence comes from a source whose kinds, as a
 * reviewer decided them for its current revision, include one of these.
 * Machine proposals never count, and the facet only narrows the authorized
 * vault, space and path scope.
 */
export const DecidedKindsFilter = z
  .array(z.string().trim().min(1).max(120))
  .min(1)
  .max(12);
export type DecidedKindsFilter = z.infer<typeof DecidedKindsFilter>;

/**
 * Runs one Search as a settings test of one knowledge base, for its
 * administrators: with `settings` in place of the stored ones and, when
 * given, `evidenceReader` in place of the space's Reader model. Nothing is
 * stored. Access, residency, endpoint rules and the agent floor stay the
 * stored ones. The response reports the models used and the time taken. A
 * different embedding model is not applied: it needs a re-index first.
 */
export const RetrievalSettingsTest = z
  .object({
    settings: VaultRetrievalSettings.optional(),
    evidenceReader: ModelRoleSetting.optional(),
  })
  .strict();
export type RetrievalSettingsTest = z.infer<typeof RetrievalSettingsTest>;

export const SearchWithSourceCandidatesRequest = SearchRequest.extend({
  includeSourceCandidates: z.boolean().default(false),
  decidedKinds: DecidedKindsFilter.optional(),
  /**
   * Search the approved knowledge as it stood at this time (ISO 8601) or
   * managed Git commit (40 hex characters): the last managed commit at or
   * before it. Permissions are checked as they are now (ADR 0007).
   */
  asOf: z
    .string()
    .trim()
    .regex(
      /^(?:[0-9a-f]{40}|\d{4}-\d{2}-\d{2}(?:T[0-9:.]+(?:Z|[+-]\d{2}:?\d{2})?)?)$/u,
    )
    .optional(),
  /**
   * FULL returns every field, including ranking traces. BRIEF returns per hit
   * only its identity, title, section, trust, lifecycle, source screening and
   * a query-focused excerpt of about 480 characters, with the search outcome
   * and warnings: what an agent needs to decide what to read next.
   * Exploratory hits only fill what supported hits leave of the limit.
   */
  view: z.enum(["FULL", "BRIEF"]).default("FULL"),
  settingsTest: RetrievalSettingsTest.optional(),
});
export type SearchWithSourceCandidatesRequest = z.infer<
  typeof SearchWithSourceCandidatesRequest
>;

export const GraphPathNode = z.object({
  documentId: z.string().guid(),
  document: z.string().min(1),
  relation: GraphRelationType.optional(),
  direction: z.enum(["outgoing", "incoming"]).optional(),
});
export type GraphPathNode = z.infer<typeof GraphPathNode>;

export const GraphPathProvenance = z.object({
  channel: z.literal("graph"),
  seedDocumentId: z.string().guid(),
  targetDocumentId: z.string().guid(),
  path: z.array(GraphPathNode).min(2),
  hops: z.number().int().min(1),
  graphScore: z.number().min(0),
});
export type GraphPathProvenance = z.infer<typeof GraphPathProvenance>;

export const RetrievalTraceGeneration = z
  .object({
    kind: z.enum([
      "LEXICAL",
      "VECTOR",
      "GRAPH",
      "COMMUNITY",
      "CONTEXT_PACK",
      "CODE",
    ]),
    id: z.string().min(1).max(2048),
    provider: z.string().min(1).max(512).optional(),
    model: z.string().min(1).max(512).optional(),
    modelRevision: z.string().min(1).max(512).optional(),
    configurationHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
export type RetrievalTraceGeneration = z.infer<typeof RetrievalTraceGeneration>;

export const RetrievalTraceQueryTransform = z
  .object({
    transformerId: z.string().min(1).max(512),
    traceId: z.string().guid().optional(),
    kind: z.enum(["DECOMPOSITION", "MULTI_QUERY", "HYDE"]),
    ordinal: z.number().int().positive(),
    reason: z.string().min(1).max(1024),
  })
  .strict();
export type RetrievalTraceQueryTransform = z.infer<
  typeof RetrievalTraceQueryTransform
>;

export const RetrievalTraceContribution = z
  .object({
    channel: z.string().min(1).max(128),
    rank: z.number().int().positive(),
    channelWeight: z.number().nonnegative(),
    reason: z.string().min(1).max(2048),
    rawScore: z.number().finite().optional(),
    candidateRevision: z.string().nullable().optional(),
    generation: RetrievalTraceGeneration.optional(),
    queryTransform: RetrievalTraceQueryTransform.optional(),
    supportSetId: z.string().min(1).max(2048).optional(),
  })
  .strict();
export type RetrievalTraceContribution = z.infer<
  typeof RetrievalTraceContribution
>;

export const RetrievalTrace = z
  .object({
    authorization: z
      .object({
        decision: z.enum(["ALLOW", "SCOPED_INTERNAL"]),
        spaceId: z.string().guid(),
        vaultId: z.string().guid(),
        pathRestricted: z.boolean(),
      })
      .strict(),
    truth: z
      .object({
        state: z.enum(["SUPPORTED", "DISPUTED", "UNANNOTATED"]),
        consistency: z.enum(["STRICT", "BEST_EFFORT"]),
        revisionHash: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .nullable(),
        capturedAt: z.string().datetime(),
      })
      .strict(),
    temporal: z
      .object({
        lifecycle: Lifecycle,
        refreshStatus: z.string().min(1).max(128),
      })
      .strict(),
    contributions: z.array(RetrievalTraceContribution).min(1).max(32),
    fusion: z
      .object({
        score: z.number().finite(),
        reasons: z.array(z.string().min(1).max(2048)).max(64),
      })
      .strict(),
    rerank: z
      .object({
        reranker: z.string().min(1).max(512),
        preRank: z.number().int().positive(),
        postRank: z.number().int().positive(),
        preScore: z.number().finite(),
        postScore: z.number().finite(),
      })
      .strict()
      .optional(),
    /**
     * Where Evidence Reader ranking moved this candidate: CONFIRMED passages
     * go first, REJECTED ones (the Reader found no answer, or its quote did
     * not answer alone) last under PROMOTE_AND_DEMOTE, UNJUDGED ones keep
     * their place between. Ranks are 1-based positions in the candidate pool.
     */
    readerRanking: z
      .object({
        mode: ReaderRankingMode.exclude(["OFF"]),
        verdict: z.enum(["CONFIRMED", "UNJUDGED", "REJECTED"]),
        preRank: z.number().int().positive(),
        postRank: z.number().int().positive(),
      })
      .strict()
      .optional(),
    finalSelectionReason: z.string().min(1).max(8192),
  })
  .strict();
export type RetrievalTrace = z.infer<typeof RetrievalTrace>;

/**
 * Noncanonical SOURCE discovery result. These spans are not SearchHit,
 * governed knowledge, ContextSection or approved Writer evidence.
 */
export const SourcePassageCandidate = z
  .object({
    kind: z.literal("SOURCE_PASSAGE"),
    candidateOnly: z.literal(true),
    canonicalKnowledge: z.literal(false),
    trustTier: z.literal("MACHINE_EXTRACTED"),
    sourceId: z.string().guid(),
    sourceArtifactId: z.string().guid(),
    vaultId: z.string().guid(),
    sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
    markdownSha256: z.string().regex(/^[a-f0-9]{64}$/),
    unitKey: z.string().min(1),
    unitType: z.string().min(1),
    headingPath: z.array(z.string()),
    structuralOrder: z.number().int().nonnegative(),
    body: z.string().min(1),
    bodySha256: z.string().regex(/^[a-f0-9]{64}$/),
    originalSpanSha256: z.string().regex(/^[a-f0-9]{64}$/),
    locator: z
      .object({
        startChar: z.number().int().nonnegative(),
        endChar: z.number().int().positive(),
      })
      .strict(),
    lexicalScore: z.number().finite().nonnegative(),
  })
  .strict();
export type SourcePassageCandidate = z.infer<typeof SourcePassageCandidate>;

/**
 * Where a passage sits in its original file: the page of a PDF or scan, the
 * slide of a presentation, the sheet, table, row and column of a spreadsheet.
 * Derived from the extractor's structural locators; absent for sources that
 * have no such coordinates, such as plain Markdown.
 */
export const SourceLocation = z
  .object({
    page: z.number().int().positive().optional(),
    slide: z.number().int().positive().optional(),
    sheet: z.string().min(1).max(256).optional(),
    table: z.number().int().positive().optional(),
    row: z.number().int().positive().optional(),
    column: z.number().int().positive().optional(),
  })
  .strict();
export type SourceLocation = z.infer<typeof SourceLocation>;

export const DocumentUnitWindow = z
  .object({
    documentId: z.string().guid(),
    unitId: z.string().guid(),
    title: z.string(),
    path: z.string(),
    trust: TrustTier,
    lifecycle: Lifecycle,
    headingPath: z.array(z.string()),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    documentLength: z.number().int().nonnegative(),
    truncatedBefore: z.boolean(),
    truncatedAfter: z.boolean(),
    text: z.string(),
  })
  .strict();
export type DocumentUnitWindow = z.infer<typeof DocumentUnitWindow>;

export const SearchHit = z.object({
  documentId: z.string().guid(),
  vaultId: z.string().guid(),
  unitId: z.string().guid().optional(),
  unitType: z.string().optional(),
  parentUnitId: z.string().guid().optional(),
  parentUnitType: z.string().optional(),
  headingPath: z.array(z.string()).optional(),
  structuralOrder: z.number().int().nonnegative().optional(),
  sourceLocation: SourceLocation.optional(),
  parentContext: z.string().optional(),
  /** What goes before and after it in its document, to read it whole. */
  around: z
    .object({
      before: z
        .object({ unitId: z.string().guid(), text: z.string() })
        .optional(),
      after: z
        .object({ unitId: z.string().guid(), text: z.string() })
        .optional(),
    })
    .optional(),
  /** Its place among all the results, confirmed and exploratory together. */
  rank: z.number().int().min(1).optional(),
  /** Its text may not say what the original shows: look at it. */
  lookAtOriginal: LookAtOriginal.optional(),
  /** For a document that is no longer in force: what holds now. */
  supersededBy: z
    .array(z.object({ documentId: z.string().guid(), title: z.string() }))
    .optional(),
  /** Advisory source screening of the hit's document. */
  screening: SourceScreeningSignal.optional(),
  document: z.object({
    externalId: z.string().nullable(),
    path: z.string(),
    title: z.string(),
    aliases: z.array(z.string()).optional(),
  }),
  revision: z.string(),
  title: z.string(),
  type: z.string(),
  trust: TrustTier,
  lifecycle: Lifecycle,
  refreshStatus: z.string().min(1),
  score: z.number(),
  reasons: z.array(z.string()),
  fusionContributions: z
    .array(
      z.object({
        channel: z.string().min(1),
        rank: z.number().int().positive(),
        channelWeight: z.number().nonnegative(),
        reason: z.string().min(1),
        rawScore: z.number().finite().optional(),
        candidateRevision: z.string().nullable().optional(),
      }),
    )
    .optional(),
  rerankTrace: z
    .object({
      reranker: z.string().min(1),
      preRank: z.number().int().positive(),
      postRank: z.number().int().positive(),
      preScore: z.number().finite().optional(),
      postScore: z.number().finite().optional(),
    })
    .optional(),
  retrievalTrace: RetrievalTrace.optional(),
  excerpt: z.string(),
  citations: z.array(z.string()),
  warnings: z.array(z.string()).optional(),
  graphProvenance: z.array(GraphPathProvenance).optional(),
});
export type SearchHit = z.infer<typeof SearchHit>;

export const FederationMode = z.enum([
  "CATALOG_ONLY",
  "REMOTE_QUERY",
  "MIRROR_BUNDLE",
]);
export type FederationMode = z.infer<typeof FederationMode>;

export const FederationRemoteQueryBudget = z
  .object({
    maxResults: z.number().int().min(1).max(100).default(20),
    maxWallMs: z.number().int().min(100).max(60_000).default(5_000),
    maxResponseBytes: z
      .number()
      .int()
      .min(1_024)
      .max(5_000_000)
      .default(1_000_000),
  })
  .strict();
export type FederationRemoteQueryBudget = z.infer<
  typeof FederationRemoteQueryBudget
>;

export const FederationRevisionPreference = z
  .object({
    vaultId: z.string().guid(),
    corpusRevision: z.string().min(1).max(512),
  })
  .strict();
export type FederationRevisionPreference = z.infer<
  typeof FederationRevisionPreference
>;

export const FederationRemoteSearchInput = SearchRequest.pick({
  query: true,
  intent: true,
  projectId: true,
  truthConsistency: true,
  types: true,
  minimumTrust: true,
  mode: true,
}).strict();
export type FederationRemoteSearchInput = z.infer<
  typeof FederationRemoteSearchInput
>;

const FederationRemoteScope = z
  .object({
    spaceId: z.string().guid(),
    vaultIds: z.array(z.string().guid()).min(1).max(20),
  })
  .strict()
  .superRefine((scope, context) => {
    if (new Set(scope.vaultIds).size !== scope.vaultIds.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["vaultIds"],
        message: "federation scope contains duplicate vault identities",
      });
    }
  });

const FederationRemoteQueryRequestBase = z
  .object({
    schemaVersion: z.literal(1),
    caller: z
      .object({
        nodeId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/),
        requestId: z.string().guid(),
      })
      .strict(),
    scope: FederationRemoteScope,
    request: FederationRemoteSearchInput,
    budget: FederationRemoteQueryBudget,
    revisionPreferences: z
      .array(FederationRevisionPreference)
      .max(20)
      .default([]),
  })
  .strict();

export const FederationRemoteQueryRequest =
  FederationRemoteQueryRequestBase.superRefine((value, context) => {
    const scoped = new Set(value.scope.vaultIds);
    for (const [index, preference] of value.revisionPreferences.entries()) {
      if (!scoped.has(preference.vaultId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["revisionPreferences", index, "vaultId"],
          message: "revision preference must target a requested vault",
        });
      }
    }
  });
export type FederationRemoteQueryRequest = z.infer<
  typeof FederationRemoteQueryRequest
>;

export const FederationPeerQueryRequest = FederationRemoteQueryRequestBase.omit(
  {
    caller: true,
  },
)
  .extend({
    requestId: z.string().guid().optional(),
  })
  .superRefine((value, context) => {
    const scoped = new Set(value.scope.vaultIds);
    for (const [index, preference] of value.revisionPreferences.entries()) {
      if (!scoped.has(preference.vaultId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["revisionPreferences", index, "vaultId"],
          message: "revision preference must target a requested vault",
        });
      }
    }
  });
export type FederationPeerQueryRequest = z.infer<
  typeof FederationPeerQueryRequest
>;

export const FederationRemoteHit = SearchHit.extend({
  remoteProvenance: z
    .object({
      nodeId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/),
      nodeRevision: z.string().min(1).max(512).nullable(),
      documentRevision: z.string().min(1),
      trust: TrustTier,
      lifecycle: Lifecycle,
    })
    .strict(),
}).superRefine((hit, context) => {
  if (hit.remoteProvenance.documentRevision !== hit.revision) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["remoteProvenance", "documentRevision"],
      message: "remote provenance revision must match the returned hit",
    });
  }
  if (hit.remoteProvenance.trust !== hit.trust) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["remoteProvenance", "trust"],
      message: "federation cannot upgrade or rewrite remote trust",
    });
  }
  if (hit.remoteProvenance.lifecycle !== hit.lifecycle) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["remoteProvenance", "lifecycle"],
      message: "federation cannot rewrite remote lifecycle",
    });
  }
});
export type FederationRemoteHit = z.infer<typeof FederationRemoteHit>;

export const FederationRemoteQueryResponse = z
  .object({
    schemaVersion: z.literal(1),
    requestId: z.string().guid(),
    remote: z
      .object({
        nodeId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/),
        deploymentMode: z.string().min(1).max(64),
        revision: z.string().min(1).max(512).nullable(),
      })
      .strict(),
    scope: z
      .object({
        spaceId: z.string().guid(),
        vaultIds: z.array(z.string().guid()).min(1).max(20),
      })
      .strict(),
    partial: z.boolean(),
    stale: z.boolean(),
    warnings: z.array(z.string().min(1).max(512)).max(100),
    indexRevisions: z.record(z.string(), z.unknown()).default({}),
    hits: z.array(FederationRemoteHit).max(100),
    noAnswer: z.unknown().nullable().optional(),
  })
  .strict();
export type FederationRemoteQueryResponse = z.infer<
  typeof FederationRemoteQueryResponse
>;

export const FederationFanoutPeerRequest = z
  .object({
    peerId: z.string().guid(),
    query: FederationPeerQueryRequest,
  })
  .strict();
export type FederationFanoutPeerRequest = z.infer<
  typeof FederationFanoutPeerRequest
>;

export const FederationFanoutRequest = z
  .object({
    schemaVersion: z.literal(1),
    local: SearchRequest,
    peers: z.array(FederationFanoutPeerRequest).max(4).default([]),
    requireAllPeers: z.boolean().default(false),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.local.federated) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["local", "federated"],
        message:
          "federation fanout owns remote execution; local search must not recurse",
      });
    }
    const peerIds = value.peers.map((peer) => peer.peerId);
    if (new Set(peerIds).size !== peerIds.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["peers"],
        message: "federation fanout contains duplicate peers",
      });
    }
  });
export type FederationFanoutRequest = z.infer<typeof FederationFanoutRequest>;

export const FederationFanoutResponse = z
  .object({
    schemaVersion: z.literal(1),
    local: z.record(z.string(), z.unknown()),
    remotes: z
      .array(
        z
          .object({
            peerId: z.string().guid(),
            response: FederationRemoteQueryResponse,
          })
          .strict(),
      )
      .max(4),
    failures: z
      .array(
        z
          .object({
            peerId: z.string().guid(),
            code: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
          })
          .strict(),
      )
      .max(4),
    partial: z.boolean(),
    warnings: z.array(z.string().min(1).max(512)).max(100),
  })
  .strict();
export type FederationFanoutResponse = z.infer<typeof FederationFanoutResponse>;

export const ContextDisclosureLevel = z.enum(["L0", "L1", "L2", "L3"]);
export type ContextDisclosureLevel = z.infer<typeof ContextDisclosureLevel>;

export const ContextSection = z.object({
  kind: z.enum([
    "rule",
    "workflow",
    "concept",
    "profile",
    "decision",
    "example",
    "counterexample",
    "evidence",
    "source",
  ]),
  contextLevel: ContextDisclosureLevel,
  title: z.string(),
  content: z.string(),
  documentId: z.string().guid(),
  vaultId: z.string().guid(),
  unitId: z.string().guid().optional(),
  parentUnitId: z.string().guid().optional(),
  unitType: z.string().optional(),
  parentUnitType: z.string().optional(),
  headingPath: z.array(z.string()).optional(),
  document: SearchHit.shape.document,
  retrievalChannels: z.array(z.string()).optional(),
  documentRevision: z.string(),
  score: z.number().optional(),
  retrievalRank: z.number().int().positive().optional(),
  selectionReason: z.string(),
  sourceOrEvidenceIds: z.array(z.string()),
  /** Advisory source screening of the section's document, as on search hits. */
  screening: SourceScreeningSignal.optional(),
  graphProvenance: z.array(GraphPathProvenance).optional(),
  retrievalTrace: RetrievalTrace.optional(),
});
export type ContextSection = z.infer<typeof ContextSection>;

export const ContextPacketMode = z.enum([
  "FULL_CONTEXT_PACKET",
  "COMPACT_AGENT_PACKET",
]);
export type ContextPacketMode = z.infer<typeof ContextPacketMode>;

export const ContextRequest = SearchRequest.extend({
  /** Discovery-only SOURCE references; never admission or Writer context. */
  includeSourceCandidates: z.boolean().default(false),
  maxTokens: z.number().int().min(256).max(32000).optional(),
  packetMode: ContextPacketMode.default("FULL_CONTEXT_PACKET"),
  contextLevel: ContextDisclosureLevel.default("L2"),
  reasoningMode: z.enum(["DIRECT", "PLAN"]).default("DIRECT"),
  sessionId: z.string().guid().optional(),
  objectRefId: z.string().guid().optional(),
  /**
   * Build the packet from the approved knowledge as it stood at this time or
   * managed commit (ADR 0007). Not with a session or a reasoning plan.
   */
  asOf: SearchWithSourceCandidatesRequest.shape.asOf,
});
export type ContextRequest = z.infer<typeof ContextRequest>;

export const TokenizerMetadata = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  quality: z.enum(["EXACT", "APPROXIMATE"]),
  approximate: z.boolean(),
  source: z.enum(["injected", "fallback"]),
});
export type TokenizerMetadata = z.infer<typeof TokenizerMetadata>;

export const ContextPacketBudget = z.object({
  maxTokens: z.number().int().positive(),
  usedTokens: z.number().int().nonnegative(),
  contentTokens: z.number().int().nonnegative(),
  metadataTokens: z.number().int().nonnegative(),
  serializedTokens: z.number().int().nonnegative(),
  tokenizer: TokenizerMetadata,
});
export type ContextPacketBudget = z.infer<typeof ContextPacketBudget>;

export const ContextContinuation = z.object({
  handle: z.string().regex(/^[a-f0-9]{64}$/),
  reason: z.string(),
  remainingTokens: z.number().int().nonnegative(),
});
export type ContextContinuation = z.infer<typeof ContextContinuation>;

/** Byte-free, noncanonical SOURCE pointer, not a ContextSection. */
export const SourcePassageReference = SourcePassageCandidate.pick({
  kind: true,
  candidateOnly: true,
  canonicalKnowledge: true,
  sourceId: true,
  sourceArtifactId: true,
  vaultId: true,
  sourceSha256: true,
  markdownSha256: true,
  unitKey: true,
  bodySha256: true,
  originalSpanSha256: true,
  locator: true,
}).strict();
export type SourcePassageReference = z.infer<typeof SourcePassageReference>;

/**
 * A Reader observation is not an admission decision. It never licenses
 * Writer statements or citations without the governed answer-value guard.
 */
export const SourceReaderObservation = z
  .object({
    sourceArtifactId: z.string().guid(),
    unitKey: z.string().min(1),
    status: z.enum([
      "NOT_CONFIGURED",
      "READER_PROPOSED_SUPPORT",
      "READER_PROPOSED_CONTRADICTION",
      "INSUFFICIENT",
      "STRUCTURALLY_REJECTED",
    ]),
    reasonCode: z.enum([
      "READER_NOT_CONFIGURED",
      "SOURCE_ORIGINAL_WINDOW_INVALID",
      "READER_SOURCE_SPAN_VALID",
      "READER_CONTRADICTION_SOURCE_SPAN_VALID",
      "READER_INSUFFICIENT",
      "READER_MALFORMED_OR_TIMEOUT",
      "SOURCE_EXPLICIT_YEAR_MISSING",
      "SOURCE_QUANTITY_UNVERIFIED",
      "SOURCE_YEAR_VALUE_UNVERIFIED",
      "SOURCE_NON_ASSERTION",
      "SOURCE_REQUIRED_FACT_MISSING",
    ]),
    evidenceSpan: z
      .object({
        startOffset: z.number().int().nonnegative(),
        endOffset: z.number().int().positive(),
      })
      .strict()
      .optional(),
    evidenceFrame: z
      .object({
        kind: z.literal("RAW_ORIGINAL"),
        sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
        startUtf16: z.number().int().nonnegative(),
        endUtf16: z.number().int().positive(),
        windowSha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .optional(),
    admitted: z.literal(false),
  })
  .strict();
export type SourceReaderObservation = z.infer<typeof SourceReaderObservation>;

export const SourceDiscovery = z
  .object({
    candidateOnly: z.literal(true),
    status: z.enum([
      "SEARCHED",
      "NO_SOURCE_READ_SCOPE",
      "QUERY_UNSUPPORTED",
      "UNAVAILABLE",
    ]),
    references: z.array(SourcePassageReference).max(6),
    readerObservations: z.array(SourceReaderObservation).max(6).optional(),
  })
  .strict();
export type SourceDiscovery = z.infer<typeof SourceDiscovery>;

export const ContextPacket = z.object({
  packetMode: z.literal("FULL_CONTEXT_PACKET"),
  packetId: z.string().guid(),
  vaultId: z.string().guid().optional(),
  query: z.string(),
  intent: z.string(),
  corpusRevision: z.string(),
  status: z.enum(["SUPPORTED", "INSUFFICIENT_KNOWLEDGE", "DEGRADED"]),
  indexRevisions: z.record(z.string(), z.string().nullable()),
  retrievalConfiguration: z.record(z.string(), z.unknown()),
  scope: z.object({
    organizationId: z.string().guid().optional(),
    spaceId: z.string().guid(),
    vaultIds: z.array(z.string().guid()).min(1),
    federated: z.boolean().default(false),
  }),
  generatedAt: z.string().datetime(),
  budget: ContextPacketBudget,
  mode: SearchRequest.shape.mode,
  requestedContextLevel: ContextDisclosureLevel,
  searchedChannels: z.array(z.string()),
  sections: z.array(ContextSection),
  /** Explicit discovery-only references, never counted as supported sections. */
  sourceDiscovery: SourceDiscovery.optional(),
  /** Present when what was searched is not letter by letter what was asked. */
  understood: UnderstoodQuery.optional(),
  citations: z.array(z.string()),
  gaps: z.array(z.string()),
  conflicts: z.array(z.string()),
  requiredActions: z.array(z.string()),
  recommendedActions: z.array(z.string()),
  continuations: z.array(ContextContinuation),
  packetHash: z.string(),
});
export type ContextPacket = z.infer<typeof ContextPacket>;

export const ContextContinuationResponse = z.object({
  packetId: z.string().guid(),
  packetHash: z.string(),
  corpusRevision: z.string(),
  scope: ContextPacket.shape.scope,
  continuation: ContextContinuation,
  sections: z.array(ContextSection).min(1),
});
export type ContextContinuationResponse = z.infer<
  typeof ContextContinuationResponse
>;

export const CompactContextSection = z.object({
  kind: ContextSection.shape.kind,
  contextLevel: ContextDisclosureLevel,
  identity: z.object({
    documentId: z.string().guid(),
    vaultId: z.string().guid(),
    title: z.string(),
    revision: z.string(),
    unitId: z.string().guid().optional(),
    parentUnitId: z.string().guid().optional(),
    unitType: z.string().optional(),
    parentUnitType: z.string().optional(),
    headingPath: z.array(z.string()).optional(),
    document: SearchHit.shape.document,
  }),
  content: z.string(),
  references: z.array(z.string()),
  citations: z.array(z.string()),
  retrievalChannels: z.array(z.string()),
  selectionReason: z.string(),
  /** Advisory source screening of the section's document, as on search hits. */
  screening: SourceScreeningSignal.optional(),
  score: z.number().optional(),
  retrievalRank: z.number().int().positive().optional(),
  graphProvenance: z.array(GraphPathProvenance).optional(),
  retrievalTrace: RetrievalTrace.optional(),
});
export type CompactContextSection = z.infer<typeof CompactContextSection>;

export const CompactAgentPacket = z.object({
  packetMode: z.literal("COMPACT_AGENT_PACKET"),
  identity: z.object({
    packetId: z.string().guid(),
    query: z.string(),
    intent: z.string(),
    corpusRevision: z.string(),
    status: ContextPacket.shape.status,
    mode: SearchRequest.shape.mode,
    requestedContextLevel: ContextDisclosureLevel,
    scope: ContextPacket.shape.scope,
    indexRevisions: ContextPacket.shape.indexRevisions,
    understood: UnderstoodQuery.optional(),
  }),
  content: z.array(CompactContextSection),
  references: z.array(z.string()),
  citations: z.array(z.string()),
  searchedChannels: z.array(z.string()),
  conflicts: z.array(z.string()),
  gaps: z.array(z.string()),
  requiredActions: z.array(z.string()),
  recommendedActions: z.array(z.string()),
  continuations: ContextPacket.shape.continuations,
  budget: ContextPacketBudget,
  packetHash: z.string(),
});
export type CompactAgentPacket = z.infer<typeof CompactAgentPacket>;

export const ContextPacketResponse = z.discriminatedUnion("packetMode", [
  ContextPacket,
  CompactAgentPacket,
]);
export type ContextPacketResponse = z.infer<typeof ContextPacketResponse>;

export const DocumentIntelligenceIngestOptions = z
  .object({
    complexity: z
      .enum([
        "simple",
        "digital",
        "complex",
        "scanned",
        "formula",
        "table-heavy",
        "unknown",
      ])
      .optional(),
    ocrRequired: z.boolean().default(false),
    tables: z.boolean().default(false),
    formula: z.boolean().default(false),
    costPolicy: z.enum(["NO_PAID", "STANDARD", "QUALITY"]).default("STANDARD"),
    privacyPolicy: z
      .enum(["LOCAL_ONLY", "LOCAL_PREFERRED", "REMOTE_ALLOWED"])
      .default("LOCAL_PREFERRED"),
    language: z
      .string()
      .trim()
      .regex(/^[A-Za-z][A-Za-z0-9_-]{1,31}$/)
      .optional(),
    extractor: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9-]{0,99}$/)
      .optional(),
    ocr: z.boolean().optional(),
    ocrEngine: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/)
      .optional(),
    forceFullPageOcr: z.boolean().optional(),
    timeoutSeconds: z.number().int().min(1).max(900).optional(),
  })
  .strict();
export type DocumentIntelligenceIngestOptions = z.infer<
  typeof DocumentIntelligenceIngestOptions
>;

export const DocumentIntelligenceRequest = DocumentIntelligenceIngestOptions;
export type DocumentIntelligenceRequest = z.infer<
  typeof DocumentIntelligenceRequest
>;

export const IngestRequest = z.object({
  spaceId: z.string().guid(),
  vaultId: z.string().guid(),
  sourceUri: z.string(),
  expectedSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  title: z.string().optional(),
  mediaType: z.string().optional(),
  modelResidency: ModelResidency.optional(),
  documentIntelligence: DocumentIntelligenceIngestOptions.optional(),
  policy: z
    .enum(["REVIEW_REQUIRED", "ALLOW_LOW_RISK_AUTO_APPROVAL"])
    .default("REVIEW_REQUIRED"),
  idempotencyKey: z.string().min(8).max(200).optional(),
});
export type IngestRequest = z.infer<typeof IngestRequest>;

export const VaultEvalPack = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  version: z.string().min(1),
  enabled: z.boolean().default(true),
  criticalCases: z.array(z.string()).default([]),
});
export type VaultEvalPack = z.infer<typeof VaultEvalPack>;

export const VaultRegistration = z.object({
  vaultKey: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  name: z.string().min(1).max(200),
  spaceId: z.string().guid(),
  visibility: z.enum(["PRIVATE", "TEAM", "CENTRAL"]).default("PRIVATE"),
  gitRepository: z.string().min(1).nullable().default(null),
  defaultBranch: z.string().min(1).default("main"),
  localPath: z.string().min(1),
  contentRoots: z.array(z.string().min(1)).min(1).default(["."]),
  sourceRoots: z.array(z.string().min(1)).default([]),
  schemaProfile: z.record(z.string(), z.unknown()).default({}),
  evalPack: VaultEvalPack.default({
    name: "generic",
    version: "1",
    enabled: true,
    criticalCases: [],
  }),
  retrievalConfig: z.record(z.string(), z.unknown()).default({}),
  permissions: z.record(z.string(), z.unknown()).default({}),
  enabled: z.boolean().default(true),
});
export type VaultRegistration = z.infer<typeof VaultRegistration>;

export const IntegrationEventType = z.enum([
  "SourceRegistered",
  "ExtractionRequested",
  "ExtractionCompleted",
  "CompilationRequested",
  "KnowledgeDraftCreated",
  "ValidationRequested",
  "KnowledgePublished",
  "CorpusRevisionPublished",
  "LexicalIndexUpdateRequested",
  "VectorIndexUpdateRequested",
  "GraphIndexUpdateRequested",
  "CodeGraphRefreshRequested",
  "CodeKnowledgeLinkApproved",
  "GraphRevisionBuilt",
  "GraphRevisionActivated",
  "GraphRevisionStale",
  "SourceWithdrawn",
  "EvidenceInvalidated",
  "FactSuperseded",
  "TruthRevisionPublished",
  "DerivedSupportInvalidationRequested",
  "ContextPackInvalidationRequested",
  "ImpactedEvalRunRequested",
  "WorkspaceSessionCreated",
  "WorkspaceSessionUpdated",
  "WorkspaceClaimUpdated",
  "WorkspaceHandoffCreated",
  "WorkspacePromotionRequested",
  "ExternalObjectRefUpserted",
  "OfflineDraftQueued",
  "OfflineDraftReconciled",
  "ContextFabricPeerRegistered",
  "PrincipalRevoked",
]);
export type IntegrationEventType = z.infer<typeof IntegrationEventType>;

export const EventEnvelope = z.object({
  eventId: z.string().guid(),
  eventType: IntegrationEventType,
  eventVersion: z.number().int().positive(),
  resourceId: z.string().min(1),
  organizationId: z.string().guid().nullable().default(null),
  spaceId: z.string().guid().nullable().default(null),
  vaultId: z.string().guid().nullable().default(null),
  correlationId: z.string().min(1).nullable().default(null),
  causationId: z.string().min(1).nullable().default(null),
  occurredAt: z.string().datetime(),
  payload: z.record(z.string(), z.unknown()).default({}),
});
export type EventEnvelope = z.infer<typeof EventEnvelope>;

export const DocumentBlockType = z.enum([
  "block",
  "page",
  "heading",
  "paragraph",
  "list",
  "list-item",
  "table",
  "figure",
  "equation",
  "code",
]);

export const ArtifactBoundingBox = z.object({
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  width: z.number().positive(),
  height: z.number().positive(),
  unit: z.string().default("pixel"),
});

/**
 * A rectangle on one page as fractions of the page, from its top-left corner.
 * `region` keeps a provider's own coordinates; a page box is the
 * provider-neutral form a viewer draws on any rendering of the page.
 */
export const PageBox = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().positive().max(1),
    height: z.number().positive().max(1),
  })
  .strict()
  .refine(
    (box) => box.x + box.width <= 1 + 1e-6 && box.y + box.height <= 1 + 1e-6,
    { message: "page box must lie inside the page" },
  );
export type PageBox = z.infer<typeof PageBox>;

export const StructuralLocator = z
  .object({
    kind: z.string().min(1),
    source_hash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable()
      .optional(),
    path: z.string().nullable().optional(),
    page: z.number().int().positive().nullable().optional(),
    slide: z.number().int().positive().nullable().optional(),
    paragraph: z.number().int().positive().nullable().optional(),
    table: z.number().int().positive().nullable().optional(),
    row: z.number().int().positive().nullable().optional(),
    column: z.number().int().positive().nullable().optional(),
    sheet: z.string().nullable().optional(),
    index: z.number().int().positive().nullable().optional(),
    start_line: z.number().int().positive().nullable().optional(),
    end_line: z.number().int().positive().nullable().optional(),
    start_char: z.number().int().nonnegative().nullable().optional(),
    end_char: z.number().int().nonnegative().nullable().optional(),
    heading_path: z.array(z.string()).default([]),
    region: ArtifactBoundingBox.nullable().optional(),
    /** Where the unit sits on `page`; absent when the extractor has no geometry. */
    page_boxes: z.array(PageBox).max(200).optional(),
    timestamp_start: z.number().nonnegative().nullable().optional(),
    timestamp_end: z.number().nonnegative().nullable().optional(),
  })
  .passthrough();

export const DocumentArtifactItem = z
  .object({
    id: z.string().nullable().optional(),
    kind: DocumentBlockType.default("block"),
    text: z.string().nullable().optional(),
    locator: StructuralLocator,
    parent_id: z.string().nullable().optional(),
    metadata: z.record(z.string(), z.unknown()).default({}),
    page: z.number().int().positive().nullable().optional(),
    headers: z.array(z.string()).optional(),
    rows: z.array(z.array(z.string())).optional(),
    caption: z.string().nullable().optional(),
  })
  .passthrough();

export const DocumentArtifact = z
  .object({
    source_id: z.string().min(1),
    source_hash: z.string().regex(/^[a-f0-9]{64}$/),
    media_type: z.string().min(1),
    extractor: z.string().min(1),
    extractor_version: z.string().min(1),
    configuration: z.record(z.string(), z.unknown()).default({}),
    pages: z.array(DocumentArtifactItem).default([]),
    blocks: z.array(DocumentArtifactItem).default([]),
    headings: z.array(DocumentArtifactItem).default([]),
    paragraphs: z.array(DocumentArtifactItem).default([]),
    lists: z.array(DocumentArtifactItem).default([]),
    tables: z.array(DocumentArtifactItem).default([]),
    figures: z.array(DocumentArtifactItem).default([]),
    equations: z.array(DocumentArtifactItem).default([]),
    code: z.array(DocumentArtifactItem).default([]),
    bounding_boxes: z.array(ArtifactBoundingBox).default([]),
    reading_order: z.array(z.string()).default([]),
    locators: z.array(StructuralLocator).default([]),
    warnings: z.array(z.string()).default([]),
    quality: z.string().default("UNREVIEWED"),
    quality_metrics: z
      .record(z.string(), z.union([z.number(), z.string(), z.boolean()]))
      .default({}),
  })
  .superRefine((artifact, context) => {
    const items = [
      ...artifact.pages,
      ...artifact.blocks,
      ...artifact.headings,
      ...artifact.paragraphs,
      ...artifact.lists,
      ...artifact.tables,
      ...artifact.figures,
      ...artifact.equations,
      ...artifact.code,
    ];
    for (const item of items) {
      if (
        item.locator.source_hash &&
        item.locator.source_hash !== artifact.source_hash
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: `locator source_hash mismatch for ${item.kind}`,
        });
      }
    }
    for (const locator of artifact.locators) {
      if (locator.source_hash && locator.source_hash !== artifact.source_hash) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "artifact locator source_hash mismatch",
        });
      }
    }
    const knownIds = new Set(
      items
        .map((item) => item.id)
        .filter((id): id is string => typeof id === "string"),
    );
    for (const id of artifact.reading_order) {
      if (!knownIds.has(id)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: `reading_order references unknown item id: ${id}`,
        });
      }
    }
  });
export type DocumentArtifact = z.infer<typeof DocumentArtifact>;

/**
 * Shared JSON canonicalization for persisted source-artifact content hashes.
 * The worker and both source-read endpoints must use identical serialization.
 */
export function canonicalSourceArtifactJson(value: unknown): string {
  const canonical = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(canonical);
    if (!item || typeof item !== "object") return item;
    return Object.fromEntries(
      Object.entries(item as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, canonical(child)]),
    );
  };
  return JSON.stringify(canonical(value));
}

export * from "./federated-graph.js";
export * from "./source-markdown-renderer.js";
export * from "./document-artifact-sections.js";
export * from "./ticket-write-back.js";
export * from "./team-governance-policy.js";
