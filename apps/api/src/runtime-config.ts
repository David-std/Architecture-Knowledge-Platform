import { MOST_RERANKED, RERANKED_BY_DEFAULT } from "@akp/retrieval";

export type EvidenceVerifierProvider =
  | "disabled"
  | "local-multilingual-qa"
  | "contextual-cross-encoder"
  | "cross-encoder-reader";

export interface EvidenceReaderRuntimeConfig {
  baseUrl: string;
  model: string;
  apiKey: string | null;
  shortlistSize: number;
  adaptiveMaxCandidates: number;
  shortlistStrategy: "score" | "document-diverse";
  confirmQuoteSufficiency: boolean;
  /** Experimental single retry on a valid quote with an unbound value; off by default. */
  retryUnboundValueOnce: boolean;
  timeoutMs: number;
  /** Bounded completion-token budget; default 256 preserves current behavior. */
  maxOutputTokens: number;
  /** Optional OpenAI-compatible reasoning control; null omits it. */
  reasoningEffort: "none" | "minimal" | "low" | "medium" | "high" | null;
  jsonResponseFormat: boolean;
  /** Shadow-only option until structural and semantic outcomes are compared. */
  structuredResponseSchema: boolean;
}

export type EvidenceReaderDefaults = Omit<
  EvidenceReaderRuntimeConfig,
  "baseUrl" | "model" | "apiKey"
>;

export type EvidenceVerifierMode = "SHADOW" | "ENFORCE" | "LAYERED";

export interface ApiRuntimeConfig {
  /** Of each person or agent, and of each address without a credential. */
  requestsPerMinute: number;
  port: number;
  evidenceVerifierProvider: EvidenceVerifierProvider;
  evidenceVerifierMode: EvidenceVerifierMode;
  evidenceVerifierMinimumSupportScore: number | null;
  evidenceVerifierMaxCandidates: number;
  evidenceVerifierLocalFilesOnly: boolean;
  /** Fail-closed bound for one LAYERED admission batch. */
  evidenceAdmissionTimeoutMs: number;
  evidenceAdmissionMinDistinctDocuments: number;
  evidenceAdmissionAbstainOnConflict: boolean;
  evidenceReader: EvidenceReaderRuntimeConfig | null;
  /** How a Reader reads, for the spaces that choose one where none is set. */
  evidenceReaderDefaults: EvidenceReaderDefaults;
  /**
   * Deployment default of Reader-informed ranking (AKP_EVIDENCE_READER_RANKING_MODE,
   * OFF until measured); a knowledge base's `reader.rankingMode` overrides it.
   */
  readerRankingMode: "OFF" | "PROMOTE_CONFIRMED" | "PROMOTE_AND_DEMOTE";
  /**
   * Hosted chat-completions endpoints a space may choose for its Evidence
   * Reader (AKP_EVIDENCE_READER_ALLOWED_ENDPOINTS, comma-separated https URLs).
   * Empty: only loopback Ollama Readers can be chosen.
   */
  readerAllowedEndpoints: string[];
  queryTransformProvider: QueryTransformProvider;
  bgeRerankEnabled: boolean;
  /** Load retrieval models in the background once the server is ready. */
  passageReaderEnabled: boolean;
  passageReaderConfirms: boolean;
  modelWarmUp: boolean;
  bgeRerankMaxCandidates: number;
  queryTranslation: QueryTranslationRuntimeConfig | null;
  queryTransformMode: "ALWAYS" | "ON_WEAK_RETRIEVAL";
  /** Distinct documents the Answer Writer context expands; 1 = leading only. */
  answerExpandedDocuments: number;
  /** Character budget shared by the expanded Answer documents. */
  answerContextChars: number;
}

export type QueryTransformProvider =
  | "disabled"
  | "deterministic-decomposer"
  | "local-translation"
  | "openai-compatible-translation";

export interface QueryTranslationRuntimeConfig {
  baseUrl: string;
  model: string;
  apiKey: string | null;
  corpusLanguages: string[];
  timeoutMs: number;
  jsonResponseFormat: boolean;
}

function queryTransformMode(
  env: NodeJS.ProcessEnv,
): "ALWAYS" | "ON_WEAK_RETRIEVAL" {
  const raw = env.AKP_QUERY_TRANSFORM_MODE?.trim() || "always";
  if (raw === "always") return "ALWAYS";
  if (raw === "on-weak-retrieval") return "ON_WEAK_RETRIEVAL";
  throw new Error(
    `AKP_QUERY_TRANSFORM_MODE must be "always" or "on-weak-retrieval"; received ${JSON.stringify(raw)}.`,
  );
}

function queryTransformProvider(
  env: NodeJS.ProcessEnv,
): QueryTransformProvider {
  // AKP_QUERY_TRANSFORM_ENABLED=true keeps selecting the deterministic
  // decomposer when no provider is named.
  const raw =
    env.AKP_QUERY_TRANSFORM_PROVIDER ??
    (env.AKP_QUERY_TRANSFORM_ENABLED === "true"
      ? "deterministic-decomposer"
      : "disabled");
  if (
    raw === "disabled" ||
    raw === "deterministic-decomposer" ||
    raw === "local-translation" ||
    raw === "openai-compatible-translation"
  )
    return raw;
  throw new Error(
    `AKP_QUERY_TRANSFORM_PROVIDER must be "disabled", "deterministic-decomposer", "local-translation" or "openai-compatible-translation"; received ${JSON.stringify(raw)}.`,
  );
}

function queryTranslationConfig(
  env: NodeJS.ProcessEnv,
): QueryTranslationRuntimeConfig {
  const baseUrl = env.AKP_QUERY_TRANSLATION_BASE_URL?.trim();
  const model = env.AKP_QUERY_TRANSLATION_MODEL?.trim();
  const corpusLanguages = (env.AKP_QUERY_TRANSLATION_LANGUAGES ?? "")
    .split(",")
    .map((code) => code.trim().toLowerCase())
    .filter(Boolean);
  if (!baseUrl || !model || corpusLanguages.length === 0) {
    throw new Error(
      "AKP_QUERY_TRANSLATION_BASE_URL, AKP_QUERY_TRANSLATION_MODEL and AKP_QUERY_TRANSLATION_LANGUAGES are required when the openai-compatible-translation query transform is enabled.",
    );
  }
  if (corpusLanguages.some((code) => !/^[a-z]{2}$/u.test(code))) {
    throw new Error(
      `AKP_QUERY_TRANSLATION_LANGUAGES must list ISO 639-1 codes such as "es,en"; received ${JSON.stringify(env.AKP_QUERY_TRANSLATION_LANGUAGES)}.`,
    );
  }
  return {
    baseUrl,
    model,
    apiKey: env.AKP_QUERY_TRANSLATION_API_KEY?.trim() || null,
    corpusLanguages: [...new Set(corpusLanguages)],
    timeoutMs: integerSetting(
      env,
      "AKP_QUERY_TRANSLATION_TIMEOUT_MS",
      10_000,
      1_000,
      60_000,
    ),
    jsonResponseFormat: booleanSetting(
      env,
      "AKP_QUERY_TRANSLATION_JSON_RESPONSE_FORMAT",
      true,
    ),
  };
}

function integerSetting(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const raw = env[name];
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (
    raw.trim() === "" ||
    !Number.isSafeInteger(parsed) ||
    parsed < minimum ||
    parsed > maximum
  ) {
    throw new Error(
      `${name} must be an integer between ${minimum} and ${maximum}; received ${JSON.stringify(raw)}.`,
    );
  }
  return parsed;
}

function booleanSetting(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: boolean,
): boolean {
  const raw = env[name];
  if (raw === undefined) return fallback;
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(
    `${name} must be "true" or "false"; received ${JSON.stringify(raw)}.`,
  );
}

function verifierProvider(env: NodeJS.ProcessEnv): EvidenceVerifierProvider {
  const raw = env.AKP_EVIDENCE_VERIFIER_PROVIDER ?? "disabled";
  if (
    raw === "disabled" ||
    raw === "local-multilingual-qa" ||
    raw === "contextual-cross-encoder" ||
    raw === "cross-encoder-reader"
  )
    return raw;
  throw new Error(
    `AKP_EVIDENCE_VERIFIER_PROVIDER must be "disabled", "local-multilingual-qa", "contextual-cross-encoder" or "cross-encoder-reader"; received ${JSON.stringify(raw)}.`,
  );
}

function optionalFraction(env: NodeJS.ProcessEnv, name: string): number | null {
  const raw = env[name];
  if (raw === undefined) return null;
  const parsed = Number(raw);
  if (
    raw.trim() === "" ||
    !Number.isFinite(parsed) ||
    parsed <= 0 ||
    parsed > 1
  ) {
    throw new Error(
      `${name} must be a finite number in (0,1]; received ${JSON.stringify(raw)}.`,
    );
  }
  return parsed;
}

/**
 * Settings renamed in the 0.4 release. A deployment that still sets an old
 * name fails at start-up instead of silently losing the setting. Remove this
 * guard in the first release after 0.4.
 */
const RENAMED_SETTINGS: Readonly<Record<string, string>> = Object.freeze({
  AKP_S2_BGE_RERANK_ENABLED: "AKP_BGE_RERANK_ENABLED",
  AKP_S2_BGE_RERANK_MAX_CANDIDATES: "AKP_BGE_RERANK_MAX_CANDIDATES",
});

function rejectRenamedSettings(env: NodeJS.ProcessEnv): void {
  for (const [previous, current] of Object.entries(RENAMED_SETTINGS)) {
    if (env[previous] !== undefined)
      throw new Error(`${previous} was renamed to ${current}`);
  }
}

function readerDefaults(env: NodeJS.ProcessEnv): EvidenceReaderDefaults {
  const rawEffort = env.AKP_EVIDENCE_READER_REASONING_EFFORT?.trim() ?? "";
  if (
    rawEffort &&
    !["none", "minimal", "low", "medium", "high"].includes(rawEffort)
  ) {
    throw new Error(
      "AKP_EVIDENCE_READER_REASONING_EFFORT must be none, minimal, low, medium or high.",
    );
  }
  const shortlistStrategy =
    env.AKP_EVIDENCE_READER_SHORTLIST_STRATEGY ?? "score";
  if (
    shortlistStrategy !== "score" &&
    shortlistStrategy !== "document-diverse"
  ) {
    throw new Error(
      "AKP_EVIDENCE_READER_SHORTLIST_STRATEGY must be score or document-diverse",
    );
  }
  const shortlistSize = integerSetting(
    env,
    "AKP_EVIDENCE_READER_SHORTLIST",
    4,
    1,
    16,
  );
  const defaults: EvidenceReaderDefaults = {
    shortlistStrategy,
    confirmQuoteSufficiency: booleanSetting(
      env,
      "AKP_EVIDENCE_READER_CONFIRM_QUOTE",
      true,
    ),
    retryUnboundValueOnce: booleanSetting(
      env,
      "AKP_EVIDENCE_READER_RETRY_UNBOUND_VALUE_ONCE",
      false,
    ),
    shortlistSize,
    adaptiveMaxCandidates: integerSetting(
      env,
      "AKP_EVIDENCE_READER_ADAPTIVE_MAX_CANDIDATES",
      shortlistSize,
      shortlistSize,
      64,
    ),
    timeoutMs: integerSetting(
      env,
      "AKP_EVIDENCE_READER_TIMEOUT_MS",
      30_000,
      1_000,
      300_000,
    ),
    maxOutputTokens: integerSetting(
      env,
      "AKP_EVIDENCE_READER_MAX_OUTPUT_TOKENS",
      256,
      16,
      16_384,
    ),
    reasoningEffort: rawEffort
      ? (rawEffort as EvidenceReaderRuntimeConfig["reasoningEffort"])
      : null,
    // Some OpenAI-compatible hosts reject `response_format`; replies are
    // parsed and source-bound either way.
    jsonResponseFormat: booleanSetting(
      env,
      "AKP_EVIDENCE_READER_JSON_RESPONSE_FORMAT",
      true,
    ),
    structuredResponseSchema: booleanSetting(
      env,
      "AKP_EVIDENCE_READER_STRUCTURED_OUTPUTS",
      false,
    ),
  };
  if (defaults.structuredResponseSchema && !defaults.jsonResponseFormat) {
    throw new Error(
      "AKP_EVIDENCE_READER_STRUCTURED_OUTPUTS requires AKP_EVIDENCE_READER_JSON_RESPONSE_FORMAT=true",
    );
  }
  return defaults;
}

export function loadApiRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): ApiRuntimeConfig {
  rejectRenamedSettings(env);
  const evidenceVerifierProvider = verifierProvider(env);
  const transformProvider = queryTransformProvider(env);
  const evidenceVerifierMode = env.AKP_EVIDENCE_VERIFIER_MODE ?? "SHADOW";
  if (
    evidenceVerifierMode !== "SHADOW" &&
    evidenceVerifierMode !== "ENFORCE" &&
    evidenceVerifierMode !== "LAYERED"
  ) {
    throw new Error(
      `AKP_EVIDENCE_VERIFIER_MODE must be "SHADOW", "ENFORCE" or "LAYERED"; received ${JSON.stringify(evidenceVerifierMode)}.`,
    );
  }
  // A relevance-only score does not establish that the requested fact is
  // present. Only the reader path can be explicitly selected for admission;
  // cross-encoder and extractive QA diagnostics remain shadow-only.
  if (
    evidenceVerifierMode !== "SHADOW" &&
    evidenceVerifierProvider !== "cross-encoder-reader"
  ) {
    throw new Error(
      `AKP_EVIDENCE_VERIFIER_MODE ${JSON.stringify(evidenceVerifierMode)} requires AKP_EVIDENCE_VERIFIER_PROVIDER "cross-encoder-reader"; ${JSON.stringify(evidenceVerifierProvider)} remains SHADOW only.`,
    );
  }
  const evidenceVerifierMinimumSupportScore = optionalFraction(
    env,
    "AKP_EVIDENCE_VERIFIER_MIN_SCORE",
  );
  if (
    evidenceVerifierProvider === "local-multilingual-qa" &&
    evidenceVerifierMinimumSupportScore === null
  ) {
    throw new Error(
      "AKP_EVIDENCE_VERIFIER_MIN_SCORE is required when the local multilingual QA verifier is enabled.",
    );
  }

  const evidenceReaderDefaults = readerDefaults(env);
  let evidenceReader: EvidenceReaderRuntimeConfig | null = null;
  if (evidenceVerifierProvider === "cross-encoder-reader") {
    const baseUrl = env.AKP_EVIDENCE_READER_BASE_URL?.trim();
    const model = env.AKP_EVIDENCE_READER_MODEL?.trim();
    if (!baseUrl || !model) {
      throw new Error(
        "AKP_EVIDENCE_READER_BASE_URL and AKP_EVIDENCE_READER_MODEL are required when the cross-encoder reader verifier is enabled.",
      );
    }
    evidenceReader = {
      ...evidenceReaderDefaults,
      baseUrl,
      model,
      apiKey: env.AKP_EVIDENCE_READER_API_KEY?.trim() || null,
    };
  }

  const rawRankingMode = env.AKP_EVIDENCE_READER_RANKING_MODE?.trim() || "OFF";
  if (
    rawRankingMode !== "OFF" &&
    rawRankingMode !== "PROMOTE_CONFIRMED" &&
    rawRankingMode !== "PROMOTE_AND_DEMOTE"
  ) {
    throw new Error(
      `AKP_EVIDENCE_READER_RANKING_MODE must be "OFF", "PROMOTE_CONFIRMED" or "PROMOTE_AND_DEMOTE"; received ${JSON.stringify(rawRankingMode)}.`,
    );
  }
  const readerAllowedEndpoints = (
    env.AKP_EVIDENCE_READER_ALLOWED_ENDPOINTS ?? ""
  )
    .split(",")
    .map((entry) => entry.trim().replace(/\/+$/u, ""))
    .filter(Boolean);
  for (const endpoint of readerAllowedEndpoints) {
    if (
      !/^https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/u.test(
        endpoint,
      )
    )
      throw new Error(
        `AKP_EVIDENCE_READER_ALLOWED_ENDPOINTS must list https URLs; received ${JSON.stringify(endpoint)}.`,
      );
  }

  return {
    readerRankingMode: rawRankingMode,
    readerAllowedEndpoints,
    requestsPerMinute: integerSetting(
      env,
      "AKP_REQUESTS_PER_MINUTE",
      // Tests ask for more in a minute than anybody does.
      env.NODE_ENV === "test" ? Number.MAX_SAFE_INTEGER : 600,
      1,
      Number.MAX_SAFE_INTEGER,
    ),
    port: integerSetting(env, "PORT", 8080, 1, 65_535),
    evidenceVerifierProvider,
    evidenceVerifierMode,
    evidenceVerifierMinimumSupportScore,
    evidenceVerifierMaxCandidates: integerSetting(
      env,
      "AKP_EVIDENCE_VERIFIER_MAX_CANDIDATES",
      16,
      1,
      64,
    ),
    evidenceVerifierLocalFilesOnly: booleanSetting(
      env,
      "AKP_EVIDENCE_VERIFIER_LOCAL_FILES_ONLY",
      false,
    ),
    // Below the 30 s HTTP request timeout so a slow reader yields an
    // INSUFFICIENT admission instead of a dropped request.
    evidenceAdmissionTimeoutMs: integerSetting(
      env,
      "AKP_EVIDENCE_ADMISSION_TIMEOUT_MS",
      25_000,
      10,
      60_000,
    ),
    evidenceAdmissionMinDistinctDocuments: integerSetting(
      env,
      "AKP_EVIDENCE_ADMISSION_MIN_DISTINCT_DOCUMENTS",
      1,
      1,
      16,
    ),
    evidenceAdmissionAbstainOnConflict: booleanSetting(
      env,
      "AKP_EVIDENCE_ADMISSION_ABSTAIN_ON_CONFLICT",
      false,
    ),
    evidenceReader,
    evidenceReaderDefaults,
    queryTransformProvider: transformProvider,
    bgeRerankEnabled: booleanSetting(env, "AKP_BGE_RERANK_ENABLED", false),
    passageReaderEnabled: booleanSetting(
      env,
      "AKP_PASSAGE_READER_ENABLED",
      false,
    ),
    passageReaderConfirms: booleanSetting(
      env,
      "AKP_PASSAGE_READER_CONFIRMS",
      false,
    ),
    modelWarmUp: booleanSetting(
      env,
      "AKP_MODEL_WARMUP",
      env.NODE_ENV !== "test",
    ),
    bgeRerankMaxCandidates: integerSetting(
      env,
      "AKP_BGE_RERANK_MAX_CANDIDATES",
      RERANKED_BY_DEFAULT,
      1,
      MOST_RERANKED,
    ),
    queryTranslation:
      transformProvider === "openai-compatible-translation"
        ? queryTranslationConfig(env)
        : null,
    queryTransformMode: queryTransformMode(env),
    // Off by default pending measurement: one expanded document, 16,000
    // characters, exactly the leading-document expansion.
    answerExpandedDocuments: integerSetting(
      env,
      "AKP_ANSWER_EXPANDED_DOCUMENTS",
      1,
      1,
      8,
    ),
    answerContextChars: integerSetting(
      env,
      "AKP_ANSWER_CONTEXT_CHARS",
      16_000,
      4_000,
      48_000,
    ),
  };
}
