/**
 * The knowledge base settings form: the text a person edits (`RagDraft`),
 * its conversion from and to the stored settings, and the ready-made
 * profiles. Everything here is pure; the API validates every value again.
 */
import {
  HYBRID_CHANNELS,
  type HybridChannel,
  type RetrievalCapabilities,
  type RetrievalSettings,
} from "./settings";

const DRAFT_FIELDS = [
  "embeddingProvider",
  "embeddingModel",
  "embeddingDigest",
  "embeddingBaseUrl",
  "embeddingDimensions",
  "lexicalRanking",
  "rerank",
  "rerankCandidates",
  "fusion",
  "adaptiveAlpha",
  "documentLengthPrior",
  "weight_exact",
  "weight_lexical",
  "weight_vector",
  "entityGraph",
  "overview",
  "queryTransform",
  "readerRankingMode",
  "readPassages",
  "contextPassages",
  "expandedDocuments",
  "contextChars",
  "focusedRetry",
  "minimumTrust",
  "flaggedSources",
  "agentMinimumTrust",
  "agentFlaggedSources",
] as const;

export type RagField = (typeof DRAFT_FIELDS)[number];
/** Every field as typed; an empty one keeps the deployment's value. */
export type RagDraft = Record<RagField, string>;

const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";

const onOff = (value: boolean | undefined) =>
  value === undefined ? "" : value ? "on" : "off";
const numeric = (value: number | undefined) =>
  value === undefined ? "" : String(value);

export function draftFromSettings(settings: RetrievalSettings): RagDraft {
  const embedding =
    settings.embedding?.providerKind === "OLLAMA_LOCAL"
      ? settings.embedding
      : undefined;
  const weights = settings.hybrid?.weights;
  return {
    embeddingProvider: embedding ? "OLLAMA_LOCAL" : "",
    embeddingModel: embedding?.model ?? "",
    embeddingDigest: embedding?.modelDigest ?? "",
    embeddingBaseUrl: embedding?.baseUrl ?? DEFAULT_OLLAMA_URL,
    embeddingDimensions: numeric(embedding?.dimensions),
    lexicalRanking: settings.lexicalRanking ?? "",
    rerank: onOff(settings.rerank?.enabled),
    rerankCandidates: numeric(settings.rerank?.candidates),
    fusion: settings.hybrid?.fusion ?? "",
    adaptiveAlpha: onOff(settings.hybrid?.adaptiveAlpha),
    documentLengthPrior: numeric(settings.hybrid?.documentLengthPrior),
    weight_exact: numeric(weights?.exact),
    weight_lexical: numeric(weights?.lexical),
    weight_vector: numeric(weights?.vector),
    entityGraph: onOff(settings.hybrid?.entityGraph),
    overview: onOff(settings.overview?.enabled),
    queryTransform: settings.queryTransform ?? "",
    readerRankingMode: settings.reader?.rankingMode ?? "",
    readPassages: numeric(settings.reader?.readPassages),
    contextPassages: numeric(settings.answer?.contextPassages),
    expandedDocuments: numeric(settings.answer?.expandedDocuments),
    contextChars: numeric(settings.answer?.contextChars),
    focusedRetry: onOff(settings.answer?.focusedRetry),
    minimumTrust: settings.answer?.minimumTrust ?? "",
    flaggedSources: settings.answer?.flaggedSources ?? "",
    agentMinimumTrust: settings.agents?.minimumTrust ?? "",
    agentFlaggedSources: settings.agents?.flaggedSources ?? "",
  };
}

/** Accepted range of each numeric field, as the API contract states it. */
export const NUMBER_RANGES = {
  embeddingDimensions: { min: 1, max: 2000, integer: true },
  rerankCandidates: { min: 1, max: 32, integer: true },
  documentLengthPrior: { min: 0, max: 2, integer: false },
  weight_exact: { min: 0.01, max: 10, integer: false },
  weight_lexical: { min: 0.01, max: 10, integer: false },
  weight_vector: { min: 0.01, max: 10, integer: false },
  readPassages: { min: 1, max: 16, integer: true },
  contextPassages: { min: 1, max: 8, integer: true },
  expandedDocuments: { min: 1, max: 8, integer: true },
  contextChars: { min: 4000, max: 48000, integer: true },
} as const satisfies Partial<
  Record<RagField, { min: number; max: number; integer: boolean }>
>;
export type RagNumberField = keyof typeof NUMBER_RANGES;

export type RagErrors = Partial<Record<RagField, string>>;

/** Drops absent values, and the group itself when nothing is set in it. */
function group<T extends object>(values: T): T | undefined {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  return entries.length ? (Object.fromEntries(entries) as T) : undefined;
}

/**
 * The settings a draft describes. Empty fields are left out, so the base
 * keeps the deployment's value; a value that cannot be read is an error and
 * never silently dropped.
 */
export function settingsFromDraft(
  draft: RagDraft,
  rerankCandidatesDefault = 4,
): { settings: RetrievalSettings; errors: RagErrors } {
  const errors: RagErrors = {};
  const number = (field: RagNumberField): number | undefined => {
    const raw = draft[field].trim().replace(",", ".");
    if (!raw) return undefined;
    const { min, max, integer } = NUMBER_RANGES[field];
    const value = Number(raw);
    if (
      !Number.isFinite(value) ||
      value < min ||
      value > max ||
      (integer && !Number.isInteger(value))
    ) {
      errors[field] =
        `Escribe un número ${integer ? "entero " : ""}entre ${min} y ${max}.`;
      return undefined;
    }
    return value;
  };
  const choice = <T extends string>(field: RagField) =>
    (draft[field] || undefined) as T | undefined;
  const toggle = (field: RagField) =>
    draft[field] ? draft[field] === "on" : undefined;

  const settings: RetrievalSettings = {};
  if (draft.embeddingProvider === "OLLAMA_LOCAL") {
    const model = draft.embeddingModel.trim();
    const modelDigest = draft.embeddingDigest
      .trim()
      .toLowerCase()
      .replace(/^sha256:/u, "");
    const dimensions = number("embeddingDimensions");
    if (!/^[a-z0-9][a-z0-9._:/-]{0,127}$/u.test(model))
      errors.embeddingModel =
        "Escribe el nombre del modelo, como bge-m3:latest.";
    if (!/^[a-f0-9]{64}$/u.test(modelDigest))
      errors.embeddingDigest =
        "La huella tiene 64 caracteres: cifras y letras de la a a la f.";
    if (dimensions === undefined && !errors.embeddingDimensions)
      errors.embeddingDimensions = "Indica el tamaño de los vectores.";
    settings.embedding = {
      providerKind: "OLLAMA_LOCAL",
      model,
      modelDigest,
      baseUrl: draft.embeddingBaseUrl || DEFAULT_OLLAMA_URL,
      dimensions: dimensions ?? 0,
    };
  }
  const lexicalRanking = choice<"BM25" | "ALL_TERMS">("lexicalRanking");
  if (lexicalRanking) settings.lexicalRanking = lexicalRanking;
  const candidates = number("rerankCandidates");
  if (draft.rerank)
    settings.rerank = {
      enabled: draft.rerank === "on",
      candidates: candidates ?? rerankCandidatesDefault,
    };
  const weights: Partial<Record<HybridChannel, number>> = {};
  for (const channel of HYBRID_CHANNELS) {
    const weight = number(`weight_${channel}`);
    if (weight !== undefined) weights[channel] = weight;
  }
  const hybrid = group({
    fusion: choice<"RRF" | "WEIGHTED_RRF">("fusion"),
    adaptiveAlpha: toggle("adaptiveAlpha"),
    documentLengthPrior: number("documentLengthPrior"),
    entityGraph: toggle("entityGraph"),
    weights: group(weights),
  });
  if (hybrid) settings.hybrid = hybrid as RetrievalSettings["hybrid"] & object;
  const queryTransform =
    choice<NonNullable<RetrievalSettings["queryTransform"]>>("queryTransform");
  if (queryTransform) settings.queryTransform = queryTransform;
  const reader = group({
    rankingMode: choice<"OFF" | "PROMOTE_CONFIRMED" | "PROMOTE_AND_DEMOTE">(
      "readerRankingMode",
    ),
    readPassages: number("readPassages"),
  });
  if (reader) settings.reader = reader as RetrievalSettings["reader"] & object;
  const overview = group({ enabled: toggle("overview") });
  if (overview)
    settings.overview = overview as RetrievalSettings["overview"] & object;
  const answer = group({
    contextPassages: number("contextPassages"),
    expandedDocuments: number("expandedDocuments"),
    contextChars: number("contextChars"),
    focusedRetry: toggle("focusedRetry"),
    minimumTrust: choice<string>("minimumTrust"),
    flaggedSources: choice<"WARN" | "EXCLUDE">("flaggedSources"),
  });
  if (answer) settings.answer = answer as RetrievalSettings["answer"] & object;
  const agents = group({
    minimumTrust: choice<string>("agentMinimumTrust"),
    flaggedSources: choice<"WARN" | "EXCLUDE">("agentFlaggedSources"),
  });
  if (agents) settings.agents = agents as RetrievalSettings["agents"] & object;
  return { settings, errors };
}

/**
 * What a profile sets. The embedding model, the trust and flagged-source
 * policies and the agent floor are the team's decisions, not a speed or
 * precision trade-off, and the entity graph (beta) has a cost per ingested
 * document, so no profile touches them.
 */
export const PROFILE_FIELDS = [
  "lexicalRanking",
  "rerank",
  "rerankCandidates",
  "fusion",
  "adaptiveAlpha",
  "documentLengthPrior",
  "weight_exact",
  "weight_lexical",
  "weight_vector",
  "queryTransform",
  "readerRankingMode",
  "readPassages",
  "contextPassages",
  "expandedDocuments",
  "contextChars",
  "focusedRetry",
] as const satisfies readonly RagField[];
type ProfileField = (typeof PROFILE_FIELDS)[number];

export type ProfileId = "balanced" | "precision" | "fast";

export interface RagProfile {
  label: string;
  summary: string;
  /** Recorded latency, or that none was measured. */
  latency: string;
  values: Record<ProfileField, string>;
}

const BALANCED: RagProfile["values"] = {
  lexicalRanking: "BM25",
  rerank: "off",
  rerankCandidates: "4",
  fusion: "WEIGHTED_RRF",
  adaptiveAlpha: "off",
  documentLengthPrior: "0.2",
  weight_exact: "3",
  weight_lexical: "1.5",
  weight_vector: "1",
  queryTransform: "ALWAYS",
  readerRankingMode: "OFF",
  readPassages: "4",
  contextPassages: "4",
  expandedDocuments: "1",
  contextChars: "16000",
  focusedRetry: "on",
};

/**
 * Starting points. Latencies and effects quote
 * docs/architecture/rag-capability-review.md (one CPU machine, searches over
 * an 80-document vault); anything else says it was not measured.
 */
export const RAG_PROFILES: Record<ProfileId, RagProfile> = {
  balanced: {
    label: "Equilibrado",
    summary:
      "Los valores con los que se ha medido el producto: búsqueda por palabras y por significado, sin reordenador.",
    latency:
      "Búsqueda sin Lector: 5,0 s de media y 6,9 s en el percentil 95. La corrección por longitud se añadió después: su coste está sin medir.",
    values: BALANCED,
  },
  precision: {
    label: "Máxima precisión",
    summary:
      "Añade el reordenador y entrega al redactor los cuatro primeros documentos por secciones. En las pruebas, reordenar puso una respuesta más en primer lugar (10 de 26 frente a 8) y ninguna más entre las diez primeras; ampliar documentos pasó de 46 a 50 respuestas correctas de 54 en preguntas de desarrollo.",
    latency:
      "Búsqueda con reordenador y sin Lector: 15,8 s de media y 24,0 s en el percentil 95. Redactar con cuatro documentos: sin medir.",
    values: {
      ...BALANCED,
      rerank: "on",
      expandedDocuments: "4",
      contextChars: "48000",
    },
  },
  fast: {
    label: "Rápido",
    summary:
      "Menos trabajo por pregunta: solo busca variantes de la pregunta si la original no encuentra nada, el Lector lee dos pasajes y no se reintenta la respuesta. Puede perder respuestas en otro idioma; su efecto está sin medir.",
    latency: "Sin medir.",
    values: {
      ...BALANCED,
      queryTransform: "ON_WEAK_RETRIEVAL",
      readPassages: "2",
      focusedRetry: "off",
    },
  },
};
export const PROFILE_IDS = Object.keys(RAG_PROFILES) as ProfileId[];

/** Recorded for the local 7B Evidence Reader with quote confirmation. */
export const READER_LATENCY_NOTE =
  "Con un Lector local de 7B que confirma la cita, la búsqueda tardó 38,7 s de media y 51,3 s en el percentil 95 leyendo cuatro pasajes. Con otro número de pasajes u otro modelo: sin medir.";

export function applyProfile(draft: RagDraft, id: ProfileId): RagDraft {
  return { ...draft, ...RAG_PROFILES[id].values };
}

/**
 * The value each field runs with when left empty, or null when this
 * deployment cannot run that step (so the field changes nothing).
 */
export function deploymentValue(
  field: ProfileField,
  capabilities: RetrievalCapabilities,
): string | null {
  const { deployment, deploymentHybrid } = capabilities;
  switch (field) {
    case "lexicalRanking":
      return capabilities.deploymentLexicalRanking;
    case "rerank":
      return capabilities.rerankAvailable ? "on" : "off";
    case "rerankCandidates":
      return String(capabilities.deploymentRerankCandidates ?? 4);
    case "fusion":
      return deploymentHybrid.fusion;
    case "adaptiveAlpha":
      return "off";
    case "documentLengthPrior":
      return "0.2";
    case "weight_exact":
    case "weight_lexical":
    case "weight_vector":
      return String(
        deploymentHybrid.weights[
          field.slice("weight_".length) as HybridChannel
        ],
      );
    case "queryTransform":
      return deployment.queryTransform?.mode ?? null;
    case "readerRankingMode":
      return deployment.reader?.rankingMode ?? null;
    case "readPassages":
      return deployment.reader ? String(deployment.reader.readPassages) : null;
    case "contextPassages":
      return "4";
    case "expandedDocuments":
      return String(deployment.answer.expandedDocuments);
    case "contextChars":
      return String(deployment.answer.contextChars);
    case "focusedRetry":
      return "on";
  }
}

const canonical = (value: string) => {
  const text = value.trim().replace(",", ".");
  return text !== "" && Number.isFinite(Number(text))
    ? String(Number(text))
    : text;
};

/**
 * The profile whose values the draft runs with, or "custom". Empty fields
 * count as the deployment's value; one this deployment cannot run matches
 * every profile, and the candidate count only matters with reranking on.
 */
export function activeProfile(
  draft: RagDraft,
  capabilities: RetrievalCapabilities,
): ProfileId | "custom" {
  const effective = (field: ProfileField) =>
    draft[field].trim()
      ? canonical(draft[field])
      : deploymentValue(field, capabilities);
  const matches = (id: ProfileId) =>
    PROFILE_FIELDS.every((field) => {
      if (field === "rerankCandidates" && effective("rerank") === "off")
        return true;
      const value = effective(field);
      return value === null || value === RAG_PROFILES[id].values[field];
    });
  return PROFILE_IDS.find(matches) ?? "custom";
}

/** One passage of a settings test, in the order Search returned it. */
export interface TestHit {
  documentId: string;
  unitId?: string;
  title: string;
  path?: string;
  excerpt: string;
  trust: string;
  reasons: string[];
  admitted: boolean;
}

export interface TestRun {
  hits: TestHit[];
  warnings: string[];
  report: {
    source: "SAVED" | "EDITED";
    latencyMs: { total: number; admission: number };
    models: {
      embedding: { provider: string; model: string } | null;
      reranker: { model: string; candidates: number } | null;
      evidenceReader: {
        model: string;
        source: "TEST" | "SPACE" | "DEPLOYMENT";
        available: boolean;
        rankingMode: string;
        readPassages: number;
      } | null;
      queryTransformer: { id: string } | null;
    };
    answer: {
      contextPassages: number;
      expandedDocuments: number;
      contextChars: number;
      focusedRetry: boolean;
    };
  };
}

const hitKey = (hit: TestHit) => hit.unitId ?? hit.documentId;

export type Movement =
  { kind: "same" | "new" } | { kind: "up" | "down"; places: number };

/** Where each passage of `run` was in `previous`, by position. */
export function movements(
  run: readonly TestHit[],
  previous: readonly TestHit[],
): Movement[] {
  const ranks = new Map(previous.map((hit, index) => [hitKey(hit), index]));
  return run.map((hit, index) => {
    const before = ranks.get(hitKey(hit));
    if (before === undefined) return { kind: "new" };
    if (before === index) return { kind: "same" };
    return {
      kind: before > index ? "up" : "down",
      places: Math.abs(before - index),
    };
  });
}

/** Passages of `previous` that `run` no longer returns. */
export function dropped(
  run: readonly TestHit[],
  previous: readonly TestHit[],
): TestHit[] {
  const kept = new Set(run.map(hitKey));
  return previous.filter((hit) => !kept.has(hitKey(hit)));
}

export function movementLabel(movement: Movement): string {
  switch (movement.kind) {
    case "new":
      return "Nuevo";
    case "same":
      return "Igual";
    default:
      return `${movement.kind === "up" ? "Sube" : "Baja"} ${movement.places} ${movement.places === 1 ? "puesto" : "puestos"}`;
  }
}
