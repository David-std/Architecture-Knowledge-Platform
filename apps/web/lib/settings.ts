import { localized, t } from "./i18n";
/**
 * Shapes and wording for team settings: knowledge base retrieval defaults
 * (their form is in rag-settings.ts) and the model each space uses per role. The API validates every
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
    expandedDocuments?: number;
    contextChars?: number;
  };
  queryTransform?: "OFF" | "ALWAYS" | "ON_WEAK_RETRIEVAL";
  agents?: {
    minimumTrust?: string;
    flaggedSources?: "WARN" | "EXCLUDE";
  };
  hybrid?: {
    fusion?: "RRF" | "WEIGHTED_RRF";
    adaptiveAlpha?: boolean;
    documentLengthPrior?: number;
    entityGraph?: boolean;
    weights?: Partial<Record<HybridChannel, number>>;
  };
  reader?: {
    rankingMode?: "OFF" | "PROMOTE_CONFIRMED" | "PROMOTE_AND_DEMOTE";
    readPassages?: number;
  };
  overview?: { enabled?: boolean };
}

export const HYBRID_CHANNELS = ["exact", "lexical", "vector"] as const;
export type HybridChannel = (typeof HYBRID_CHANNELS)[number];
export const HYBRID_CHANNEL_LABELS: Record<HybridChannel, string> = localized(
  () => ({
    exact: t("identificadores exactos"),
    lexical: t("léxico (palabras)"),
    vector: t("semántico (significado)"),
  }),
);

export interface RetrievalCapabilities {
  rerankAvailable: boolean;
  maxRerankCandidates: number;
  deploymentLexicalRanking: "BM25" | "ALL_TERMS";
  deploymentRerankCandidates: number | null;
  /** Fusion and weights the API applies when a base sets none. */
  deploymentHybrid: {
    fusion: "RRF" | "WEIGHTED_RRF";
    weights: Record<HybridChannel, number>;
  };
  /** What the deployment fixes or defaults. */
  deployment: {
    vectorSearch: boolean;
    embedding: EmbeddingDescriptor | null;
    queryTransform: {
      kind: "TRANSLATION" | "DECOMPOSITION" | "CUSTOM";
      mode: "ALWAYS" | "ON_WEAK_RETRIEVAL";
      model: string | null;
      languages: string[];
    } | null;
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
    entityGraph: boolean;
    maxUnitsPerDocument: number | null;
  };
}

export interface EmbeddingDescriptor {
  provider: string;
  model: string;
  dimensions: number;
}

export interface RetrievalSettingsView {
  settings: RetrievalSettings;
  capabilities: RetrievalCapabilities;
  /** The model the current index was built with, or null without one. */
  indexedEmbedding: EmbeddingDescriptor | null;
  /** The entity graph this base has built, or null without one. */
  entityGraph: EntityGraphState | null;
  /** Themes and theme reports for overview answers (beta). */
  overview?: OverviewState;
}

export interface OverviewState {
  themes: "READY" | "STALE" | "NOT_BUILT";
  summaryModel: boolean;
  reports: {
    themes: number;
    ready: number;
    empty: number;
    failed: number;
    withheld: number;
    pending: number;
    detectedAt: string | null;
  };
}

/** What the settings page says about overview answers' themes and reports. */
export function overviewStateText(state: OverviewState | undefined): string {
  if (!state) return t("Sin datos de temas.");
  if (state.themes === "NOT_BUILT")
    return t(
      "Aún no hay temas: se detectan solos cuando existe el grafo de entidades.",
    );
  const reports = state.reports;
  const base = t`${reports.themes} temas detectados; informes: ${reports.ready} escritos, ${reports.pending} pendientes, ${reports.failed} con error, ${reports.withheld} retenidos por la política de una fuente, ${reports.empty} sin frases válidas.`;
  const stale =
    state.themes === "STALE"
      ? t(
          " Los temas son de una versión anterior del grafo: el panorama general no se usa hasta que se actualicen.",
        )
      : "";
  const model = state.summaryModel
    ? ""
    : t(
        " Falta elegir un modelo en la tarea «Redactor de temas»: sin él no se escriben informes.",
      );
  return base + stale + model;
}

export interface EntityGraphState {
  entities: number;
  facts: number;
  mentions: number;
  builtAt: string;
  /** Built for the current index; only then searches use it. */
  current: boolean;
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
    }
  | { providerKind: "ASSISTANT"; model: "assistant" };

export interface ModelRoleView {
  role: string;
  setting: (ModelRoleSetting & { updatedAt?: string }) | null;
  source: "SPACE" | "DEPLOYMENT" | "OFF";
  credentialPresent: boolean | null;
  residencyAllowed: boolean | null;
}

/** A service that takes a pasted key, at its official address. */
export interface ModelService {
  name: string;
  baseUrl: string;
}

export interface ModelRolesResponse {
  services: ModelService[];
  spaceId: string;
  modelResidency: "LOCAL_ONLY" | "ORG_APPROVED" | "EXTERNAL_ALLOWED" | null;
  roles: ModelRoleView[];
  deployment: {
    answerWriter: { id: string; model: string } | null;
    evidenceReader?: { model: string } | null;
  };
}

const text = (form: FormData, name: string) =>
  String(form.get(name) ?? "").trim();

const integer = (form: FormData, name: string): number | undefined => {
  const value = text(form, name);
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
};

/** Builds a model role choice from the provider-specific form. */
/** A model installed on a local server, with the digest that pins it. */
export interface LocalModel {
  model: string;
  modelDigest: string;
  baseUrl?: string;
  /** Absent when its server does not say. */
  seesPictures?: boolean;
}

const DEFAULT_LOCAL_SERVER = "http://127.0.0.1:11434";

/** One option's value: everything the choice needs, in one string. */
export const localModelValue = ({ model, modelDigest, baseUrl }: LocalModel) =>
  [baseUrl ?? DEFAULT_LOCAL_SERVER, modelDigest, model].join(" ");

/** Back to its parts; the API checks each of them again. */
export function localModelFrom(
  value: string,
): Required<Omit<LocalModel, "seesPictures">> {
  const [baseUrl = "", modelDigest = "", ...model] = value.split(" ");
  return { baseUrl, modelDigest, model: model.join(" ") };
}

export function modelRoleFromForm(
  form: FormData,
): ModelRoleSetting & { apiKey?: string } {
  if (text(form, "providerKind") === "OLLAMA_LOCAL") {
    const timeoutSeconds = integer(form, "timeoutSeconds");
    return {
      providerKind: "OLLAMA_LOCAL",
      ...localModelFrom(text(form, "localModel")),
      ...(timeoutSeconds ? { timeoutMs: timeoutSeconds * 1000 } : {}),
    };
  }
  if (text(form, "providerKind") === "HOSTED") {
    const service = text(form, "service");
    const apiKey = text(form, "apiKey");
    // A key is only for the service it was pasted for.
    const kept =
      service === text(form, "keptService") ? text(form, "credentialEnv") : "";
    if (!apiKey && !kept) throw new Error('{"code":"MODEL_KEY_REQUIRED"}');
    const effort = text(form, "effort");
    return {
      ...(service === "ANTHROPIC"
        ? {
            providerKind: "ANTHROPIC",
            ...(effort === "low" || effort === "medium" || effort === "high"
              ? { effort }
              : {}),
          }
        : { providerKind: "OPENAI_COMPATIBLE", baseUrl: service }),
      model: text(form, "model"),
      credentialEnv: kept,
      ...(apiKey ? { apiKey } : {}),
    };
  }
  if (text(form, "providerKind") === "OPENAI_COMPATIBLE")
    return {
      providerKind: "OPENAI_COMPATIBLE",
      model: text(form, "model"),
      baseUrl: text(form, "baseUrl").replace(/\/+$/u, ""),
      credentialEnv: text(form, "credentialEnv"),
    };
  if (text(form, "providerKind") === "ASSISTANT")
    return { providerKind: "ASSISTANT", model: "assistant" };
  throw new Error('{"code":"INVALID_MODEL_ROLE_SETTING"}');
}

/** What the list of services keeps as the value of a choice. */
export const serviceOf = (setting: ModelRoleSetting | null | undefined) =>
  setting?.providerKind === "ANTHROPIC"
    ? "ANTHROPIC"
    : setting?.providerKind === "OPENAI_COMPATIBLE"
      ? setting.baseUrl
      : "";

/** Tasks that can wait for an assistant; the API has the last word. */
export const ASSISTANT_ROLES: ReadonlySet<string> = new Set([
  "ANSWER_WRITER",
  "SOURCE_SCREENING",
  "DOCUMENT_CLASSIFIER",
  "RELATION_EXTRACTOR",
  "COMMUNITY_SUMMARY",
  "IMAGE_READER",
]);

export const MODEL_ROLE_INFO: Record<
  string,
  { label: string; description: string }
> = localized(() => ({
  ANSWER_WRITER: {
    label: t("Redactor de respuestas"),
    description: t(
      "Escribe la respuesta citada a partir de los pasajes recuperados. No ve otras bases ni puede ejecutar acciones.",
    ),
  },
  EVIDENCE_READER: {
    label: t("Lector de evidencia"),
    description: t(
      "Lee los pasajes recuperados y decide cuáles responden la pregunta citando el texto exacto. Solo se usa donde el servidor tiene activada la comprobación con Lector; un modelo externo nunca lee pasajes de fuentes que solo permiten procesamiento local.",
    ),
  },
  DOCUMENT_CLASSIFIER: {
    label: t("Clasificador de documentos"),
    description: t(
      "Propone los tipos de conocimiento de cada documento incorporado según el perfil activo de su base (varios tipos o ninguno). Es una propuesta: un revisor la confirma o corrige, y nunca cambia la confianza del documento.",
    ),
  },
  RELATION_EXTRACTOR: {
    label: t("Extractor de relaciones"),
    description: t(
      "Propone en el borrador de cada documento incorporado las relaciones entre las entidades que nombra. Solo se guardan las que aparecen literalmente en el texto, y un revisor las aprueba o las quita.",
    ),
  },
  COMMUNITY_SUMMARY: {
    label: t("Redactor de temas"),
    description: t(
      "Escribe en segundo plano un informe breve de cada tema del grafo de entidades, para las respuestas de panorama general. Solo trabaja en bases que activaron esas respuestas, hace una llamada por tema cuyo material cambió y cada frase debe nombrar los pasajes que la sostienen. Un modelo externo nunca lee pasajes de fuentes que solo permiten procesamiento local.",
    ),
  },
  IMAGE_READER: {
    label: t("Lector de imágenes"),
    description: t(
      "Mira cada imagen añadida y escribe en su propuesta qué muestra: los elementos de un diagrama y qué une cada flecha, el texto de una foto o los datos de un gráfico.",
    ),
  },
  QUERY_TRANSLATOR: {
    label: t("Traductor de preguntas"),
    description: t(
      "Dice cada pregunta también en el otro idioma, español o inglés, para encontrar documentos escritos en él. Si preguntas desde tu asistente, lo hace él.",
    ),
  },
  SOURCE_SCREENING: {
    label: t("Revisor de fuentes"),
    description: t(
      "Lee cada documento nuevo o modificado y marca el texto que intenta dar órdenes a los agentes que lo lean (ignorar reglas, aprobar o publicar por sí mismo, pedir secretos). Solo marca: nunca borra ni cambia el documento.",
    ),
  },
}));

export function providerLabel(
  setting: ModelRoleSetting,
  services: readonly ModelService[],
): string {
  return setting.providerKind === "ASSISTANT"
    ? t("El asistente de cada persona")
    : setting.providerKind === "OLLAMA_LOCAL"
      ? t("Modelo local (Ollama)")
      : setting.providerKind === "OPENAI_COMPATIBLE"
        ? (services.find(({ baseUrl }) => baseUrl === setting.baseUrl)?.name ??
          new URL(setting.baseUrl).host)
        : "Anthropic";
}

const RESULT_MESSAGES: Record<string, string> = localized(() => ({
  SAVED: t("Cambios guardados."),
  SAVED_REINDEX_REQUIRED: t(
    "Cambios guardados. Reindexa esta base para usar el nuevo modelo de embeddings; hasta entonces la búsqueda sigue con el índice actual.",
  ),
  REINDEX_STARTED: t(
    "Reindexado en curso. El índice nuevo se activa cuando esté completo.",
  ),
  EMBEDDING_MODEL_DIMENSIONS_MISMATCH: t(
    "El modelo responde con vectores de otro tamaño. Revisa las dimensiones.",
  ),
  RESET: t("Cambios guardados."),
  CREDENTIAL_PRESENT: t("Hay una clave guardada para este servicio."),
  CREDENTIAL_MISSING: t("Falta la clave del servicio: pégala y guarda."),
  MODEL_KEY_WORKS: t(
    "El servicio reconoce la clave. Todavía no se ha guardado.",
  ),
  MODEL_KEY_REQUIRED: t("Falta la clave de ese servicio: pégala y guarda."),
  MODEL_KEY_REFUSED: t("El servicio no reconoce esa clave. Cópiala otra vez."),
  CREDENTIAL_STORE_UNAVAILABLE: t(
    "A este servidor le falta la clave con la que se cifran los tokens (AKP_CREDENTIALS_KEY).",
  ),
  MODEL_DIGEST_MATCHES: t("El modelo está instalado y su huella coincide."),
  MODEL_DIGEST_MISMATCH: t(
    "El modelo instalado tiene otra huella. Revisa la huella o vuelve a descargar el modelo.",
  ),
  MODEL_NOT_INSTALLED: t("El modelo no está instalado en ese servidor local."),
  PROVIDER_UNREACHABLE: t("No se pudo contactar con el servicio del modelo."),
  INVALID_MODEL_ROLE_SETTING: t(
    "Valores no válidos. Revisa el nombre del modelo, la huella de 64 caracteres y la variable de credencial.",
  ),
  INVALID_RETRIEVAL_SETTINGS: t("Valores fuera de los límites permitidos."),
  SPACE_NOT_FOUND: t(
    "Solo un administrador de todo el espacio puede cambiarlo.",
  ),
  VAULT_NOT_FOUND: t(
    "Solo un administrador de toda la base puede cambiar su configuración.",
  ),
  PERMISSION_DENIED: t("Tu cuenta no tiene permiso de administración."),
  MODEL_RESIDENCY_FORBIDS_PROVIDER: t(
    "La política del espacio exige procesar los textos en local; elige un modelo local.",
  ),
  ENDPOINT_NOT_ALLOWED: t(
    "El servidor no permite esa dirección. Pide al operador que la añada a la lista de servidores permitidos.",
  ),
  REINDEX_IN_PROGRESS: t(
    "La base ya se está reindexando. Espera a que termine.",
  ),
  MODEL_CANNOT_SEE_PICTURES: t(
    "Ese modelo no puede ver imágenes. Elige otro para describirlas.",
  ),
  SAVED_WITHOUT_PICTURES: t(
    "Cambios guardados, menos la descripción de imágenes: ese modelo no puede verlas. Elige otro para esa tarea, más abajo.",
  ),
  MODEL_ROLE_PROVIDER_NOT_SUPPORTED: t(
    "Esa tarea no puede usar ese tipo de proveedor.",
  ),
  EVIDENCE_READER_NOT_DEPLOYED: t(
    "Este servidor no usa Lector de evidencia, así que no hay modelo que probar.",
  ),
  SETTINGS_TEST_FORBIDDEN: t(
    "Solo un administrador de toda la base puede probar su configuración; para probar otro Lector, de todo el espacio.",
  ),
  INVALID_SEARCH_REQUEST: t(
    "Algún valor no es válido. Revisa los campos marcados y el modelo en prueba.",
  ),
  OVERRIDE_SAVED: t(
    "Decisión registrada para la versión actual del documento.",
  ),
  CLASSIFICATION_SAVED: t(
    "Tipos guardados para la versión actual del documento.",
  ),
  KIND_NOT_IN_PROFILE: t("Ese tipo no existe en el perfil activo de la base."),
  INVALID_CLASSIFICATION_DECISION: t(
    "Escribe una nota de hasta 500 caracteres.",
  ),
  SOURCE_NOT_FOUND: t(
    "Solo un revisor de todo el espacio puede decidir los tipos.",
  ),
  INVALID_SCREENING_OVERRIDE: t("Escribe una nota de hasta 500 caracteres."),
  DOCUMENT_NOT_FOUND: t(
    "Solo un revisor con acceso al documento puede decidir.",
  ),
}));

export function resultMessage(code: string | undefined): string | null {
  if (!code) return null;
  return RESULT_MESSAGES[code] ?? t`No se pudo completar (${code}).`;
}

export function isSuccessCode(code: string | undefined): boolean {
  return (
    code === "SAVED" ||
    code === "SAVED_WITHOUT_PICTURES" ||
    code === "SAVED_REINDEX_REQUIRED" ||
    code === "REINDEX_STARTED" ||
    code === "RESET" ||
    code === "OVERRIDE_SAVED" ||
    code === "CLASSIFICATION_SAVED" ||
    code === "CREDENTIAL_PRESENT" ||
    code === "MODEL_KEY_WORKS" ||
    code === "MODEL_DIGEST_MATCHES"
  );
}

/** Extracts the API error code from an `akp()` failure message. */
export function errorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const match = /"code":"([A-Z_]+)"/u.exec(message);
  return match?.[1] ?? "REQUEST_FAILED";
}
