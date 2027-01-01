import { localized, t } from "./i18n";
import { timeAgo } from "./labels";
/**
 * Shapes and wording for team settings: knowledge base retrieval defaults
 * (their form is in rag-settings.ts) and the model each space uses per role. The API validates every
 * value again; these helpers only shape what the forms send.
 */

export type EmbeddingModelChoice =
  | { providerKind: "DEPLOYMENT_DEFAULT" }
  | { providerKind: "INCLUDED"; model: "multilingual-e5-small" | "bge-m3" }
  | {
      providerKind: "OLLAMA_LOCAL";
      model: string;
      modelDigest: string;
      baseUrl: string;
      dimensions: number;
    }
  | {
      providerKind: "OPENAI_COMPATIBLE";
      model: string;
      baseUrl: string;
      /** The API finds it out when a model is chosen. */
      dimensions?: number;
    };

/** A hosted model that puts the first results in order. */
export interface RerankServiceChoice {
  baseUrl: string;
  model: string;
  format?: string;
}

export interface RetrievalSettings {
  embedding?: EmbeddingModelChoice;
  lexicalRanking?: "BM25" | "ALL_TERMS";
  rerank?: {
    enabled: boolean;
    candidates: number;
    service?: RerankServiceChoice;
  };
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
  /** Services this base has a key for, and since when; never the keys. */
  serviceKeys?: Array<{ baseUrl: string; savedAt: string }>;
  /** Passages that are not sent to the service that makes the vectors. */
  keptHere?: number;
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

/** Whether the model of a task does its work; dates as the API writes them. */
export interface ModelRoleState {
  lastOkAt: string | null;
  lastFailedAt: string | null;
  lastError: string | null;
  waiting: number;
  waitingSince: string | null;
  lastAnsweredAt: string | null;
  without: number;
}

export interface ModelRoleView {
  role: string;
  setting: (ModelRoleSetting & { updatedAt?: string }) | null;
  source: "SPACE" | "DEPLOYMENT" | "OFF";
  credentialPresent: boolean | null;
  residencyAllowed: boolean | null;
  state?: ModelRoleState | null;
}

/** A service that takes a pasted key, at its official address. */
export interface ModelService {
  name: string;
  baseUrl: string;
}

/** One that a base may give a part of its search to; the best model, first. */
export interface SearchService extends ModelService {
  models: string[];
}

export interface SearchServices {
  embedding: SearchService[];
  rerank: SearchService[];
}

/** A part of the search of a base that a service does. */
export interface SearchServiceUse {
  vaultId: string;
  vaultName: string;
  role: string;
  model: string;
  baseUrl: string;
  failing: boolean;
  lastOkAt: string | null;
  lastError: string | null;
}

/** The parts of a search, named like the tasks of the models. */
export const SEARCH_TASK_LABELS: Record<string, string> = localized(() => ({
  EMBEDDING: t("Búsqueda por significado"),
  RERANKER: t("Orden de los resultados"),
}));

export interface ModelRolesResponse {
  services: ModelService[];
  searchServices?: SearchServices & { inUse: SearchServiceUse[] };
  spaceId: string;
  modelResidency: "LOCAL_ONLY" | "ORG_APPROVED" | "EXTERNAL_ALLOWED" | null;
  roles: ModelRoleView[];
  /** Calls to paid models this month; without a limit when it is null. */
  paidCalls?: { calls: number; limit: number | null };
  deployment: {
    answerWriter: { id: string; model: string } | null;
    evidenceReader?: { model: string } | null;
    queryTranslator?: { id: string; model: string } | null;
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
  /** What it is for: writing, or only making vectors; absent when not said. */
  uses?: Array<"WRITING" | "VECTORS">;
}

/** Those that may do it, and those whose server does not say. */
export const modelsFor = (
  use: "WRITING" | "VECTORS",
  models: readonly LocalModel[],
): LocalModel[] => models.filter(({ uses }) => !uses || uses.includes(use));

/** BGE-M3, whoever packs it: "bge-m3:latest", "BAAI/bge-m3", "x/bge-m3:fp16". */
export const isBgeM3 = (model: string | undefined): boolean =>
  /(?:^|\/)bge-m3(?::|$)/iu.test(model ?? "");

const DEFAULT_LOCAL_SERVER = "http://127.0.0.1:11434";

/** One option's value: everything the choice needs, in one string. */
export const localModelValue = ({ model, modelDigest, baseUrl }: LocalModel) =>
  [baseUrl ?? DEFAULT_LOCAL_SERVER, modelDigest, model].join(" ");

/** Back to its parts; the API checks each of them again. */
export function localModelFrom(
  value: string,
): Required<Omit<LocalModel, "seesPictures" | "uses">> {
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
      "Lee los primeros pasajes encontrados y da por confirmados solo los que responden la pregunta, citando el texto exacto. Sin modelo lo decide una regla fija. Cada búsqueda y cada respuesta lo esperan: con un modelo lento tardan más. Un modelo externo nunca lee pasajes de fuentes que solo permiten procesamiento local.",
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
      "Mira las imágenes añadidas y las páginas escaneadas que se leyeron con dudas, no se pudieron leer o muestran algo más que texto. Escribe en la propuesta, junto a lo que ya había, qué dicen y qué muestran. Lo hace solo, antes de que alguien apruebe el documento.",
    ),
  },
  QUERY_TRANSLATOR: {
    label: t("Traductor de preguntas"),
    description: t(
      "Dice cada pregunta también en el otro idioma, español o inglés, para encontrar documentos escritos en él. Si preguntas desde tu asistente, lo hace él.",
    ),
  },
  QUERY_CORRECTOR: {
    label: t("Corrector de búsquedas"),
    description: t(
      "AKP entiende lo mal escrito por los errores más probables y el resto de la pregunta, al momento y sin modelo. Un modelo puede completar solo las palabras que se queden sin entender; tarda algo más en esas búsquedas.",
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
  MODEL_ANSWERS: t("El modelo respondió bien a una pregunta de prueba."),
  MODEL_SEES_PICTURES: t(
    "El modelo respondió bien y leyó una imagen de prueba.",
  ),
  MODEL_ANSWER_NOT_JSON: t(
    "El modelo responde, pero no en el formato que necesita AKP. Elige otro.",
  ),
  MODEL_DID_NOT_ANSWER: t(
    "El servicio conoce el modelo, pero no pudo responder. Puede faltar saldo o estar ocupado.",
  ),
  MODEL_NOT_IN_SERVICE: t(
    "El servicio no tiene un modelo con ese nombre. Cópialo tal como lo llama el servicio.",
  ),
  ASSISTANT_WHEN_CONNECTED: t(
    "Lo hará un asistente conectado cuando alguien le pida el trabajo pendiente de AKP.",
  ),
  MODEL_ROLE_WITHOUT_MODEL: t("Elige antes un modelo para esa tarea."),
  READ_AGAIN: t(
    "En marcha. Lo que el modelo añada llegará a Propuestas para que lo apruebes.",
  ),
  LIMIT_SAVED: t("Límite guardado."),
  NOTHING_TO_READ_AGAIN: t("No queda ningún documento por pasarle."),
  CREDENTIAL_MISSING: t("Falta la clave del servicio: pégala y guarda."),
  MODEL_KEY_REQUIRED: t("Falta la clave de ese servicio: pégala y guarda."),
  MODEL_KEY_REFUSED: t("El servicio no reconoce esa clave. Cópiala otra vez."),
  CREDENTIAL_STORE_UNAVAILABLE: t(
    "A este servidor le falta la clave con la que se cifran los tokens (AKP_CREDENTIALS_KEY).",
  ),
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
    code === "MODEL_ANSWERS" ||
    code === "MODEL_SEES_PICTURES" ||
    code === "ASSISTANT_WHEN_CONNECTED" ||
    code === "READ_AGAIN" ||
    code === "LIMIT_SAVED" ||
    code === "NOTHING_TO_READ_AGAIN"
  );
}

const MODEL_FAILURES: Record<string, string> = localized(() => ({
  MODEL_PROVIDER_401: t("el servicio no reconoce la clave"),
  MODEL_PROVIDER_402: t("falta saldo en el servicio"),
  MODEL_PROVIDER_403: t("el servicio no permite usarlo con esa clave"),
  MODEL_PROVIDER_404: t("el servicio no tiene ese modelo"),
  MODEL_PROVIDER_429: t("el servicio rechaza más peticiones por ahora"),
  MODEL_KEY_UNAVAILABLE: t("falta la clave"),
  MODEL_DIGEST_MISMATCH: t("el modelo instalado cambió"),
  MODEL_LIMIT_REACHED: t("se alcanzó el límite de este mes"),
  MODEL_TIMEOUT: t("tardó demasiado"),
  MODEL_UNREACHABLE: t("no se pudo contactar con el servicio"),
  MODEL_ANSWER_NOT_JSON: t("respondió en un formato que no sirve"),
  MODEL_ANSWER_NOT_VALID: t("respondió en un formato que no sirve"),
  MODEL_RESIDENCY_FORBIDS_PROVIDER: t("el espacio exige procesar en local"),
}));

/** Why a model failed, in words that whoever administers can act on. */
export const modelFailure = (lastError: string | null): string =>
  MODEL_FAILURES[lastError ?? ""] ?? t("el servicio no pudo responder");

/** Whether a task is being done, in one line; null when there is no word yet. */
export function modelWork(
  setting: ModelRoleSetting | null,
  state: ModelRoleState | null | undefined,
): { tone: "ok" | "attention" | "quiet"; text: string } | null {
  if (!setting || !state) return null;
  if (setting.providerKind === "ASSISTANT") {
    const last = state.lastAnsweredAt
      ? t`El último lo hizo un asistente ${timeAgo(state.lastAnsweredAt)}.`
      : t("Ningún asistente ha hecho ninguno todavía.");
    return state.waiting
      ? {
          tone: "attention",
          text: `${state.waiting === 1 ? t("Hay 1 trabajo esperando.") : t`Hay ${state.waiting} trabajos esperando.`} ${last} ${t("Pídele a tu asistente que haga el trabajo pendiente de AKP.")}`,
        }
      : state.lastAnsweredAt
        ? { tone: "ok", text: `${t("Nada pendiente.")} ${last}` }
        : { tone: "quiet", text: t("Todavía no ha tenido trabajo.") };
  }
  const { lastOkAt, lastFailedAt, lastError } = state;
  if (
    lastFailedAt &&
    (!lastOkAt || Date.parse(lastFailedAt) > Date.parse(lastOkAt))
  )
    return {
      tone: "attention",
      text: t`Falló ${timeAgo(lastFailedAt)}: ${modelFailure(lastError)}.`,
    };
  return lastOkAt
    ? { tone: "ok", text: t`Trabajó bien ${timeAgo(lastOkAt)}.` }
    : { tone: "quiet", text: t("Todavía no ha tenido trabajo.") };
}

/** Extracts the API error code from an `akp()` failure message. */
export function errorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const match = /"code":"([A-Z_]+)"/u.exec(message);
  return match?.[1] ?? "REQUEST_FAILED";
}
