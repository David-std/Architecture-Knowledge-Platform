/**
 * Form parsing and wording for team settings: knowledge base retrieval
 * defaults and the model each space uses per role. The API validates every
 * value again; these helpers only shape what the forms send.
 */

export type EmbeddingModelChoice =
  | { providerKind: "DEPLOYMENT_DEFAULT" }
  | {
      providerKind: "OLLAMA_LOCAL";
      model: string;
      modelDigest: string;
      baseUrl: string;
      dimensions: number;
    };

export interface RetrievalSettings {
  embedding?: EmbeddingModelChoice;
  lexicalRanking?: "BM25" | "ALL_TERMS";
  rerank?: { enabled: boolean; candidates: number };
  answer?: {
    contextPassages?: number;
    minimumTrust?: string;
    focusedRetry?: boolean;
    flaggedSources?: "WARN" | "EXCLUDE";
  };
  agents?: {
    minimumTrust?: string;
    flaggedSources?: "WARN" | "EXCLUDE";
  };
  hybrid?: {
    fusion?: "RRF" | "WEIGHTED_RRF";
    adaptiveAlpha?: boolean;
    weights?: Partial<Record<HybridChannel, number>>;
  };
}

export const HYBRID_CHANNELS = ["exact", "lexical", "vector", "graph"] as const;
export type HybridChannel = (typeof HYBRID_CHANNELS)[number];
export const HYBRID_CHANNEL_LABELS: Record<HybridChannel, string> = {
  exact: "identificadores exactos",
  lexical: "léxico (palabras)",
  vector: "semántico (significado)",
  graph: "grafo (relaciones)",
};

export interface RetrievalCapabilities {
  rerankAvailable: boolean;
  maxRerankCandidates: number;
  deploymentLexicalRanking: "BM25" | "ALL_TERMS";
  deploymentRerankCandidates: number | null;
  /** Fusion and weights the API applies when a base sets none. */
  deploymentHybrid?: {
    fusion: "RRF" | "WEIGHTED_RRF";
    weights: Record<HybridChannel, number>;
  };
}

export type ModelRoleSetting =
  | {
      providerKind: "OLLAMA_LOCAL";
      model: string;
      modelDigest: string;
      baseUrl?: string;
      timeoutMs?: number;
    }
  | {
      providerKind: "ANTHROPIC";
      model: string;
      credentialEnv?: string;
      effort?: "low" | "medium" | "high";
    }
  | {
      providerKind: "OPENAI_COMPATIBLE";
      model: string;
      baseUrl: string;
      credentialEnv: string;
      timeoutMs?: number;
    };

export interface ModelRoleView {
  role: string;
  setting: (ModelRoleSetting & { updatedAt?: string }) | null;
  source: "SPACE" | "DEPLOYMENT" | "OFF";
  credentialPresent: boolean | null;
  residencyAllowed: boolean | null;
}

const text = (form: FormData, name: string) =>
  String(form.get(name) ?? "").trim();

const integer = (form: FormData, name: string): number | undefined => {
  const value = text(form, name);
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
};

const decimal = (form: FormData, name: string): number | undefined => {
  const value = text(form, name).replace(",", ".");
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/** Builds the settings a knowledge base form describes; blank means default. */
export function retrievalSettingsFromForm(form: FormData): RetrievalSettings {
  const settings: RetrievalSettings = {};
  if (text(form, "embeddingProvider") === "OLLAMA_LOCAL") {
    const dimensions = integer(form, "embeddingDimensions");
    settings.embedding = {
      providerKind: "OLLAMA_LOCAL",
      model: text(form, "embeddingModel") ?? "",
      modelDigest: (text(form, "embeddingDigest") ?? "").toLowerCase(),
      baseUrl: text(form, "embeddingBaseUrl") ?? "http://127.0.0.1:11434",
      dimensions: dimensions ?? 0,
    };
  }
  const lexical = text(form, "lexicalRanking");
  if (lexical === "BM25" || lexical === "ALL_TERMS")
    settings.lexicalRanking = lexical;
  const rerankMode = text(form, "rerank");
  if (rerankMode === "off") settings.rerank = { enabled: false, candidates: 1 };
  if (rerankMode === "on") {
    const candidates = integer(form, "rerankCandidates");
    if (candidates !== undefined)
      settings.rerank = { enabled: true, candidates };
  }
  const answer: NonNullable<RetrievalSettings["answer"]> = {};
  const passages = integer(form, "contextPassages");
  if (passages !== undefined) answer.contextPassages = passages;
  const trust = text(form, "minimumTrust");
  if (trust) answer.minimumTrust = trust;
  const retry = text(form, "focusedRetry");
  if (retry === "on" || retry === "off") answer.focusedRetry = retry === "on";
  const flagged = text(form, "flaggedSources");
  if (flagged === "WARN" || flagged === "EXCLUDE")
    answer.flaggedSources = flagged;
  if (Object.keys(answer).length) settings.answer = answer;
  const agents: NonNullable<RetrievalSettings["agents"]> = {};
  const agentTrust = text(form, "agentMinimumTrust");
  if (agentTrust) agents.minimumTrust = agentTrust;
  const agentFlagged = text(form, "agentFlaggedSources");
  if (agentFlagged === "WARN" || agentFlagged === "EXCLUDE")
    agents.flaggedSources = agentFlagged;
  if (Object.keys(agents).length) settings.agents = agents;
  const hybrid: NonNullable<RetrievalSettings["hybrid"]> = {};
  const fusion = text(form, "hybridFusion");
  if (fusion === "RRF" || fusion === "WEIGHTED_RRF") hybrid.fusion = fusion;
  const adaptiveAlpha = text(form, "adaptiveAlpha");
  if (adaptiveAlpha === "on" || adaptiveAlpha === "off")
    hybrid.adaptiveAlpha = adaptiveAlpha === "on";
  const weights: Partial<Record<HybridChannel, number>> = {};
  for (const channel of HYBRID_CHANNELS) {
    const weight = decimal(form, `weight_${channel}`);
    if (weight !== undefined) weights[channel] = weight;
  }
  if (Object.keys(weights).length) hybrid.weights = weights;
  if (Object.keys(hybrid).length) settings.hybrid = hybrid;
  return settings;
}

/** Builds a model role choice from the provider-specific form. */
export function modelRoleFromForm(form: FormData): ModelRoleSetting {
  if (text(form, "providerKind") === "OLLAMA_LOCAL") {
    const timeoutSeconds = integer(form, "timeoutSeconds");
    return {
      providerKind: "OLLAMA_LOCAL",
      model: text(form, "model"),
      modelDigest: text(form, "modelDigest").replace(/^sha256:/u, ""),
      baseUrl: text(form, "baseUrl") || "http://127.0.0.1:11434",
      ...(timeoutSeconds ? { timeoutMs: timeoutSeconds * 1000 } : {}),
    };
  }
  const effort = text(form, "effort");
  return {
    providerKind: "ANTHROPIC",
    model: text(form, "model"),
    credentialEnv: text(form, "credentialEnv") || "ANTHROPIC_API_KEY",
    ...(effort === "low" || effort === "medium" || effort === "high"
      ? { effort }
      : {}),
  };
}

export const MODEL_ROLE_INFO: Record<
  string,
  { label: string; description: string }
> = {
  ANSWER_WRITER: {
    label: "Redactor de respuestas",
    description:
      "Escribe la respuesta citada a partir de los pasajes recuperados. No ve otras bases ni puede ejecutar acciones.",
  },
  EVIDENCE_READER: {
    label: "Lector de evidencia",
    description:
      "Lee los pasajes recuperados y decide cuáles responden la pregunta citando el texto exacto. Solo se usa donde el despliegue tiene activada la admisión con lector; un modelo alojado nunca lee pasajes de fuentes que solo permiten procesamiento local.",
  },
  DOCUMENT_CLASSIFIER: {
    label: "Clasificador de documentos",
    description:
      "Propone los tipos de conocimiento de cada documento ingerido según el perfil activo de su base (varios tipos o ninguno). Es una propuesta: un revisor la confirma o corrige, y nunca cambia la confianza del documento.",
  },
  RELATION_EXTRACTOR: {
    label: "Extractor de relaciones",
    description:
      "Propone en el borrador de cada documento ingerido las relaciones entre las entidades que nombra. Solo se guardan las que aparecen literalmente en el texto, y un revisor las aprueba o las quita.",
  },
  SOURCE_SCREENING: {
    label: "Revisor de fuentes",
    description:
      "Lee cada documento nuevo o modificado y marca el texto que intenta dar órdenes a los agentes que lo lean (ignorar reglas, aprobar o publicar por sí mismo, pedir secretos). Solo marca: nunca borra ni cambia el documento.",
  },
};

export function providerLabel(setting: ModelRoleSetting): string {
  return setting.providerKind === "OLLAMA_LOCAL"
    ? "Modelo local (Ollama)"
    : setting.providerKind === "OPENAI_COMPATIBLE"
      ? "Endpoint compatible con OpenAI (alojado)"
      : "Anthropic (alojado)";
}

const RESULT_MESSAGES: Record<string, string> = {
  SAVED: "Cambios guardados.",
  SAVED_REINDEX_REQUIRED:
    "Cambios guardados. Reindexa esta base para usar el nuevo modelo de embeddings; hasta entonces la búsqueda sigue con el índice actual.",
  REINDEX_STARTED:
    "Reindexado en curso. El índice nuevo se activa cuando esté completo.",
  EMBEDDING_MODEL_DIMENSIONS_MISMATCH:
    "El modelo responde con vectores de otro tamaño. Revise las dimensiones.",
  RESET: "El rol vuelve a usar el modelo del despliegue.",
  CREDENTIAL_PRESENT: "La variable de credencial está definida en el servidor.",
  CREDENTIAL_MISSING:
    "La variable de credencial no está definida en el servidor. Las respuestas de este espacio fallarán hasta que el operador la configure.",
  MODEL_DIGEST_MATCHES: "El modelo está instalado y su huella coincide.",
  MODEL_DIGEST_MISMATCH:
    "El modelo instalado tiene otra huella. Revise el digest o vuelva a descargar el modelo.",
  MODEL_NOT_INSTALLED: "El modelo no está instalado en ese servidor local.",
  PROVIDER_UNREACHABLE: "No se pudo contactar al servidor local del modelo.",
  INVALID_MODEL_ROLE_SETTING:
    "Valores no válidos. Revise el nombre del modelo, el digest de 64 caracteres y la variable de credencial.",
  INVALID_RETRIEVAL_SETTINGS: "Valores fuera de los límites permitidos.",
  SPACE_NOT_FOUND: "Solo un administrador de todo el espacio puede cambiarlo.",
  VAULT_NOT_FOUND:
    "Solo un administrador de toda la base puede cambiar su configuración.",
  PERMISSION_DENIED: "Su cuenta no tiene permiso de administración.",
  MODEL_RESIDENCY_FORBIDS_PROVIDER:
    "La política del espacio exige procesar los textos en local; elija un modelo local.",
  OVERRIDE_SAVED: "Decisión registrada para la versión actual del documento.",
  CLASSIFICATION_SAVED: "Tipos guardados para la versión actual del documento.",
  KIND_NOT_IN_PROFILE: "Ese tipo no existe en el perfil activo de la base.",
  INVALID_CLASSIFICATION_DECISION: "Escribe una nota de hasta 500 caracteres.",
  SOURCE_NOT_FOUND:
    "Solo un revisor de todo el espacio puede decidir los tipos.",
  INVALID_SCREENING_OVERRIDE: "Escriba una nota de hasta 500 caracteres.",
  DOCUMENT_NOT_FOUND: "Solo un revisor con acceso al documento puede decidir.",
};

export function resultMessage(code: string | undefined): string | null {
  if (!code) return null;
  return RESULT_MESSAGES[code] ?? `No se pudo completar (${code}).`;
}

export function isSuccessCode(code: string | undefined): boolean {
  return (
    code === "SAVED" ||
    code === "SAVED_REINDEX_REQUIRED" ||
    code === "REINDEX_STARTED" ||
    code === "RESET" ||
    code === "OVERRIDE_SAVED" ||
    code === "CLASSIFICATION_SAVED" ||
    code === "CREDENTIAL_PRESENT" ||
    code === "MODEL_DIGEST_MATCHES"
  );
}

/** Extracts the API error code from an `akp()` failure message. */
export function errorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const match = /"code":"([A-Z_]+)"/u.exec(message);
  return match?.[1] ?? "REQUEST_FAILED";
}
